import Dexie from './vendor/dexie.mjs';

export const DB_NAME = 'EnchantedLibraryDB';
export const DB_VERSION = 1;

export const db = new Dexie(DB_NAME);

db.version(1).stores({
  books: 'id, title, categoryId, isbn13, isbn10, deletedAt, createdAt, updatedAt',
  book_copies: 'id, bookId, format, status, location, platform, deletedAt, lastReadDate, updatedAt',
  book_images: 'id, bookId, type, createdAt',
  reading_logs: 'id, bookId, copyId, date, createdAt',
  notes: 'id, bookId, copyId, createdAt, updatedAt',
  wishlists: 'id, title, isbn13, status, priority, deletedAt, createdAt',
  categories: 'id, code, parentId, isCustom',
  settings: 'key',
  achievements: 'id, code, unlockedAt',
  recommendations: 'id, bookId, date, createdAt'
});

export function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback RFC4122 v4 UUID
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function nowISO() {
  return new Date().toISOString();
}

export function todayDateStr() {
  return new Date().toISOString().slice(0, 10);
}

export const DEFAULT_CATEGORIES = [
  { id: 'cat-000', code: '000', nameZh: '000 總類', nameEn: '000 General', parentId: null, isCustom: false },
  { id: 'cat-100', code: '100', nameZh: '100 哲學與心理學', nameEn: '100 Philosophy & Psychology', parentId: null, isCustom: false },
  { id: 'cat-200', code: '200', nameZh: '200 宗教', nameEn: '200 Religion', parentId: null, isCustom: false },
  { id: 'cat-300', code: '300', nameZh: '300 社會科學', nameEn: '300 Social Sciences', parentId: null, isCustom: false },
  { id: 'cat-400', code: '400', nameZh: '400 語言', nameEn: '400 Language', parentId: null, isCustom: false },
  { id: 'cat-500', code: '500', nameZh: '500 科學與數學', nameEn: '500 Science & Mathematics', parentId: null, isCustom: false },
  { id: 'cat-600', code: '600', nameZh: '600 應用科學', nameEn: '600 Applied Sciences', parentId: null, isCustom: false },
  { id: 'cat-700', code: '700', nameZh: '700 藝術與休閒', nameEn: '700 Arts & Recreation', parentId: null, isCustom: false },
  { id: 'cat-800', code: '800', nameZh: '800 文學', nameEn: '800 Literature', parentId: null, isCustom: false },
  { id: 'cat-900', code: '900', nameZh: '900 歷史與地理', nameEn: '900 History & Geography', parentId: null, isCustom: false },
  { id: 'cat-unclassified', code: 'UNCLASSIFIED', nameZh: '未分類', nameEn: 'UNCLASSIFIED', parentId: null, isCustom: false }
];

export async function initDatabase() {
  await db.open();
  const count = await db.categories.count();
  if (count === 0) {
    await db.categories.bulkPut(DEFAULT_CATEGORIES);
  }
  return db;
}

/**
 * Permanently clears all library data (books, copies, images, reading logs, notes,
 * wishlists, achievements, recommendations) while preserving categories, settings, and API key.
 */
export async function clearAllLibraryData() {
  await db.transaction(
    'rw',
    [db.books, db.book_copies, db.book_images, db.reading_logs, db.notes, db.wishlists, db.achievements, db.recommendations],
    async () => {
      await db.books.clear();
      await db.book_copies.clear();
      await db.book_images.clear();
      await db.reading_logs.clear();
      await db.notes.clear();
      await db.wishlists.clear();
      await db.achievements.clear();
      await db.recommendations.clear();
    }
  );
}
