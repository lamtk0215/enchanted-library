import { getEffectiveGeminiApiKey, incrementTrialUsageCount, getSetting } from './settings.js';
import { blobToBase64 } from './images.js';
import { findCategoryByCodeOrName } from './categories.js';

const RECOGNITION_PROMPT = `Extract visible book cover metadata as raw JSON only (no explanations, no markdown). Use null if uncertain. categoryCode: 000|100|200|300|400|500|600|700|800|900|UNCLASSIFIED.
{"title":null,"subtitle":null,"authors":null,"isbn10":null,"isbn13":null,"publisher":null,"publicationYear":null,"language":null,"categoryCode":"UNCLASSIFIED","subcategory":null,"confidence":0.8}`;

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

  const auth = getEffectiveGeminiApiKey();
  if (auth.isTrial && auth.remaining <= 0) {
    throw new GeminiError('TRIAL_EXHAUSTED', 'Free trial limit reached (5/5)');
  }
  const apiKey = sanitizeLine(auth.apiKey);
  if (!apiKey) {
    throw new GeminiError('NO_API_KEY', 'Gemini API key is not configured');
  }

  let model = sanitizeLine((await getSetting('geminiModel')) || 'gemini-3.5-flash-lite');
  const FALLBACK_MODEL = 'gemini-flash-latest';
  const baseUrl = sanitizeLine(
    (await getSetting('geminiEndpoint')) || 'https://generativelanguage.googleapis.com/v1beta/models'
  );

  const base64Data = await blobToBase64(imageBlob);
  const mimeType = imageBlob.type || 'image/jpeg';

  const buildUrl = (m) => `${baseUrl.replace(/\/+$/, '')}/${m}:generateContent`;
  const buildRequestInit = (includeThinkingConfig) => ({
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
      generationConfig: includeThinkingConfig
        ? {
            temperature: 0.1,
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingBudget: 0 }
          }
        : {
            temperature: 0.1,
            responseMimeType: 'application/json'
          }
    })
  });

  let response;
  let useThinkingConfig = true;
  let retriedWithoutThinking = false;
  let retriedFallbackModel = false;
  const maxRetries = retryDelaysMs.length;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      response = await fetchImpl(buildUrl(model), buildRequestInit(useThinkingConfig));
    } catch (err) {
      const detail = err?.message ? `${err.name || 'Error'}: ${err.message}` : String(err);
      throw new GeminiError('NETWORK_ERROR', 'Network error while contacting Gemini API', detail);
    }

    // Automatic fallback to gemini-flash-latest if the selected model returns HTTP 404
    if (response.status === 404 && model !== FALLBACK_MODEL && !retriedFallbackModel) {
      model = FALLBACK_MODEL;
      retriedFallbackModel = true;
      attempt--;
      continue;
    }

    // Fallback once without thinkingConfig if an older model rejects it with HTTP 400
    if (response.status === 400 && useThinkingConfig && !retriedWithoutThinking) {
      useThinkingConfig = false;
      retriedWithoutThinking = true;
      attempt--;
      continue;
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

  if (auth.isTrial) {
    incrementTrialUsageCount();
  }

  return {
    ...parsed,
    categoryId
  };
}

function isNonRetryableQuotaError(detail = '') {
  const s = String(detail || '').toLowerCase();
  return (
    /\b(rpd|perday|per day|daily)\b/.test(s) ||
    /limit\s*[:=]\s*0\b/.test(s) ||
    /limit is 0/.test(s) ||
    /generaterequestsperday/.test(s) ||
    /billing/.test(s)
  );
}

export function classifyQuotaDiagnostic(status, detail = '', lang = 'zh-HK') {
  const s = String(detail || '').toLowerCase();
  if (/grounding|google_search|search_grounding/.test(s)) {
    return lang === 'zh-HK' ? 'Google 搜尋接地配額限制（Search Grounding Quota）' : 'Google Search Grounding Quota';
  }
  if (isNonRetryableQuotaError(detail)) {
    return lang === 'zh-HK' ? '每日配額上限或零配額（RPD / Zero-Quota）' : 'Daily Quota (RPD) or Zero-Quota Limit';
  }
  if (status === 429) {
    return lang === 'zh-HK' ? '每分鐘請求頻率限制（RPM Rate Limit）' : 'Per-Minute Rate Limit (RPM)';
  }
  return `HTTP ${status}`;
}

/**
 * Generates 5 key takeaways for a book using Gemini.
 * Attempts Google Search Grounding first; if grounded request fails with HTTP 429 / 403 / 400
 * (quota/permission/unsupported), immediately falls back to a standard ungrounded Gemini call
 * using the book's title, author, synopsis, and saved notes.
 * Uses smart exponential backoff (10s, 25s) on retryable HTTP 429/503 and skips retries on RPD/zero-quota.
 * Never logs API keys or request headers.
 */
export async function summarizeBookKeyPointsWithAI(
  book,
  lang = 'zh-HK',
  { fetchImpl = fetch, notes = [], onStatus = null, retryDelaysMs = [10000, 25000] } = {}
) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new GeminiError('OFFLINE', 'Offline — AI summary unavailable', 'navigator.onLine === false');
  }

  const auth = getEffectiveGeminiApiKey();
  if (auth.isTrial && auth.remaining <= 0) {
    throw new GeminiError('TRIAL_EXHAUSTED', 'Free trial limit reached (5/5)');
  }
  const apiKey = sanitizeLine(auth.apiKey);
  if (!apiKey) {
    throw new GeminiError('NO_API_KEY', 'Gemini API key is not configured');
  }

  let model = sanitizeLine((await getSetting('geminiModel')) || 'gemini-3.5-flash-lite');
  const FALLBACK_MODEL = 'gemini-flash-latest';
  const baseUrl = sanitizeLine(
    (await getSetting('geminiEndpoint')) || 'https://generativelanguage.googleapis.com/v1beta/models'
  );
  const buildUrl = (m) => `${baseUrl.replace(/\/+$/, '')}/${m}:generateContent`;

  const authorsStr = (book.authors || []).join(', ');
  const isbnStr = book.isbn13 || book.isbn10 || '';
  const synopsisStr = String(book.onlineSynopsis || book.description || '').trim().slice(0, 1200);
  const notesStr = Array.isArray(notes)
    ? notes
        .map((n) => String(n?.content || '').trim())
        .filter(Boolean)
        .slice(0, 5)
        .join('\n- ')
        .slice(0, 800)
    : '';

  const buildPrompt = (useSearch) => {
    const contextLines = [
      `${lang === 'zh-HK' ? '書名' : 'Title'}: ${book.title}`,
      authorsStr ? `${lang === 'zh-HK' ? '作者' : 'Author(s)'}: ${authorsStr}` : '',
      isbnStr ? `ISBN: ${isbnStr}` : '',
      synopsisStr ? `${lang === 'zh-HK' ? '簡介' : 'Synopsis'}: ${synopsisStr}` : '',
      notesStr ? `${lang === 'zh-HK' ? '個人筆記' : 'Personal Notes'}:\n- ${notesStr}` : ''
    ]
      .filter(Boolean)
      .join('\n');

    if (lang === 'zh-HK') {
      return `${
        useSearch
          ? '請使用 Google 搜尋這本書的真實內容，並以繁體中文（香港用語）為讀者總結 5 個核心重點。'
          : '請根據以下書籍資訊與你的知識，以繁體中文（香港用語）為讀者總結這本書的 5 個核心重點。'
      }
${contextLines}

請僅輸出純 JSON 物件（不要加入任何說明文字或 markdown 標記）：
{"points": ["重點一", "重點二", "重點三", "重點四", "重點五"]}`;
    }

    return `${
      useSearch
        ? 'Use Google Search to research this book and summarize 5 concise key takeaways in English.'
        : 'Based on the book details below and your knowledge, summarize 5 concise key takeaways in English.'
    }
${contextLines}

Return ONLY a valid JSON object (no markdown fences):
{"points": ["Point 1", "Point 2", "Point 3", "Point 4", "Point 5"]}`;
  };

  const buildReqInit = (useSearch, includeThinkingConfig) => {
    const body = {
      contents: [{ parts: [{ text: buildPrompt(useSearch) }] }],
      generationConfig: includeThinkingConfig
        ? { temperature: 0.2, thinkingConfig: { thinkingBudget: 0 } }
        : { temperature: 0.2 }
    };
    if (useSearch) {
      body.tools = [{ googleSearch: {} }];
    } else {
      body.generationConfig.responseMimeType = 'application/json';
    }
    return {
      method: 'POST',
      keepalive: false,
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-goog-api-key': apiKey
      },
      body: JSON.stringify(body)
    };
  };

  const executeRequest = async (useSearch, allowBackoffRetries) => {
    let useThinkingConfig = true;
    let retriedWithoutThinking = false;
    let retriedFallbackModel = false;
    const maxRetries = allowBackoffRetries ? retryDelaysMs.length : 0;

    let response;
    let lastDetail = '';
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        response = await fetchImpl(buildUrl(model), buildReqInit(useSearch, useThinkingConfig));
      } catch (err) {
        throw new GeminiError(
          'NETWORK_ERROR',
          'Network error while contacting Gemini API',
          err?.message || String(err)
        );
      }

      if (response.status === 404 && model !== FALLBACK_MODEL && !retriedFallbackModel) {
        model = FALLBACK_MODEL;
        retriedFallbackModel = true;
        attempt--;
        continue;
      }

      if (response.status === 400 && useThinkingConfig && !retriedWithoutThinking) {
        useThinkingConfig = false;
        retriedWithoutThinking = true;
        attempt--;
        continue;
      }

      if (response.ok) {
        return { response, detail: '' };
      }

      lastDetail = await extractHttpErrorDetail(response);

      if ((response.status === 429 || response.status === 503) && attempt < maxRetries) {
        if (response.status === 429 && isNonRetryableQuotaError(lastDetail)) {
          break;
        }
        const delayMs = retryDelaysMs[attempt];
        onStatus?.({
          phase: 'retrying',
          attempt: attempt + 1,
          maxRetries,
          delaySec: Math.round(delayMs / 1000),
          status: response.status,
          detail: lastDetail
        });
        await sleep(delayMs);
        continue;
      }
      break;
    }

    return { response, detail: lastDetail };
  };

  // Phase 1: Try grounded Google Search request first (no slow retries on grounded 429/403/400)
  let usedSearch = true;
  let { response, detail } = await executeRequest(true, false);

  // Automatic fallback without Search Grounding on HTTP 429 / 403 / 400
  if (!response.ok && (response.status === 429 || response.status === 403 || response.status === 400)) {
    usedSearch = false;
    onStatus?.({
      phase: 'fallback_standard',
      status: response.status,
      detail
    });
    const fallbackResult = await executeRequest(false, true);
    response = fallbackResult.response;
    detail = fallbackResult.detail;
  }

  if (response.status === 401 || response.status === 403) {
    throw new GeminiError('INVALID_KEY', 'Invalid or unauthorized Gemini API key', detail);
  }
  if (response.status === 429) {
    const quotaType = classifyQuotaDiagnostic(429, detail, lang);
    throw new GeminiError('RATE_LIMIT', quotaType, detail);
  }
  if (response.status === 503) {
    throw new GeminiError('SERVER_OVERLOADED', 'Gemini API server temporarily overloaded', detail);
  }
  if (!response.ok) {
    throw new GeminiError('API_ERROR', `Gemini API returned HTTP ${response.status}`, detail);
  }

  const data = await response.json();
  const rawText = (data?.candidates?.[0]?.content?.parts || [])
    .map((p) => p.text || '')
    .join('\n')
    .trim();

  const jsonMatch = rawText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new GeminiError('INVALID_JSON', 'Could not parse AI summary JSON', rawText.slice(0, 160));
  }
  const parsed = JSON.parse(jsonMatch[0]);
  const points = Array.isArray(parsed?.points)
    ? parsed.points.map((p) => String(p).trim()).filter(Boolean).slice(0, 5)
    : [];
  if (!points.length) {
    throw new GeminiError('INVALID_JSON', 'AI returned empty key points');
  }

  if (auth.isTrial) {
    incrementTrialUsageCount();
  }

  return { points, usedSearch };
}



