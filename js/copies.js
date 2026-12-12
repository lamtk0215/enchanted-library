import { db, generateId, nowISO, todayDateStr } from './database.js';

export const DEFAULT_LOCATIONS = [
  'Bedroom bookshelf',
  'Bedside table',
  'Living room',
  'Study',
  'Storage',
  'Lent out'
];

export const DEFAULT_PLATFORMS = [
  'Apple Books',
  'Kindle',
  'Kobo',
  'WeRead / 微信讀書',
  'Other'
];

const LOCATION_LABELS_ZH = {
  'Bedroom bookshelf': '睡房書架',
  'Bedside table': '床頭櫃',
  'Living room': '客廳',
  Study: '書房',
  Storage: '儲物室',
  'Lent out': '已借出'
};

const PLATFORM_LABELS_ZH = {
  'WeRead / 微信讀書': '微信讀書',
  Other: '其他'
};

export function getLocationLabel(loc, lang = 'zh-HK') {
  if (!loc) return '—';
  if (lang === 'zh-HK' && LOCATION_LABELS_ZH[loc]) return LOCATION_LABELS_ZH[loc];
  return loc;
}

export function getPlatformLabel(platform, lang = 'zh-HK') {
  if (!platform) return '—';
  if (lang === 'zh-HK' && PLATFORM_LABELS_ZH[platform]) return PLATFORM_LABELS_ZH[platform];
  return platform;
}

export function calculateProgress(currentPage, totalPages) {
  const total = Number(totalPages) || 0;
  const current = Number(currentPage) || 0;
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((current / total) * 100)));
}

export function validatePages(currentPage, totalPages) {
  const cur = Number(currentPage) || 0;
  const tot = Number(totalPages) || 0;
  if (cur < 0 || tot < 0) return false;
  if (tot > 0 && cur > tot) return false;
  return true;
}

export function normalizeCopyInput(data = {}) {
  const format = data.format === 'digital' ? 'digital' : 'physical';
  const status = ['unread', 'reading', 'completed'].includes(data.status) ? data.status : 'unread';
  const totalPages = Math.max(0, Number(data.totalPages) || 0);
  let currentPage = Math.max(0, Number(data.currentPage) || 0);
  if (totalPages > 0 && currentPage > totalPages) {
    throw new Error('Current page cannot exceed total pages');
  }
  if (status === 'completed' && totalPages > 0 && currentPage < totalPages) {
    currentPage = totalPages;
  }

  const ratingRaw = Number(data.rating);
  const rating = ratingRaw >= 1 && ratingRaw <= 5 ? Math.round(ratingRaw * 10) / 10 : null;

  return {
    format,
    status,
    currentPage,
    totalPages,
    rating,
    startDate: data.startDate || (status === 'reading' ? todayDateStr() : null),
    completionDate: data.completionDate || (status === 'completed' ? todayDateStr() : null),
    lastReadDate: data.lastReadDate || (status !== 'unread' ? todayDateStr() : null),
    // Physical fields
    location: format === 'physical' ? String(data.location || 'Study').trim() : '',
    isBorrowed: format === 'physical' ? Boolean(data.isBorrowed) : false,
    borrower: format === 'physical' && data.isBorrowed ? String(data.borrower || '').trim() : '',
    borrowedDate: format === 'physical' && data.isBorrowed ? (data.borrowedDate || todayDateStr()) : null,
    expectedReturnDate: format === 'physical' && data.isBorrowed ? (data.expectedReturnDate || null) : null,
    // Digital fields
    platform: format === 'digital' ? String(data.platform || 'Apple Books').trim() : '',
    digitalUrl: format === 'digital' ? String(data.digitalUrl || '').trim() : '',
    // Reading reminder (only for unread / reading)
    reminderTime: status !== 'completed' ? String(data.reminderTime || '').trim() : '',
    reminderConfig: status !== 'completed' && data.reminderConfig ? data.reminderConfig : null
  };
}

export async function addCopy(bookId, copyData) {
  const book = await db.books.get(bookId);
  if (!book) throw new Error('Parent book not found');
  const ts = nowISO();
  const copy = {
    id: copyData.id || generateId(),
    bookId,
    ...normalizeCopyInput(copyData),
    deletedAt: null,
    createdAt: ts,
    updatedAt: ts
  };
  await db.book_copies.add(copy);
  return copy;
}

export async function updateCopy(copyId, updates) {
  const existing = await db.book_copies.get(copyId);
  if (!existing) throw new Error('Copy not found');
  const merged = normalizeCopyInput({ ...existing, ...updates });
  const updated = {
    ...existing,
    ...merged,
    updatedAt: nowISO()
  };
  await db.book_copies.put(updated);
  return updated;
}

/**
 * Soft-deletes a single copy.
 * Strictly preserves parent book, reading_logs, and notes.
 */
export async function softDeleteCopy(copyId) {
  const ts = nowISO();
  await db.book_copies.update(copyId, { deletedAt: ts, updatedAt: ts });
}

export async function restoreCopy(copyId) {
  const ts = nowISO();
  await db.book_copies.update(copyId, { deletedAt: null, updatedAt: ts });
}

export async function getCopiesForBook(bookId, { includeDeleted = false } = {}) {
  const copies = await db.book_copies.where('bookId').equals(bookId).toArray();
  return includeDeleted ? copies : copies.filter((c) => !c.deletedAt);
}

export async function getAllCopies({ includeDeleted = false } = {}) {
  const all = await db.book_copies.toArray();
  return includeDeleted ? all : all.filter((c) => !c.deletedAt);
}
