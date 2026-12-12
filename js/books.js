import { db, generateId, nowISO } from './database.js';
import { normalizeCopyInput } from './copies.js';

export function normalizeIsbn(val) {
  return String(val || '').replace(/[^0-9Xx]/g, '').toUpperCase();
}

export function normalizeBookInput(data = {}) {
  const authors = Array.isArray(data.authors)
    ? data.authors.map((a) => String(a).trim()).filter(Boolean)
    : String(data.authors || '')
        .split(/[,，、]/)
        .map((a) => a.trim())
        .filter(Boolean);

  return {
    title: String(data.title || '').trim(),
    subtitle: String(data.subtitle || '').trim(),
    authors,
    isbn10: normalizeIsbn(data.isbn10),
    isbn13: normalizeIsbn(data.isbn13),
    publisher: String(data.publisher || '').trim(),
    publicationYear: data.publicationYear ? Number(data.publicationYear) || null : null,
    language: String(data.language || '').trim(),
    description: String(data.description || '').trim(),
    coverImageId: data.coverImageId || null,
    categoryId: data.categoryId || 'cat-unclassified',
    subcategory: String(data.subcategory || '').trim(),
    onlineSynopsis: String(data.onlineSynopsis || '').trim(),
    aiKeyPoints: Array.isArray(data.aiKeyPoints) ? data.aiKeyPoints.map((p) => String(p).trim()).filter(Boolean) : [],
    aiConfidence: typeof data.aiConfidence === 'number' ? data.aiConfidence : null,
    needsReview: Boolean(data.needsReview)
  };
}

export async function createBookWithCopy(bookData, copyData = null) {
  const cleanBook = normalizeBookInput(bookData);
  if (!cleanBook.title) {
    throw new Error('Title is required');
  }
  const timestamp = nowISO();
  const book = {
    id: bookData.id || generateId(),
    ...cleanBook,
    deletedAt: null,
    createdAt: timestamp,
    updatedAt: timestamp
  };

  let copy = null;
  await db.transaction('rw', db.books, db.book_copies, async () => {
    await db.books.add(book);
    if (copyData) {
      copy = {
        id: copyData.id || generateId(),
        bookId: book.id,
        ...normalizeCopyInput(copyData),
        deletedAt: null,
        createdAt: timestamp,
        updatedAt: timestamp
      };
      await db.book_copies.add(copy);
    }
  });

  return { book, copy };
}

export async function updateBook(bookId, updates) {
  const existing = await db.books.get(bookId);
  if (!existing) throw new Error('Book not found');
  const merged = normalizeBookInput({ ...existing, ...updates });
  if (!merged.title) throw new Error('Title is required');
  const updated = {
    ...existing,
    ...merged,
    updatedAt: nowISO()
  };
  await db.books.put(updated);
  return updated;
}

export async function softDeleteBook(bookId) {
  const ts = nowISO();
  await db.transaction('rw', db.books, db.book_copies, async () => {
    await db.books.update(bookId, { deletedAt: ts, updatedAt: ts });
    const copies = await db.book_copies.where('bookId').equals(bookId).toArray();
    for (const c of copies) {
      if (!c.deletedAt) {
        await db.book_copies.update(c.id, { deletedAt: ts, updatedAt: ts });
      }
    }
  });
}

export async function restoreBook(bookId) {
  const ts = nowISO();
  await db.transaction('rw', db.books, db.book_copies, async () => {
    const book = await db.books.get(bookId);
    const bookDeletedAt = book?.deletedAt || null;
    await db.books.update(bookId, { deletedAt: null, updatedAt: ts });
    const copies = await db.book_copies.where('bookId').equals(bookId).toArray();
    for (const c of copies) {
      if (bookDeletedAt && c.deletedAt === bookDeletedAt) {
        await db.book_copies.update(c.id, { deletedAt: null, updatedAt: ts });
      }
    }
  });
}

/**
 * Permanently cascade-deletes a book and all associated copies, cover images,
 * reading logs, notes, and recommendations to immediately free IndexedDB storage.
 */
export async function permanentlyDeleteBook(bookId) {
  await db.transaction(
    'rw',
    [db.books, db.book_copies, db.book_images, db.reading_logs, db.notes, db.recommendations],
    async () => {
      const book = await db.books.get(bookId);
      const imagesByBook = await db.book_images.where('bookId').equals(bookId).toArray();
      const imageIds = new Set(imagesByBook.map((i) => i.id));
      if (book?.coverImageId) imageIds.add(book.coverImageId);

      if (imageIds.size > 0) {
        await db.book_images.bulkDelete([...imageIds]);
      }
      await db.book_copies.where('bookId').equals(bookId).delete();
      await db.notes.where('bookId').equals(bookId).delete();
      await db.reading_logs.where('bookId').equals(bookId).delete();
      await db.recommendations.where('bookId').equals(bookId).delete();
      await db.books.delete(bookId);
    }
  );
}

export async function getBookById(bookId) {
  return db.books.get(bookId);
}

export async function getAllBooks({ includeDeleted = false } = {}) {
  const all = await db.books.toArray();
  return includeDeleted ? all : all.filter((b) => !b.deletedAt);
}

export async function findBooksByIsbn(isbn) {
  const clean = normalizeIsbn(isbn);
  if (!clean) return [];
  const all = await db.books.toArray();
  return all.filter(
    (b) => !b.deletedAt && (b.isbn13 === clean || b.isbn10 === clean)
  );
}
