import { getGeminiApiKey, getSetting } from './settings.js';
import { blobToBase64 } from './images.js';
import { findCategoryByCodeOrName } from './categories.js';

const RECOGNITION_PROMPT = `You are a meticulous library cataloger. Inspect this book cover image and extract ONLY information that is clearly visible or reliably identifiable from the cover.
Do NOT invent missing information. Return null for any field you are uncertain about.
Choose a main category code from: 000, 100, 200, 300, 400, 500, 600, 700, 800, 900, or UNCLASSIFIED.
Return ONLY valid JSON matching this exact schema (no markdown fences):
{
  "title": string | null,
  "subtitle": string | null,
  "authors": string[] | null,
  "isbn10": string | null,
  "isbn13": string | null,
  "publisher": string | null,
  "publicationYear": number | null,
  "language": string | null,
  "categoryCode": string | null,
  "subcategory": string | null,
  "confidence": number
}`;

export class GeminiError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'GeminiError';
    this.code = code;
  }
}

export function parseGeminiJsonResponse(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    throw new GeminiError('INVALID_JSON', 'Empty response from Gemini');
  }
  // Strip optional markdown code fences if present
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new GeminiError('INVALID_JSON', 'Failed to parse JSON from Gemini response');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new GeminiError('INVALID_JSON', 'Unexpected JSON structure');
  }

  const confidence =
    typeof parsed.confidence === 'number' && !Number.isNaN(parsed.confidence)
      ? Math.max(0, Math.min(1, parsed.confidence))
      : 0.5;

  return {
    title: typeof parsed.title === 'string' ? parsed.title.trim() : null,
    subtitle: typeof parsed.subtitle === 'string' ? parsed.subtitle.trim() : null,
    authors: Array.isArray(parsed.authors)
      ? parsed.authors.map((a) => String(a).trim()).filter(Boolean)
      : typeof parsed.authors === 'string' && parsed.authors.trim()
      ? [parsed.authors.trim()]
      : null,
    isbn10: typeof parsed.isbn10 === 'string' ? parsed.isbn10.replace(/[^0-9Xx]/g, '') : null,
    isbn13: typeof parsed.isbn13 === 'string' ? parsed.isbn13.replace(/[^0-9]/g, '') : null,
    publisher: typeof parsed.publisher === 'string' ? parsed.publisher.trim() : null,
    publicationYear: typeof parsed.publicationYear === 'number' ? parsed.publicationYear : null,
    language: typeof parsed.language === 'string' ? parsed.language.trim() : null,
    categoryCode: typeof parsed.categoryCode === 'string' ? parsed.categoryCode.trim() : 'UNCLASSIFIED',
    subcategory: typeof parsed.subcategory === 'string' ? parsed.subcategory.trim() : null,
    confidence,
    needsReview: confidence < 0.7 || !parsed.title
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Sends a single explicitly user-submitted compressed image blob to Google Gemini.
 * Automatically retries up to 3 times on HTTP 503 / 429 with progressive backoff.
 * Never logs API keys or request headers.
 */
export async function recognizeBookCover(
  imageBlob,
  { fetchImpl = fetch, onRetry = null, retryDelaysMs = [2000, 4000, 6000] } = {}
) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new GeminiError('OFFLINE', 'Offline — AI recognition unavailable');
  }

  const apiKey = getGeminiApiKey().trim();
  if (!apiKey) {
    throw new GeminiError('NO_API_KEY', 'Gemini API key is not configured');
  }

  const model = String((await getSetting('geminiModel')) || 'gemini-flash-latest').trim();
  const baseUrl = String(
    (await getSetting('geminiEndpoint')) || 'https://generativelanguage.googleapis.com/v1beta/models'
  ).trim();

  const base64Data = await blobToBase64(imageBlob);
  const mimeType = imageBlob.type || 'image/jpeg';

  const url = `${baseUrl.replace(/\/+$/, '')}/${model}:generateContent`;
  const requestInit = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-goog-api-key': apiKey
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: RECOGNITION_PROMPT },
            {
              inlineData: {
                mimeType,
                data: base64Data
              }
            }
          ]
        }
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json'
      }
    })
  };

  let response;
  const maxRetries = retryDelaysMs.length;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      response = await fetchImpl(url, requestInit);
    } catch {
      throw new GeminiError('NETWORK_ERROR', 'Network error while contacting Gemini API');
    }

    if ((response.status === 503 || response.status === 429) && attempt < maxRetries) {
      const delayMs = retryDelaysMs[attempt];
      onRetry?.({
        attempt: attempt + 1,
        maxRetries,
        status: response.status,
        delayMs
      });
      await sleep(delayMs);
      continue;
    }
    break;
  }

  if (response.status === 401 || response.status === 403) {
    throw new GeminiError('INVALID_KEY', 'Invalid or unauthorized Gemini API key');
  }
  if (response.status === 429) {
    throw new GeminiError('RATE_LIMIT', 'Gemini API rate limit exceeded');
  }
  if (response.status === 503) {
    throw new GeminiError('SERVER_OVERLOADED', 'Gemini API server temporarily overloaded');
  }
  if (!response.ok) {
    throw new GeminiError('API_ERROR', `Gemini API returned HTTP ${response.status}`);
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new GeminiError('INVALID_JSON', 'Invalid JSON envelope from Gemini');
  }

  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  const parsed = parseGeminiJsonResponse(text);
  const categoryId = await findCategoryByCodeOrName(parsed.categoryCode);

  return {
    ...parsed,
    categoryId
  };
}
