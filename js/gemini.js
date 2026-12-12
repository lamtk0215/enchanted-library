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
  constructor(code, message, detail = '') {
    super(message);
    this.name = 'GeminiError';
    this.code = code;
    this.detail = detail;
  }
}

function sanitizeLine(val) {
  return String(val || '').replace(/[\r\n]+/g, '').trim();
}

export function parseGeminiJsonResponse(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    throw new GeminiError('INVALID_JSON', 'Empty response from Gemini', 'Empty response body');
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
  } catch (err) {
    throw new GeminiError('INVALID_JSON', 'Failed to parse JSON from Gemini response', err?.message || 'JSON.parse failed');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new GeminiError('INVALID_JSON', 'Unexpected JSON structure', 'Expected JSON object');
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

async function extractHttpErrorDetail(response) {
  let detail = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
  try {
    if (typeof response.text === 'function') {
      const text = await response.text();
      if (text) {
        try {
          const j = JSON.parse(text);
          const msg = j?.error?.message || j?.message;
          if (msg) detail += ` — ${msg}`;
        } catch {
          detail += ` — ${text.slice(0, 180)}`;
        }
      }
    }
  } catch {
    // Ignore secondary read errors
  }
  return detail;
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
    throw new GeminiError('OFFLINE', 'Offline — AI recognition unavailable', 'navigator.onLine === false');
  }

  const apiKey = sanitizeLine(getGeminiApiKey());
  if (!apiKey) {
    throw new GeminiError('NO_API_KEY', 'Gemini API key is not configured');
  }

  const model = sanitizeLine((await getSetting('geminiModel')) || 'gemini-flash-latest');
  const baseUrl = sanitizeLine(
    (await getSetting('geminiEndpoint')) || 'https://generativelanguage.googleapis.com/v1beta/models'
  );

  const base64Data = await blobToBase64(imageBlob);
  const mimeType = imageBlob.type || 'image/jpeg';

  const url = `${baseUrl.replace(/\/+$/, '')}/${model}:generateContent`;
  const requestInit = {
    method: 'POST',
    keepalive: false,
    cache: 'no-store',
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
        responseMimeType: 'application/json',
        thinkingConfig: {
          thinkingBudget: 0
        }
      }
    })
  };

  let response;
  const maxRetries = retryDelaysMs.length;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      response = await fetchImpl(url, requestInit);
    } catch (err) {
      const detail = err?.message ? `${err.name || 'Error'}: ${err.message}` : String(err);
      throw new GeminiError('NETWORK_ERROR', 'Network error while contacting Gemini API', detail);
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
    const detail = await extractHttpErrorDetail(response);
    throw new GeminiError('INVALID_KEY', 'Invalid or unauthorized Gemini API key', detail);
  }
  if (response.status === 429) {
    const detail = await extractHttpErrorDetail(response);
    throw new GeminiError('RATE_LIMIT', 'Gemini API rate limit exceeded', detail);
  }
  if (response.status === 503) {
    const detail = await extractHttpErrorDetail(response);
    throw new GeminiError('SERVER_OVERLOADED', 'Gemini API server temporarily overloaded', detail);
  }
  if (!response.ok) {
    const detail = await extractHttpErrorDetail(response);
    throw new GeminiError('API_ERROR', `Gemini API returned HTTP ${response.status}`, detail);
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

const GROUNDED_BOOK_SEARCH_PROMPT = ({ isbn, query }) => `你是一位嚴謹的圖書館編目員。請務必使用 Google 搜尋工具查詢以下書籍的真實資料（優先查詢博客來、誠品、國家圖書館、香港公共圖書館或出版社官網）：
${isbn ? `目標 ISBN（必須完全一致）："${isbn}"` : `搜尋關鍵字："${query}"`}

嚴格防幻覺規則：
1. 只能依據 Google 搜尋到的真實網頁結果作答，嚴禁憑記憶猜測或編造。
2. ${isbn ? `必須確認搜尋結果中的 ISBN 與 "${isbn}" 完全一致才可回傳；若網路搜尋找不到完全匹配的書籍，必須回傳 {"found": false}，絕不可張冠李戴或改填同出版社的其他書籍。` : '若網路搜尋找不到明確匹配的真實書籍，必須回傳 {"found": false}。'}
3. 請僅輸出純 JSON 物件（不要加入任何說明文字或 markdown 標記），繁體中文優先，格式如下：
{
  "found": true,
  "title": "",
  "subtitle": "",
  "authors": [],
  "publisher": "",
  "publishedYear": "",
  "pageCount": 0,
  "description": "",
  "category": "",
  "isbn13": "",
  "isbn10": "",
  "coverUrl": ""
}`;

/**
 * Tier-2 Grounded Search: calls Gemini API with Google Search Grounding (tools: [{ googleSearch: {} }])
 * to retrieve verified real-world book metadata without hallucination.
 * Never logs API keys or request headers.
 */
export async function lookupBookWithGeminiSearch({ isbn = '', query = '' } = {}, { fetchImpl = fetch } = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  const apiKey = sanitizeLine(getGeminiApiKey());
  if (!apiKey) return null;

  const cleanIsbn = String(isbn || '').replace(/[^0-9Xx]/g, '').toUpperCase();
  const cleanQuery = String(query || '').trim();
  if (!cleanIsbn && !cleanQuery) return null;

  const model = sanitizeLine((await getSetting('geminiModel')) || 'gemini-flash-latest');
  const baseUrl = sanitizeLine(
    (await getSetting('geminiEndpoint')) || 'https://generativelanguage.googleapis.com/v1beta/models'
  );
  const url = `${baseUrl.replace(/\/+$/, '')}/${model}:generateContent`;

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      keepalive: false,
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: GROUNDED_BOOK_SEARCH_PROMPT({ isbn: cleanIsbn, query: cleanQuery }) }] }],
        tools: [{ googleSearch: {} }],
        generationConfig: {
          temperature: 0.1,
          thinkingConfig: { thinkingBudget: 0 }
        }
      })
    });
    if (!response.ok) return null;
    const data = await response.json();
    const rawText = (data?.candidates?.[0]?.content?.parts || [])
      .map((p) => p.text || '')
      .join('\n')
      .trim();

    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    if (!parsed || parsed.found !== true || !parsed.title) return null;

    const returnedIsbn13 = String(parsed.isbn13 || '').replace(/[^0-9]/g, '');
    const returnedIsbn10 = String(parsed.isbn10 || '').replace(/[^0-9Xx]/g, '').toUpperCase();

    // Strict ISBN verification when searching by ISBN
    if (cleanIsbn) {
      const hasAnyReturned = Boolean(returnedIsbn13 || returnedIsbn10);
      if (hasAnyReturned && returnedIsbn13 !== cleanIsbn && returnedIsbn10 !== cleanIsbn) {
        return null;
      }
    }

    const yearMatch = String(parsed.publishedYear || '').match(/\d{4}/);
    const rawCover = String(parsed.coverUrl || '').trim();
    const coverUrl = rawCover.startsWith('http') ? rawCover.replace(/^http:\/\//i, 'https://') : '';

    return {
      title: String(parsed.title || '').trim(),
      subtitle: String(parsed.subtitle || '').trim(),
      authors: Array.isArray(parsed.authors)
        ? parsed.authors.map((a) => String(a).trim()).filter(Boolean)
        : typeof parsed.authors === 'string' && parsed.authors.trim()
        ? parsed.authors.split(/[,，、]/).map((a) => a.trim()).filter(Boolean)
        : [],
      isbn13: returnedIsbn13 || (cleanIsbn.length === 13 ? cleanIsbn : ''),
      isbn10: returnedIsbn10 || (cleanIsbn.length === 10 ? cleanIsbn : ''),
      publisher: String(parsed.publisher || '').trim(),
      publicationYear: yearMatch ? Number(yearMatch[0]) : null,
      totalPages: Number(parsed.pageCount) || 0,
      description: String(parsed.description || '').trim(),
      categoryHint: String(parsed.category || '').trim(),
      subcategory: String(parsed.category || '').trim(),
      coverUrl
    };
  } catch {
    return null;
  }
}
