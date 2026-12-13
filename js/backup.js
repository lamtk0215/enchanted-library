import { db, nowISO } from './database.js';
import { blobToBase64, base64ToBlob, clearThumbnailCache } from './images.js';
import { setSetting } from './settings.js';

export const BACKUP_SCHEMA_VERSION = 1;
const PBKDF2_ITERATIONS = 210000;

const SECRET_SETTING_KEYS = new Set([
  'geminiApiKey',
  'apiKey',
  'accessToken',
  'token',
  'secret'
]);

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function deriveAesKey(password, saltBytes) {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256'
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function gatherBackupPayload() {
  const [
    books,
    book_copies,
    rawImages,
    reading_logs,
    notes,
    wishlists,
    categories,
    rawSettings,
    achievements,
    recommendations
  ] = await Promise.all([
    db.books.toArray(),
    db.book_copies.toArray(),
    db.book_images.toArray(),
    db.reading_logs.toArray(),
    db.notes.toArray(),
    db.wishlists.toArray(),
    db.categories.toArray(),
    db.settings.toArray(),
    db.achievements.toArray(),
    db.recommendations.toArray()
  ]);

  const book_images = [];
  for (const img of rawImages) {
    book_images.push({
      id: img.id,
      bookId: img.bookId,
      type: img.type,
      mimeType: img.mimeType || 'image/jpeg',
      width: img.width || null,
      height: img.height || null,
      blobBase64: img.blob ? await blobToBase64(img.blob) : null,
      thumbBase64: img.thumbBlob ? await blobToBase64(img.thumbBlob) : null,
      createdAt: img.createdAt
    });
  }

  // Strictly exclude any secret keys from exported settings
  const settings = rawSettings.filter((s) => !SECRET_SETTING_KEYS.has(s.key));

  const payload = {
    app: 'POCKET_LIBRARY',
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: nowISO(),
    data: {
      books,
      book_copies,
      book_images,
      reading_logs,
      notes,
      wishlists,
      categories,
      settings,
      achievements,
      recommendations
    }
  };

  validateBackupPayload(payload);
  return payload;
}

export function validateBackupPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid backup object');
  }
  if (
    (payload.app !== 'POCKET_LIBRARY' && payload.app !== 'THE_ENCHANTED_LIBRARY') ||
    !payload.data
  ) {
    throw new Error('Unrecognized backup format');
  }
  const requiredStores = [
    'books',
    'book_copies',
    'book_images',
    'reading_logs',
    'notes',
    'wishlists',
    'categories',
    'settings',
    'achievements',
    'recommendations'
  ];
  for (const store of requiredStores) {
    if (!Array.isArray(payload.data[store])) {
      throw new Error(`Missing or invalid store: ${store}`);
    }
  }
  // Validate relationships: every copy must reference an existing book in the backup
  const bookIds = new Set(payload.data.books.map((b) => b.id));
  for (const copy of payload.data.book_copies) {
    if (!copy.id || !copy.bookId || !bookIds.has(copy.bookId)) {
      throw new Error(`Orphaned copy detected in backup: ${copy.id}`);
    }
  }
  return true;
}

export async function encryptBackupPayload(payload, password) {
  if (!password || password.length < 4) {
    throw new Error('Password must be at least 4 characters');
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(password, salt);

  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext
  );

  return {
    app: 'POCKET_LIBRARY',
    format: 'PLIB_ENCRYPTED',
    schemaVersion: BACKUP_SCHEMA_VERSION,
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    cipher: 'AES-256-GCM',
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    exportedAt: payload.exportedAt
  };
}

export async function decryptBackupEnvelope(envelope, password) {
  if (!envelope || (envelope.format !== 'PLIB_ENCRYPTED' && envelope.format !== 'ELIB_ENCRYPTED')) {
    throw new Error('Not an encrypted .plib backup');
  }
  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const ciphertext = base64ToBytes(envelope.ciphertext);
  const key = await deriveAesKey(password, salt);

  let decryptedBuffer;
  try {
    decryptedBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext
    );
  } catch {
    throw new Error('WRONG_PASSWORD');
  }

  const text = new TextDecoder().decode(decryptedBuffer);
  const payload = JSON.parse(text);
  validateBackupPayload(payload);
  return payload;
}

export function inspectBackupText(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Invalid JSON file');
  }
  if (parsed?.format === 'PLIB_ENCRYPTED' || parsed?.format === 'ELIB_ENCRYPTED') {
    return { encrypted: true, schemaVersion: parsed.schemaVersion || 1, envelope: parsed };
  }
  validateBackupPayload(parsed);
  return { encrypted: false, schemaVersion: parsed.schemaVersion || 1, payload: parsed };
}

export function summarizeBackupPayload(payload) {
  return {
    exportedAt: payload.exportedAt,
    schemaVersion: payload.schemaVersion,
    books: payload.data.books.length,
    copies: payload.data.book_copies.length,
    images: payload.data.book_images.length,
    readingLogs: payload.data.reading_logs.length,
    notes: payload.data.notes.length,
    wishlists: payload.data.wishlists.length
  };
}

function hydrateImages(serializedImages) {
  return serializedImages.map((img) => ({
    id: img.id,
    bookId: img.bookId,
    type: img.type || 'cover',
    mimeType: img.mimeType || 'image/jpeg',
    width: img.width || null,
    height: img.height || null,
    blob: img.blobBase64 ? base64ToBlob(img.blobBase64, img.mimeType || 'image/jpeg') : null,
    thumbBlob: img.thumbBase64 ? base64ToBlob(img.thumbBase64, img.mimeType || 'image/jpeg') : null,
    createdAt: img.createdAt || nowISO()
  }));
}

/**
 * Restores a validated backup payload in 'merge' or 'full' mode.
 * Takes an in-memory pre-import snapshot and rolls back automatically if anything fails.
 */
export async function restoreBackupPayload(payload, { mode = 'merge', simulateFailure = false } = {}) {
  validateBackupPayload(payload);

  // Pre-import snapshot for guaranteed rollback safety
  const snapshot = {
    books: await db.books.toArray(),
    book_copies: await db.book_copies.toArray(),
    book_images: await db.book_images.toArray(),
    reading_logs: await db.reading_logs.toArray(),
    notes: await db.notes.toArray(),
    wishlists: await db.wishlists.toArray(),
    categories: await db.categories.toArray(),
    settings: await db.settings.toArray(),
    achievements: await db.achievements.toArray(),
    recommendations: await db.recommendations.toArray()
  };

  const tables = [
    db.books,
    db.book_copies,
    db.book_images,
    db.reading_logs,
    db.notes,
    db.wishlists,
    db.categories,
    db.settings,
    db.achievements,
    db.recommendations
  ];

  const hydratedImages = hydrateImages(payload.data.book_images);
  const safeSettings = payload.data.settings.filter((s) => !SECRET_SETTING_KEYS.has(s.key));

  try {
    await db.transaction('rw', tables, async () => {
      if (mode === 'full') {
        for (const t of tables) await t.clear();
        if (payload.data.categories.length) await db.categories.bulkPut(payload.data.categories);
        if (payload.data.books.length) await db.books.bulkPut(payload.data.books);
        if (payload.data.book_copies.length) await db.book_copies.bulkPut(payload.data.book_copies);
        if (hydratedImages.length) await db.book_images.bulkPut(hydratedImages);
        if (payload.data.reading_logs.length) await db.reading_logs.bulkPut(payload.data.reading_logs);
        if (payload.data.notes.length) await db.notes.bulkPut(payload.data.notes);
        if (payload.data.wishlists.length) await db.wishlists.bulkPut(payload.data.wishlists);
        if (safeSettings.length) await db.settings.bulkPut(safeSettings);
        if (payload.data.achievements.length) await db.achievements.bulkPut(payload.data.achievements);
        if (payload.data.recommendations.length) await db.recommendations.bulkPut(payload.data.recommendations);
      } else {
        // Merge mode: insert only records whose primary key does not already exist
        const mergeTable = async (table, rows, keyField = 'id') => {
          const existingKeys = new Set((await table.toArray()).map((r) => r[keyField]));
          const toAdd = rows.filter((r) => r[keyField] && !existingKeys.has(r[keyField]));
          if (toAdd.length) await table.bulkAdd(toAdd);
          return toAdd.length;
        };
        await mergeTable(db.categories, payload.data.categories);
        await mergeTable(db.books, payload.data.books);
        await mergeTable(db.book_copies, payload.data.book_copies);
        await mergeTable(db.book_images, hydratedImages);
        await mergeTable(db.reading_logs, payload.data.reading_logs);
        await mergeTable(db.notes, payload.data.notes);
        await mergeTable(db.wishlists, payload.data.wishlists);
        await mergeTable(db.settings, safeSettings, 'key');
        await mergeTable(db.achievements, payload.data.achievements);
        await mergeTable(db.recommendations, payload.data.recommendations);
      }

      if (simulateFailure) {
        throw new Error('Simulated import failure for rollback verification');
      }
    });

    clearThumbnailCache();
    return { ok: true, mode, summary: summarizeBackupPayload(payload) };
  } catch (err) {
    // Explicit rollback from snapshot in case of any failure
    await db.transaction('rw', tables, async () => {
      for (const t of tables) await t.clear();
      if (snapshot.categories.length) await db.categories.bulkPut(snapshot.categories);
      if (snapshot.books.length) await db.books.bulkPut(snapshot.books);
      if (snapshot.book_copies.length) await db.book_copies.bulkPut(snapshot.book_copies);
      if (snapshot.book_images.length) await db.book_images.bulkPut(snapshot.book_images);
      if (snapshot.reading_logs.length) await db.reading_logs.bulkPut(snapshot.reading_logs);
      if (snapshot.notes.length) await db.notes.bulkPut(snapshot.notes);
      if (snapshot.wishlists.length) await db.wishlists.bulkPut(snapshot.wishlists);
      if (snapshot.settings.length) await db.settings.bulkPut(snapshot.settings);
      if (snapshot.achievements.length) await db.achievements.bulkPut(snapshot.achievements);
      if (snapshot.recommendations.length) await db.recommendations.bulkPut(snapshot.recommendations);
    });
    throw err;
  }
}

export async function triggerBackupDownload({ encrypted = false, password = '' } = {}) {
  const payload = await gatherBackupPayload();
  const contentObj = encrypted ? await encryptBackupPayload(payload, password) : payload;
  const jsonText = JSON.stringify(contentObj);
  const blob = new Blob([jsonText], { type: 'application/json' });

  const dateTag = new Date().toISOString().slice(0, 10);
  const filename = encrypted
    ? `pocket-library-backup-${dateTag}.plib`
    : `pocket-library-backup-${dateTag}.json`;

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);

  const meta = {
    date: payload.exportedAt,
    books: payload.data.books.length,
    copies: payload.data.book_copies.length,
    images: payload.data.book_images.length,
    version: BACKUP_SCHEMA_VERSION,
    encrypted
  };
  await setSetting('lastBackupMeta', meta);
  return meta;
}
