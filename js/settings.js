import { db } from './database.js';
import { DEFAULT_LOCATIONS, DEFAULT_PLATFORMS } from './copies.js';

// Kept strictly in localStorage, never in IndexedDB settings, never exported in backups, never logged.
const GEMINI_KEY_STORAGE = 'enchanted_library_gemini_key_local';
const GEMINI_MODEL_STORAGE = 'enchanted_library_gemini_model_local';
const GEMINI_ENDPOINT_STORAGE = 'enchanted_library_gemini_endpoint_local';

export const DEFAULT_GEMINI_MODEL = 'gemini-flash-latest';
export const DEFAULT_GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const LEGACY_GEMINI_MODELS = new Set(['gemini-2.5-flash', 'gemini-2.0-flash']);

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
  soundEnabled: false,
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

export async function getStorageEstimate() {
  if (navigator.storage && typeof navigator.storage.estimate === 'function') {
    const est = await navigator.storage.estimate();
    const persisted = typeof navigator.storage.persisted === 'function' ? await navigator.storage.persisted() : false;
    return {
      usage: est.usage || 0,
      quota: est.quota || 0,
      persisted
    };
  }
  return { usage: 0, quota: 0, persisted: false };
}

export async function requestPersistentStorage() {
  if (navigator.storage && typeof navigator.storage.persist === 'function') {
    return navigator.storage.persist();
  }
  return false;
}
