import { db, generateId, nowISO, todayDateStr } from './database.js';
import { getAllBooks } from './books.js';
import { getAllCopies } from './copies.js';
import { getAllCategories } from './categories.js';

export async function logReadingSession({
  bookId,
  copyId,
  date = todayDateStr(),
  startPage = null,
  endPage = null,
  pagesRead = null,
  durationMinutes = null,
  notes = ''
}) {
  const start = startPage !== null && startPage !== '' ? Math.max(0, Number(startPage)) : null;
  const end = endPage !== null && endPage !== '' ? Math.max(0, Number(endPage)) : null;
  let computedPages = pagesRead !== null && pagesRead !== '' ? Math.max(0, Number(pagesRead)) : null;

  if (computedPages === null && start !== null && end !== null) {
    if (end < start) throw new Error('Ending page cannot be less than starting page');
    computedPages = end - start;
  }
  if (computedPages === null) computedPages = 0;

  const ts = nowISO();
  const log = {
    id: generateId(),
    bookId,
    copyId,
    date: date || todayDateStr(),
    startPage: start,
    endPage: end,
    pagesRead: computedPages,
    durationMinutes: durationMinutes !== null && durationMinutes !== '' ? Math.max(0, Number(durationMinutes)) : null,
    notes: String(notes || '').trim(),
    createdAt: ts,
    updatedAt: ts
  };

  await db.transaction('rw', db.reading_logs, db.book_copies, async () => {
    await db.reading_logs.add(log);
    if (copyId) {
      const copy = await db.book_copies.get(copyId);
      if (copy && !copy.deletedAt) {
        const nextPage = end !== null ? end : Math.max(copy.currentPage || 0, (copy.currentPage || 0) + computedPages);
        const clampedPage = copy.totalPages > 0 ? Math.min(copy.totalPages, nextPage) : nextPage;
        const isDone = copy.totalPages > 0 && clampedPage >= copy.totalPages;
        await db.book_copies.update(copyId, {
          currentPage: clampedPage,
          status: isDone ? 'completed' : 'reading',
          startDate: copy.startDate || log.date,
          lastReadDate: log.date,
          completionDate: isDone ? (copy.completionDate || log.date) : copy.completionDate,
          updatedAt: ts
        });
      }
    }
  });

  return log;
}

export async function updateReadingLog(logId, updates) {
  const existing = await db.reading_logs.get(logId);
  if (!existing) throw new Error('Reading log not found');
  const updated = {
    ...existing,
    ...updates,
    updatedAt: nowISO()
  };
  await db.reading_logs.put(updated);
  return updated;
}

export async function deleteReadingLog(logId) {
  await db.reading_logs.delete(logId);
}

export async function getLogsForBook(bookId) {
  const logs = await db.reading_logs.where('bookId').equals(bookId).toArray();
  return logs.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
}

export async function getRecentReadingLogs(limit = 6) {
  const all = await db.reading_logs.toArray();
  return all
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

/**
 * Calculates consecutive reading streak in days using actual recorded reading_logs dates only.
 */
export function calculateReadingStreak(logs, referenceDateStr = todayDateStr()) {
  if (!logs || logs.length === 0) return 0;
  const uniqueDates = [...new Set(logs.map((l) => l.date).filter(Boolean))].sort().reverse();
  if (uniqueDates.length === 0) return 0;

  const toDayNum = (str) => Math.floor(new Date(`${str}T00:00:00Z`).getTime() / 86400000);
  const todayNum = toDayNum(referenceDateStr);
  const latestNum = toDayNum(uniqueDates[0]);

  // Streak is active only if latest reading was today or yesterday
  if (todayNum - latestNum > 1) return 0;

  let streak = 1;
  let prev = latestNum;
  for (let i = 1; i < uniqueDates.length; i++) {
    const cur = toDayNum(uniqueDates[i]);
    if (prev - cur === 1) {
      streak++;
      prev = cur;
    } else if (prev === cur) {
      continue;
    } else {
      break;
    }
  }
  return streak;
}

export async function computeReadingStats() {
  const [books, copies, logs, categories] = await Promise.all([
    getAllBooks(),
    getAllCopies(),
    db.reading_logs.toArray(),
    getAllCategories()
  ]);

  const now = new Date();
  const currentYear = String(now.getFullYear());
  const currentMonth = now.toISOString().slice(0, 7); // YYYY-MM

  let pagesThisMonth = 0;
  let pagesThisYear = 0;
  let totalPagesRead = 0;

  for (const log of logs) {
    const p = Number(log.pagesRead) || 0;
    totalPagesRead += p;
    if (log.date && log.date.startsWith(currentYear)) pagesThisYear += p;
    if (log.date && log.date.startsWith(currentMonth)) pagesThisMonth += p;
  }

  const physicalCount = copies.filter((c) => c.format === 'physical').length;
  const digitalCount = copies.filter((c) => c.format === 'digital').length;
  const readingCount = copies.filter((c) => c.status === 'reading').length;
  const completedCount = copies.filter((c) => c.status === 'completed').length;
  const unreadCount = copies.filter((c) => c.status === 'unread').length;

  const ratedCopies = copies.filter((c) => typeof c.rating === 'number' && c.rating >= 1 && c.rating <= 5);
  const averageRating =
    ratedCopies.length > 0
      ? Number((ratedCopies.reduce((s, c) => s + c.rating, 0) / ratedCopies.length).toFixed(2))
      : null;

  // Favourite category by book count
  const catCounts = new Map();
  for (const b of books) {
    if (b.categoryId && b.categoryId !== 'cat-unclassified') {
      catCounts.set(b.categoryId, (catCounts.get(b.categoryId) || 0) + 1);
    }
  }
  let favCategory = null;
  let maxCat = 0;
  for (const [catId, count] of catCounts.entries()) {
    if (count > maxCat) {
      maxCat = count;
      favCategory = categories.find((c) => c.id === catId) || null;
    }
  }

  // Forgotten books: not completed and not read for > 90 days
  const ninetyDaysMs = 90 * 86400000;
  const cutoff = Date.now() - ninetyDaysMs;
  const bookMap = new Map(books.map((b) => [b.id, b]));
  const forgotten = [];
  const seenForgotten = new Set();

  for (const copy of copies) {
    if (copy.status === 'completed' || copy.isBorrowed) continue;
    const book = bookMap.get(copy.bookId);
    if (!book || seenForgotten.has(book.id)) continue;
    const refDate = copy.lastReadDate ? new Date(copy.lastReadDate).getTime() : new Date(copy.createdAt).getTime();
    if (!Number.isNaN(refDate) && refDate < cutoff) {
      seenForgotten.add(book.id);
      forgotten.push({ book, copy });
    }
  }

  return {
    totalBooks: books.length,
    physicalCount,
    digitalCount,
    readingCount,
    completedCount,
    unreadCount,
    pagesThisMonth,
    pagesThisYear,
    totalPagesRead,
    totalSessions: logs.length,
    streakDays: calculateReadingStreak(logs),
    averageRating,
    favCategory,
    forgottenBooks: forgotten
  };
}

export async function getDailyRecommendation({ forceRandom = false } = {}) {
  const today = todayDateStr();
  const [books, copies, recentRecs] = await Promise.all([
    getAllBooks(),
    getAllCopies(),
    db.recommendations.toArray()
  ]);

  const activeBookMap = new Map(books.map((b) => [b.id, b]));

  // Eligible copies: parent book not deleted, not borrowed physical copy
  const eligible = copies.filter((c) => {
    if (!activeBookMap.has(c.bookId)) return false;
    if (c.format === 'physical' && c.isBorrowed) return false;
    return true;
  });

  if (eligible.length === 0) return null;

  // Return today's cached recommendation unless forceRandom is requested
  if (!forceRandom) {
    const todayRec = recentRecs
      .filter((r) => r.date === today)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (todayRec) {
      const matchCopy = eligible.find((c) => c.bookId === todayRec.bookId);
      if (matchCopy) {
        return {
          book: activeBookMap.get(todayRec.bookId),
          copy: matchCopy,
          reasonKey: todayRec.reasonKey || 'random'
        };
      }
    }
  }

  // Avoid recommending the same book repeatedly (last 5 recommendations)
  const recentIds = new Set(
    recentRecs
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 5)
      .map((r) => r.bookId)
  );

  // Prefer unread and currently reading
  const preferred = eligible.filter((c) => c.status === 'unread' || c.status === 'reading');
  let pool = preferred.length > 0 ? preferred : eligible;
  const freshPool = pool.filter((c) => !recentIds.has(c.bookId));
  if (freshPool.length > 0) pool = freshPool;

  const pickedCopy = pool[Math.floor(Math.random() * pool.length)];
  const pickedBook = activeBookMap.get(pickedCopy.bookId);

  let reasonKey = 'random';
  if (pickedCopy.status === 'reading') reasonKey = 'reading';
  else if (pickedCopy.status === 'unread') reasonKey = 'unread';

  await db.recommendations.add({
    id: generateId(),
    bookId: pickedBook.id,
    copyId: pickedCopy.id,
    date: today,
    reasonKey,
    createdAt: nowISO()
  });

  return { book: pickedBook, copy: pickedCopy, reasonKey };
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export async function getDailyRecommendations({ count = 5, forceRandom = false } = {}) {
  const today = todayDateStr();
  const [books, copies, recentRecs] = await Promise.all([
    getAllBooks(),
    getAllCopies(),
    db.recommendations.toArray()
  ]);

  const activeBookMap = new Map(books.map((b) => [b.id, b]));

  const eligible = copies.filter((c) => {
    if (!activeBookMap.has(c.bookId)) return false;
    if (c.format === 'physical' && c.isBorrowed) return false;
    return true;
  });

  if (eligible.length === 0) return [];

  // Deduplicate by bookId, prioritizing reading > unread > completed
  const statusRank = { reading: 0, unread: 1, completed: 2 };
  const bestCopyByBook = new Map();
  for (const c of eligible) {
    const existing = bestCopyByBook.get(c.bookId);
    if (!existing || (statusRank[c.status] ?? 9) < (statusRank[existing.status] ?? 9)) {
      bestCopyByBook.set(c.bookId, c);
    }
  }

  const uniqueCopies = Array.from(bestCopyByBook.values());
  const preferred = shuffleArray(uniqueCopies.filter((c) => c.status === 'unread' || c.status === 'reading'));
  const fallback = shuffleArray(uniqueCopies.filter((c) => c.status !== 'unread' && c.status !== 'reading'));
  const orderedPool = [...preferred, ...fallback];

  const selected = [];
  const usedBookIds = new Set();

  // If not forcing random, anchor today's first recommendation if still eligible
  if (!forceRandom) {
    const todayRec = recentRecs
      .filter((r) => r.date === today)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (todayRec && bestCopyByBook.has(todayRec.bookId)) {
      const anchorCopy = bestCopyByBook.get(todayRec.bookId);
      const anchorBook = activeBookMap.get(todayRec.bookId);
      const reasonKey = anchorCopy.status === 'reading' ? 'reading' : anchorCopy.status === 'unread' ? 'unread' : 'random';
      selected.push({ book: anchorBook, copy: anchorCopy, reasonKey });
      usedBookIds.add(anchorBook.id);
    }
  }

  for (const c of orderedPool) {
    if (selected.length >= count) break;
    if (usedBookIds.has(c.bookId)) continue;
    const book = activeBookMap.get(c.bookId);
    if (!book) continue;
    const reasonKey = c.status === 'reading' ? 'reading' : c.status === 'unread' ? 'unread' : 'random';
    selected.push({ book, copy: c, reasonKey });
    usedBookIds.add(book.id);
  }

  if (forceRandom && selected.length > 0) {
    const first = selected[0];
    await db.recommendations.add({
      id: generateId(),
      bookId: first.book.id,
      copyId: first.copy.id,
      date: today,
      reasonKey: first.reasonKey,
      createdAt: nowISO()
    });
  }

  return selected;
}

