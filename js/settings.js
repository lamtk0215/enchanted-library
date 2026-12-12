import { db } from './database.js';
import { DEFAULT_LOCATIONS, DEFAULT_PLATFORMS } from './copies.js';

// Kept strictly in localStorage, never in IndexedDB settings, never exported in backups, never logged.
const GEMINI_KEY_STORAGE = 'enchanted_library_gemini_key_local';

export const DEFAULT_SETTINGS = {
  geminiModel: 'gemini-2.5-flash',
  geminiEndpoint: 'https://generativelanguage.googleapis.com/v1beta/models',
  animationsEnabled: true,
  reducedMotion: false,
  soundEnabled: false,
  customLocations: [],
  customPlatforms: [],
  lastBackupMeta: null
};

export async function getSetting(key) {
  const row = await db.settings.get(key);
  if (row !== undefined) return row.value;
  return DEFAULT_SETTINGS[key];
}

export async function setSetting(key, value) {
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
  return out;
}

export function getGeminiApiKey() {
  try {
    return localStorage.getItem(GEMINI_KEY_STORAGE) || '';
  } catch {
    return '';
  }
}

export function setGeminiApiKey(key) {
  const clean = String(key || '').trim();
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
