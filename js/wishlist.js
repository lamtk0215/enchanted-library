import { db, generateId, nowISO, todayDateStr } from './database.js';
import { createBookWithCopy, findBooksByIsbn, normalizeIsbn } from './books.js';
import { addCopy } from './copies.js';

export async function addWishlistItem(data) {
  const title = String(data.title || '').trim();
  if (!title) throw new Error('Title is required');

  const ts = nowISO();
  const item = {
    id: generateId(),
    title,
    authors: String(data.authors || '').trim(),
    coverImageId: data.coverImageId || null,
    isbn13: normalizeIsbn(data.isbn13 || data.isbn),
    priority: ['high', 'medium', 'low'].includes(data.priority) ? data.priority : 'medium',
    budget: data.budget !== '' && data.budget !== null && data.budget !== undefined ? Number(data.budget) : null,
    actualPrice: data.actualPrice !== '' && data.actualPrice !== null && data.actualPrice !== undefined ? Number(data.actualPrice) : null,
    currency: String(data.currency || 'HKD').trim().toUpperCase(),
    reason: String(data.reason || '').trim(),
    source: String(data.source || '').trim(),
    purchaseDate: data.purchaseDate || null,
    notes: String(data.notes || '').trim(),
    status: ['wanted', 'purchased', 'paused'].includes(data.status) ? data.status : 'wanted',
    linkedBookId: data.linkedBookId || null,
    deletedAt: null,
    createdAt: ts,
    updatedAt: ts
  };

  await db.wishlists.add(item);
  return item;
}

export async function updateWishlistItem(id, updates) {
  const existing = await db.wishlists.get(id);
  if (!existing) throw new Error('Wishlist item not found');
  const updated = {
    ...existing,
    ...updates,
    isbn13: updates.isbn13 !== undefined ? normalizeIsbn(updates.isbn13) : existing.isbn13,
    updatedAt: nowISO()
  };
  await db.wishlists.put(updated);
  return updated;
}

export async function softDeleteWishlistItem(id) {
  await db.wishlists.update(id, { deletedAt: nowISO(), updatedAt: nowISO() });
}

export async function getAllWishlistItems({ includeDeleted = false } = {}) {
  const all = await db.wishlists.toArray();
  const list = includeDeleted ? all : all.filter((w) => !w.deletedAt);
  const priorityWeight = { high: 0, medium: 1, low: 2 };
  return list.sort((a, b) => {
    if (a.status !== b.status) {
      if (a.status === 'wanted') return -1;
      if (b.status === 'wanted') return 1;
    }
    return (priorityWeight[a.priority] ?? 1) - (priorityWeight[b.priority] ?? 1) || b.createdAt.localeCompare(a.createdAt);
  });
}

export async function checkWishlistDuplicate(wishlistItem) {
  if (!wishlistItem?.isbn13) return [];
  return findBooksByIsbn(wishlistItem.isbn13);
}

/**
 * Converts a wishlist item to a library book + copy (or adds a copy to an existing book).
 * Preserves the original wishlist record and marks it as purchased.
 */
export async function purchaseWishlistItem(wishlistId, options = {}) {
  const item = await db.wishlists.get(wishlistId);
  if (!item) throw new Error('Wishlist item not found');

  const format = options.format === 'digital' ? 'digital' : 'physical';
  const copyPayload = {
    format,
    status: 'unread',
    location: format === 'physical' ? (options.location || 'Study') : '',
    platform: format === 'digital' ? (options.platform || 'Apple Books') : ''
  };

  let bookId = options.existingBookId || null;
  let createdCopy = null;

  if (bookId) {
    createdCopy = await addCopy(bookId, copyPayload);
  } else {
    const res = await createBookWithCopy(
      {
        title: item.title,
        authors: item.authors,
        isbn13: item.isbn13,
        coverImageId: item.coverImageId,
        description: item.notes
      },
      copyPayload
    );
    bookId = res.book.id;
    createdCopy = res.copy;
  }

  await updateWishlistItem(wishlistId, {
    status: 'purchased',
    purchaseDate: options.purchaseDate || todayDateStr(),
    actualPrice: options.actualPrice !== undefined && options.actualPrice !== '' ? Number(options.actualPrice) : item.actualPrice,
    linkedBookId: bookId
  });

  return { bookId, copy: createdCopy };
}
