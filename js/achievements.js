import { db, generateId, nowISO } from './database.js';
import { getAllBooks } from './books.js';
import { getAllCopies } from './copies.js';
import { calculateReadingStreak } from './reading.js';

export const ACHIEVEMENT_DEFS = [
  { code: 'first_book', icon: '📖', titleZh: '第一本藏書', titleEn: 'First Book', descZh: '將第一本書加入圖書館', descEn: 'Add your first book to the library' },
  { code: 'completed_5', icon: '🕯️', titleZh: '五卷通讀', titleEn: '5 Books Completed', descZh: '完成閱讀 5 個藏書副本', descEn: 'Complete 5 book copies' },
  { code: 'completed_10', icon: '🏛️', titleZh: '十卷學者', titleEn: '10 Books Completed', descZh: '完成閱讀 10 個藏書副本', descEn: 'Complete 10 book copies' },
  { code: 'collected_50', icon: '📚', titleZh: '五十冊書齋', titleEn: '50 Books Collected', descZh: '收藏達 50 本書目', descEn: 'Collect 50 books in your library' },
  { code: 'collected_100', icon: '👑', titleZh: '百冊館長', titleEn: '100 Books Collected', descZh: '收藏達 100 本書目', descEn: 'Collect 100 books in your library' },
  { code: 'five_categories', icon: '🧭', titleZh: '博覽五類', titleEn: 'Five Categories Explored', descZh: '藏書涵蓋 5 個不同主分類', descEn: 'Own books across 5 distinct categories' },
  { code: 'ten_sessions', icon: '✒️', titleZh: '十次筆耕', titleEn: '10 Reading Sessions', descZh: '記錄 10 次閱讀日誌', descEn: 'Log 10 reading sessions' },
  { code: 'reading_streak', icon: '🔥', titleZh: '連續閱讀', titleEn: 'Reading Streak', descZh: '達成連續 3 天閱讀紀錄', descEn: 'Reach a 3-day reading streak' }
];

/**
 * Evaluates achievements strictly against real IndexedDB data.
 */
export async function evaluateAchievements() {
  const [books, copies, logs, existing] = await Promise.all([
    getAllBooks(),
    getAllCopies(),
    db.reading_logs.toArray(),
    db.achievements.toArray()
  ]);

  const unlockedMap = new Map(existing.map((a) => [a.code, a]));
  const completedCount = copies.filter((c) => c.status === 'completed').length;
  const distinctCategories = new Set(
    books.map((b) => b.categoryId).filter((id) => id && id !== 'cat-unclassified')
  ).size;
  const streak = calculateReadingStreak(logs);

  const checks = {
    first_book: books.length >= 1,
    completed_5: completedCount >= 5,
    completed_10: completedCount >= 10,
    collected_50: books.length >= 50,
    collected_100: books.length >= 100,
    five_categories: distinctCategories >= 5,
    ten_sessions: logs.length >= 10,
    reading_streak: streak >= 3
  };

  const newlyUnlocked = [];
  for (const def of ACHIEVEMENT_DEFS) {
    if (checks[def.code] && !unlockedMap.has(def.code)) {
      const rec = {
        id: generateId(),
        code: def.code,
        unlockedAt: nowISO()
      };
      await db.achievements.add(rec);
      unlockedMap.set(def.code, rec);
      newlyUnlocked.push(def);
    }
  }

  const all = ACHIEVEMENT_DEFS.map((def) => ({
    ...def,
    unlocked: unlockedMap.has(def.code),
    unlockedAt: unlockedMap.get(def.code)?.unlockedAt || null
  }));

  return { all, newlyUnlocked };
}
