# GEMINI.md — Pocket Library Permanent Data & Settings Protection Rules

These rules are **mandatory** across all current and future updates, refactors, bug fixes, and PWA deployments of Pocket Library.

## 1. Zero Data or Settings Wipe
- Never clear, reset, or overwrite existing `localStorage` keys (including the user's saved Gemini API key, selected model preference, language preference, or app settings) or IndexedDB stores (`books`, `book_copies`, `book_images`, `reading_logs`, `notes`, `wishlists`, `categories`, `settings`, `achievements`, `recommendations`) during app updates, code refactors, or service worker cache refreshes.
- Preserve existing `EnchantedLibraryDB` database name, object store names, and `localStorage` key names (`enchanted_library_lang`, `enchanted_library_gemini_key_local`, `enchanted_library_gemini_model_local`, `enchanted_library_gemini_endpoint_local`, `pocket_library_trial_ai_count`).

## 2. Cache-Only PWA Updates
- When updating the Service Worker (`sw.js`) or clearing old caches on version bumps, clear **ONLY** `caches` (Cache Storage).
- Never call `localStorage.clear()` or `indexedDB.deleteDatabase()` as part of an update, migration, or cache refresh.

## 3. Safe Boot Initialization
- On app startup, always read existing `localStorage` values first.
- Only set default values if a key is strictly `null` or `undefined` — never overwrite a user's saved custom API key with a default or trial key.

## 4. Schema Backward Compatibility
- When adding new fields to book records, copies, or settings, migrate or default missing fields gracefully without deleting or resetting existing entries.

## 5. Production Versioning Baseline
- `v1.0.0` is the official production baseline for Pocket Library (`APP_VERSION` in `js/app.js` and `CACHE_VERSION = 'pocket-library-v1.0.0'` in `sw.js`).
- Future incremental updates should follow clean semantic versioning (`v1.0.1`, `v1.1.0`, etc.) without altering IndexedDB database names, object stores, or `localStorage` keys.

