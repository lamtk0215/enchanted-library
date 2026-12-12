import { getAllBooks } from './books.js';
import { getAllCopies } from './copies.js';
import { getAllCategories } from './categories.js';
import { getAllNotes } from './notes.js';

export async function searchLibrary({
  query = '',
  format = 'all',
  status = 'all',
  categoryId = 'all',
  sortBy = 'newest',
  includeDeleted = false
} = {}) {
  const [books, copies, categories, notes] = await Promise.all([
    getAllBooks({ includeDeleted }),
    getAllCopies({ includeDeleted }),
    getAllCategories(),
    getAllNotes()
  ]);

  const catMap = new Map(categories.map((c) => [c.id, c]));
  const copiesByBook = new Map();
  for (const c of copies) {
    if (!copiesByBook.has(c.bookId)) copiesByBook.set(c.bookId, []);
    copiesByBook.get(c.bookId).push(c);
  }

  const notesByBook = new Map();
  for (const n of notes) {
    if (!notesByBook.has(n.bookId)) notesByBook.set(n.bookId, []);
    notesByBook.get(n.bookId).push(n.content);
  }

  const q = String(query || '').trim().toLowerCase();

  let results = books
    .filter((book) => (includeDeleted ? Boolean(book.deletedAt) : !book.deletedAt))
    .map((book) => {
      const bookCopies = copiesByBook.get(book.id) || [];
      const cat = catMap.get(book.categoryId) || null;
      const bookNotes = notesByBook.get(book.id) || [];
      const maxRating = bookCopies.reduce((m, c) => Math.max(m, Number(c.rating) || 0), 0);
      return { book, copies: bookCopies, category: cat, notes: bookNotes, maxRating };
    });

  // Format filter
  if (format === 'physical' || format === 'digital') {
    results = results.filter((item) => item.copies.some((c) => c.format === format));
  }

  // Status filter
  if (status && status !== 'all') {
    results = results.filter((item) => item.copies.some((c) => c.status === status));
  }

  // Category filter
  if (categoryId && categoryId !== 'all') {
    results = results.filter((item) => item.book.categoryId === categoryId);
  }

  // Full-text query across all required fields
  if (q) {
    results = results.filter(({ book, copies: bCopies, category, notes: bNotes }) => {
      const haystack = [
        book.title,
        book.subtitle,
        (book.authors || []).join(' '),
        book.isbn10,
        book.isbn13,
        book.publisher,
        book.subcategory,
        category?.nameZh || '',
        category?.nameEn || '',
        category?.code || '',
        bNotes.join(' '),
        ...bCopies.map((c) => `${c.location || ''} ${c.platform || ''} ${c.status || ''} ${c.borrower || ''}`)
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }

  // Sorting
  results.sort((a, b) => {
    if (sortBy === 'title') return a.book.title.localeCompare(b.book.title);
    if (sortBy === 'author') {
      const aa = (a.book.authors || [''])[0] || '';
      const ba = (b.book.authors || [''])[0] || '';
      return aa.localeCompare(ba);
    }
    if (sortBy === 'rating') return b.maxRating - a.maxRating || b.book.createdAt.localeCompare(a.book.createdAt);
    return b.book.createdAt.localeCompare(a.book.createdAt);
  });

  return results;
}
