import assert from 'node:assert/strict';


// Minimal localStorage & navigator shims for Node test environment
const memStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => memStorage.set(k, String(v)),
  removeItem: (k) => memStorage.delete(k)
};
if (!globalThis.navigator) globalThis.navigator = { onLine: true };

import { initDatabase, db } from '../js/database.js';
import { createBookWithCopy, updateBook, softDeleteBook, restoreBook, getBookById, getAllBooks, findBooksByIsbn } from '../js/books.js';
import { addCopy, updateCopy, softDeleteCopy, getCopiesForBook, calculateProgress } from '../js/copies.js';
import { addNote, getNotesForBook } from '../js/notes.js';
import { logReadingSession, calculateReadingStreak, computeReadingStats, getDailyRecommendation } from '../js/reading.js';
import { addWishlistItem, checkWishlistDuplicate, purchaseWishlistItem, getAllWishlistItems } from '../js/wishlist.js';
import { searchLibrary } from '../js/search.js';
import { parseGeminiJsonResponse, recognizeBookCover } from '../js/gemini.js';
import { setGeminiApiKey, removeGeminiApiKey } from '../js/settings.js';
import { gatherBackupPayload, encryptBackupPayload, decryptBackupEnvelope, restoreBackupPayload } from '../js/backup.js';
import { evaluateAchievements } from '../js/achievements.js';
import { setLang, t } from '../js/i18n.js';

async function run() {
  console.log('=== THE ENCHANTED LIBRARY — Automated Test Suite ===');
  await initDatabase();

  // 1. Database & Book/Copy CRUD, Soft Delete, Restore, Preservation
  const { book, copy } = await createBookWithCopy(
    { title: 'The Name of the Rose', authors: 'Umberto Eco', isbn13: '9780156001311', categoryId: 'cat-800', publisher: 'Harcourt' },
    { format: 'physical', status: 'reading', currentPage: 50, totalPages: 500, location: 'Study', rating: 5 }
  );
  assert.equal(calculateProgress(50, 500), 10);

  const digitalCopy = await addCopy(book.id, { format: 'digital', status: 'unread', platform: 'Kindle', totalPages: 500 });
  assert.equal((await getCopiesForBook(book.id)).length, 2);

  await addNote({ bookId: book.id, content: 'Atmospheric medieval mystery.' });
  await logReadingSession({ bookId: book.id, copyId: copy.id, date: '2026-12-10', startPage: 50, endPage: 100, durationMinutes: 40 });
  await logReadingSession({ bookId: book.id, copyId: copy.id, date: '2026-12-11', startPage: 100, endPage: 160, durationMinutes: 45 });

  // Deleting one copy must NOT delete parent book, notes, or reading logs
  await softDeleteCopy(digitalCopy.id);
  assert.equal((await getCopiesForBook(book.id)).length, 1);
  assert.ok(await getBookById(book.id));
  assert.equal((await getNotesForBook(book.id)).length, 1);

  // Soft delete & restore book
  await softDeleteBook(book.id);
  assert.equal((await getAllBooks()).length, 0);
  await restoreBook(book.id);
  assert.equal((await getAllBooks()).length, 1);
  await updateBook(book.id, { subtitle: 'A Historical Mystery' });
  assert.equal((await getBookById(book.id)).subtitle, 'A Historical Mystery');
  console.log('✓ Database, Book/Copy separation, soft-delete, restore, and history preservation passed');

  // 2. Reading Journal, Streak, Stats, Recommendation
  const streak = calculateReadingStreak(
    [{ date: '2026-12-11' }, { date: '2026-12-10' }, { date: '2026-12-09' }],
    '2026-12-11'
  );
  assert.equal(streak, 3);
  const stats = await computeReadingStats();
  assert.equal(stats.totalBooks, 1);
  assert.equal(stats.totalPagesRead, 110);
  const rec = await getDailyRecommendation();
  assert.equal(rec.book.id, book.id);
  console.log('✓ Reading journal, streak calculation, statistics, and daily recommendation passed');

  // 3. Wishlist & Duplicate ISBN detection
  const wish1 = await addWishlistItem({ title: 'The Name of the Rose', isbn13: '9780156001311', priority: 'high', budget: 150 });
  const dups = await checkWishlistDuplicate(wish1);
  assert.equal(dups.length, 1);
  await purchaseWishlistItem(wish1.id, { format: 'digital', existingBookId: dups[0].id, actualPrice: 120 });
  const wishes = await getAllWishlistItems();
  assert.equal(wishes.find((w) => w.id === wish1.id).status, 'purchased');
  assert.equal((await getCopiesForBook(book.id)).length, 2); // Original physical + newly purchased digital
  console.log('✓ Wishlist conversion, duplicate ISBN detection, and wishlist preservation passed');

  // 4. Multi-field Search
  const byNote = await searchLibrary({ query: 'medieval' });
  assert.equal(byNote.length, 1);
  const byLocation = await searchLibrary({ query: 'Study', format: 'physical' });
  assert.equal(byLocation.length, 1);
  console.log('✓ Multi-field search (title/author/notes/location/format) passed');

  // 5. Gemini AI Parsing & Error Handling (mocked fetch, no real network call)
  const parsed = parseGeminiJsonResponse('```json\n{"title":"Dune","authors":["Frank Herbert"],"confidence":0.92,"categoryCode":"800"}\n```');
  assert.equal(parsed.title, 'Dune');
  assert.equal(parsed.needsReview, false);

  const lowConf = parseGeminiJsonResponse('{"title":"Unknown","confidence":0.4}');
  assert.equal(lowConf.needsReview, true);

  assert.throws(() => parseGeminiJsonResponse('not json'), /Failed to parse JSON/);

  // Verify legacy model auto-migration
  localStorage.setItem('enchanted_library_gemini_model_local', 'gemini-2.5-flash-lite');
  const { getSetting } = await import('../js/settings.js');
  assert.equal(await getSetting('geminiModel'), 'gemini-3.5-flash-lite');
  assert.equal(localStorage.getItem('enchanted_library_gemini_model_local'), 'gemini-3.5-flash-lite');

  setGeminiApiKey('TEST_KEY_LOCAL_ONLY');
  await assert.rejects(
    () =>
      recognizeBookCover(new Blob(['fake'], { type: 'image/jpeg' }), {
        fetchImpl: async () => ({ status: 401, ok: false }),
        retryDelaysMs: [1, 1, 1]
      }),
    (err) => err.code === 'INVALID_KEY'
  );
  let retryCount = 0;
  await assert.rejects(
    () =>
      recognizeBookCover(new Blob(['fake'], { type: 'image/jpeg' }), {
        fetchImpl: async () => ({ status: 429, ok: false }),
        onRetry: () => { retryCount++; },
        retryDelaysMs: [1, 1, 1]
      }),
    (err) => err.code === 'RATE_LIMIT'
  );
  assert.equal(retryCount, 3, 'Should retry 3 times on 429 before failing');

  // Verify 503 auto-retry recovers on attempt 2
  let calls503 = 0;
  const recovered = await recognizeBookCover(new Blob(['fake'], { type: 'image/jpeg' }), {
    fetchImpl: async () => {
      calls503++;
      if (calls503 === 1) return { status: 503, ok: false };
      return {
        status: 200,
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: '{"title":"Recovered Book","confidence":0.95,"categoryCode":"800"}' }] } }]
        })
      };
    },
    retryDelaysMs: [1, 1, 1]
  });
  assert.equal(calls503, 2);
  assert.equal(recovered.title, 'Recovered Book');

  await assert.rejects(
    () =>
      recognizeBookCover(new Blob(['fake'], { type: 'image/jpeg' }), {
        fetchImpl: async () => {
          throw new Error('ECONNREFUSED');
        },
        retryDelaysMs: [1, 1, 1]
      }),
    (err) => err.code === 'NETWORK_ERROR'
  );
  console.log('✓ Gemini AI JSON parsing, legacy model migration, 503/429 auto-retry, and error handling passed');

  // 6. Encrypted .elib Backup, Wrong Password Rejection, API Key Exclusion, Rollback
  const payload = await gatherBackupPayload();
  const serializedStr = JSON.stringify(payload);
  assert.ok(!serializedStr.includes('TEST_KEY_LOCAL_ONLY'), 'API key must NEVER appear in backup!');
  removeGeminiApiKey();

  const encrypted = await encryptBackupPayload(payload, 'S3cretLibrary!');
  assert.equal(encrypted.format, 'PLIB_ENCRYPTED');

  await assert.rejects(() => decryptBackupEnvelope(encrypted, 'WrongPassword'), /WRONG_PASSWORD/);
  const decrypted = await decryptBackupEnvelope(encrypted, 'S3cretLibrary!');
  assert.equal(decrypted.data.books.length, 1);

  // Test rollback on simulated failure
  await assert.rejects(() => restoreBackupPayload(decrypted, { mode: 'full', simulateFailure: true }));
  assert.equal((await getAllBooks()).length, 1, 'Database must be intact after rollback');

  // Test full restore & merge
  await restoreBackupPayload(decrypted, { mode: 'full' });
  assert.equal((await getAllBooks()).length, 1);
  await restoreBackupPayload(decrypted, { mode: 'merge' });
  assert.equal((await getAllBooks()).length, 1, 'Merge must not create duplicate books');
  console.log('✓ Encrypted .elib backup, wrong-password rejection, API key exclusion, and rollback passed');

  // 7. i18n Switching & Achievements
  setLang('zh-HK');
  assert.equal(t('nav.lobby'), '大堂');
  setLang('en');
  assert.equal(t('nav.lobby'), 'The Lobby');
  const ach = await evaluateAchievements();
  assert.equal(ach.all.find((a) => a.code === 'first_book').unlocked, true);
  console.log('✓ Traditional Chinese / English switching and achievements passed');

  // 8. Performance Test: 500 Books + 500 Cover Image Records
  const t0 = performance.now();
  const bulkBooks = [];
  const bulkCopies = [];
  const bulkImages = [];
  const now = new Date().toISOString();
  for (let i = 0; i < 500; i++) {
    const bId = `perf-book-${i}`;
    const imgId = `perf-img-${i}`;
    bulkBooks.push({
      id: bId,
      title: `Enchanted Tome #${i}`,
      subtitle: '',
      authors: [`Author ${i % 25}`],
      isbn10: '',
      isbn13: `97800000${String(i).padStart(5, '0')}`,
      publisher: 'London Press',
      publicationYear: 2020,
      language: 'en',
      description: '',
      coverImageId: imgId,
      categoryId: `cat-${(i % 10) * 100}`.replace('cat-0', 'cat-000'),
      subcategory: '',
      deletedAt: null,
      createdAt: now,
      updatedAt: now
    });
    bulkCopies.push({
      id: `perf-copy-${i}`,
      bookId: bId,
      format: i % 2 === 0 ? 'physical' : 'digital',
      status: i % 3 === 0 ? 'completed' : 'unread',
      currentPage: 0,
      totalPages: 300,
      rating: (i % 5) + 1,
      location: 'Study',
      platform: 'Kindle',
      isBorrowed: false,
      deletedAt: null,
      createdAt: now,
      updatedAt: now
    });
    bulkImages.push({
      id: imgId,
      bookId: bId,
      type: 'cover',
      mimeType: 'image/webp',
      width: 400,
      height: 600,
      blob: new Blob(['x'.repeat(256)], { type: 'image/webp' }),
      thumbBlob: new Blob(['x'.repeat(64)], { type: 'image/webp' }),
      createdAt: now
    });
  }
  await db.transaction('rw', db.books, db.book_copies, db.book_images, async () => {
    await db.books.bulkAdd(bulkBooks);
    await db.book_copies.bulkAdd(bulkCopies);
    await db.book_images.bulkAdd(bulkImages);
  });
  const searchRes = await searchLibrary({ query: 'Enchanted Tome #42' });
  const elapsed = Math.round(performance.now() - t0);
  assert.ok(searchRes.length >= 1);
  console.log(`✓ 500-book + 500-image bulk insert & search completed in ${elapsed} ms`);

  console.log('=== ALL TESTS PASSED ===');
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
