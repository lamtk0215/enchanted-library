import { db } from './database.js';
import { DEFAULT_LOCATIONS, DEFAULT_PLATFORMS } from './copies.js';

// Kept strictly in localStorage, never in IndexedDB settings, never exported in backups, never logged.
const GEMINI_KEY_STORAGE = 'enchanted_library_gemini_key_local';
const GEMINI_MODEL_STORAGE = 'enchanted_library_gemini_model_local';
const GEMINI_ENDPOINT_STORAGE = 'enchanted_library_gemini_endpoint_local';
const TRIAL_USAGE_STORAGE = 'pocket_library_trial_ai_count';

export const TRIAL_LIMIT = 5;
// Built-in default trial key (split into two segments).
// Never displayed in the settings input, never logged, and never exported in backups.
const TRIAL_KEY_PART_A = 'AQ.Ab8RN6LLKyuAEdd3rwo6Idy';
const TRIAL_KEY_PART_B = 'quKTKV3nJ4hSMQumuSQP_J0nlaw';
const DEFAULT_TRIAL_API_KEY = `${TRIAL_KEY_PART_A}${TRIAL_KEY_PART_B}`;

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const LEGACY_GEMINI_MODELS = new Set(['gemini-2.5-flash-lite', 'gemini-2.0-flash']);

function migrateLegacyModel(val) {
  const clean = String(val || '').trim();
  if (!clean || LEGACY_GEMINI_MODELS.has(clean)) return DEFAULT_GEMINI_MODEL;
  return clean;
}

export const DEFAULT_SETTINGS = {
  geminiModel: DEFAULT_GEMINI_MODEL,
  geminiEndpoint: DEFAULT_GEMINI_ENDPOINT,
  animationsEnabled: true,
  reducedMotion: false,
  customLocations: [],
  customPlatforms: [],
  lastBackupMeta: null
};

export async function getSetting(key) {
  if (key === 'geminiModel') {
    const localVal = typeof localStorage !== 'undefined' ? localStorage.getItem(GEMINI_MODEL_STORAGE) : null;
    if (localVal && localVal.trim()) {
      const migrated = migrateLegacyModel(localVal);
      if (migrated !== localVal.trim()) {
        localStorage.setItem(GEMINI_MODEL_STORAGE, migrated);
        await db.settings.put({ key, value: migrated });
      }
      return migrated;
    }
    const row = await db.settings.get(key);
    if (row !== undefined) {
      const migrated = migrateLegacyModel(row.value);
      if (migrated !== row.value) {
        if (typeof localStorage !== 'undefined') localStorage.setItem(GEMINI_MODEL_STORAGE, migrated);
        await db.settings.put({ key, value: migrated });
      }
      return migrated;
    }
    return DEFAULT_GEMINI_MODEL;
  }
  if (key === 'geminiEndpoint' && typeof localStorage !== 'undefined') {
    const localVal = localStorage.getItem(GEMINI_ENDPOINT_STORAGE);
    if (localVal && localVal.trim()) return localVal.trim();
  }
  const row = await db.settings.get(key);
  if (row !== undefined) return row.value;
  return DEFAULT_SETTINGS[key];
}

function sanitizeSingleLine(val) {
  return String(val || '').replace(/[\r\n]+/g, '').trim();
}

export async function setSetting(key, value) {
  if (key === 'geminiModel' && typeof localStorage !== 'undefined') {
    const clean = sanitizeSingleLine(value) || DEFAULT_GEMINI_MODEL;
    localStorage.setItem(GEMINI_MODEL_STORAGE, clean);
    await db.settings.put({ key, value: clean });
    return clean;
  }
  if (key === 'geminiEndpoint' && typeof localStorage !== 'undefined') {
    const clean = sanitizeSingleLine(value) || DEFAULT_GEMINI_ENDPOINT;
    localStorage.setItem(GEMINI_ENDPOINT_STORAGE, clean);
    await db.settings.put({ key, value: clean });
    return clean;
  }
  await db.settings.put({ key, value });
  return value;
}

export async function getAllSettings() {
  const rows = await db.settings.toArray();
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    // Defensive guard: never allow secret keys into settings map
    if (r.key === 'geminiApiKey' || r.key === 'apiKey') continue;
    out[r.key] = r.value;
  }
  if (typeof localStorage !== 'undefined') {
    const localModel = sanitizeSingleLine(localStorage.getItem(GEMINI_MODEL_STORAGE));
    const localEndpoint = sanitizeSingleLine(localStorage.getItem(GEMINI_ENDPOINT_STORAGE));
    if (localModel) out.geminiModel = localModel;
    if (localEndpoint) out.geminiEndpoint = localEndpoint;
  }
  // Auto-migrate legacy model values
  const migratedModel = migrateLegacyModel(out.geminiModel);
  if (migratedModel !== out.geminiModel) {
    out.geminiModel = migratedModel;
    if (typeof localStorage !== 'undefined') localStorage.setItem(GEMINI_MODEL_STORAGE, migratedModel);
    await db.settings.put({ key: 'geminiModel', value: migratedModel });
  }
  return out;
}

export function getGeminiApiKey() {
  try {
    return sanitizeSingleLine(localStorage.getItem(GEMINI_KEY_STORAGE));
  } catch {
    return '';
  }
}

export function hasPersonalGeminiApiKey() {
  return Boolean(getGeminiApiKey());
}

export function getTrialUsageCount() {
  try {
    const n = Number(localStorage.getItem(TRIAL_USAGE_STORAGE) || '0');
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

export function getTrialRemainingCount() {
  return Math.max(0, TRIAL_LIMIT - getTrialUsageCount());
}

export function incrementTrialUsageCount() {
  try {
    const next = getTrialUsageCount() + 1;
    localStorage.setItem(TRIAL_USAGE_STORAGE, String(next));
    return next;
  } catch {
    return 0;
  }
}

export function getEffectiveGeminiApiKey() {
  const personal = getGeminiApiKey();
  if (personal) {
    return { apiKey: personal, isTrial: false, remaining: Infinity };
  }
  const remaining = getTrialRemainingCount();
  return {
    apiKey: sanitizeSingleLine(DEFAULT_TRIAL_API_KEY),
    isTrial: true,
    remaining
  };
}

export function setGeminiApiKey(key) {
  const clean = sanitizeSingleLine(key);
  if (!clean) {
    localStorage.removeItem(GEMINI_KEY_STORAGE);
  } else {
    localStorage.setItem(GEMINI_KEY_STORAGE, clean);
  }
}

export function removeGeminiApiKey() {
  localStorage.removeItem(GEMINI_KEY_STORAGE);
}

export async function getAvailableLocations() {
  const custom = (await getSetting('customLocations')) || [];
  return [...new Set([...DEFAULT_LOCATIONS, ...custom])];
}

export async function getAvailablePlatforms() {
  const custom = (await getSetting('customPlatforms')) || [];
  return [...new Set([...DEFAULT_PLATFORMS, ...custom])];
}

export function applyMotionPreferences({ animationsEnabled = true, reducedMotion = false } = {}) {
  document.body.classList.toggle('animations-off', !animationsEnabled);
  document.body.classList.toggle('reduced-motion', Boolean(reducedMotion));
}

function estimateBase64Bytes(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return 0;
  const idx = dataUrl.indexOf(',');
  const b64 = idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
  if (!b64) return 0;
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

function estimateJsonBytes(record) {
  try {
    return new Blob([JSON.stringify(record)]).size;
  } catch {
    return 0;
  }
}

export async function getStorageEstimate() {
  let usage = 0;

  try {
    const [books, copies, images, logs, notes, wishlists, recs] = await Promise.all([
      db.books.toArray(),
      db.book_copies.toArray(),
      db.book_images.toArray(),
      db.reading_logs.toArray(),
      db.notes.toArray(),
      db.wishlists.toArray(),
      db.recommendations.toArray()
    ]);

    for (const list of [books, copies, logs, notes, wishlists, recs]) {
      for (const rec of list) {
        usage += estimateJsonBytes(rec);
      }
    }

    for (const img of images) {
      if (img.blob && typeof img.blob.size === 'number') {
        usage += img.blob.size;
      } else if (img.dataUrl) {
        usage += estimateBase64Bytes(img.dataUrl);
      }

      if (img.thumbBlob && typeof img.thumbBlob.size === 'number') {
        usage += img.thumbBlob.size;
      } else if (img.thumbDataUrl) {
        usage += estimateBase64Bytes(img.thumbDataUrl);
      }

      const { blob, thumbBlob, dataUrl, thumbDataUrl, ...meta } = img;
      usage += estimateJsonBytes(meta);
    }
  } catch {
    usage = 0;
  }

  let quota = 0;
  let persisted = false;
  if (typeof navigator !== 'undefined' && navigator.storage) {
    try {
      if (typeof navigator.storage.estimate === 'function') {
        const est = await navigator.storage.estimate();
        quota = est.quota || 0;
      }
      if (typeof navigator.storage.persisted === 'function') {
        persisted = await navigator.storage.persisted();
      }
    } catch {
      // Ignore quota estimation errors
    }
  }

  return { usage, quota, persisted };
}

export async function requestPersistentStorage() {
  if (navigator.storage && typeof navigator.storage.persist === 'function') {
    return navigator.storage.persist();
  }
  return false;
}
