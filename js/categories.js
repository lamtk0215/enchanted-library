import { db, generateId, DEFAULT_CATEGORIES } from './database.js';
import { getLang } from './i18n.js';

export async function getAllCategories() {
  const all = await db.categories.toArray();
  if (all.length === 0) {
    await db.categories.bulkPut(DEFAULT_CATEGORIES);
    return [...DEFAULT_CATEGORIES];
  }
  return all.sort((a, b) => a.code.localeCompare(b.code));
}

export async function getMainCategories() {
  const all = await getAllCategories();
  return all.filter((c) => !c.parentId);
}

export async function getSubcategories(parentId) {
  const all = await getAllCategories();
  return all.filter((c) => c.parentId === parentId);
}

export async function addCustomSubcategory(parentId, nameZh, nameEn) {
  const cleanZh = (nameZh || '').trim();
  const cleanEn = (nameEn || cleanZh).trim();
  if (!cleanZh) throw new Error('Subcategory name is required');
  const record = {
    id: generateId(),
    code: `CUSTOM-${Date.now().toString(36).toUpperCase()}`,
    nameZh: cleanZh,
    nameEn: cleanEn,
    parentId,
    isCustom: true
  };
  await db.categories.add(record);
  return record;
}

export async function deleteCustomCategory(id) {
  const cat = await db.categories.get(id);
  if (!cat || !cat.isCustom) return false;
  await db.categories.delete(id);
  return true;
}

export function getCategoryLabel(category, lang = getLang()) {
  if (!category) return lang === 'zh-HK' ? '未分類' : 'UNCLASSIFIED';
  return lang === 'zh-HK' ? (category.nameZh || category.nameEn) : (category.nameEn || category.nameZh);
}

const CATEGORY_KEYWORDS = [
  { id: 'cat-100', words: ['哲學', '心理', '自我成長', '心靈', '勵志', '思維', 'philosophy', 'psychology', 'self-help', 'mindfulness'] },
  { id: 'cat-200', words: ['宗教', '神學', '佛', '基督', '道教', 'religion', 'theology', 'spirituality'] },
  { id: 'cat-300', words: ['社會', '投資', '理財', '經濟', '商業', '管理', '金融', '政治', '法律', '教育', '行銷', 'business', 'economics', 'finance', 'investing', 'social', 'law', 'politics', 'education'] },
  { id: 'cat-400', words: ['語言', '英文', '日文', '文法', '詞典', '翻譯', 'language', 'linguistics', 'grammar'] },
  { id: 'cat-500', words: ['科學', '數學', '物理', '化學', '生物', '天文', '自然', 'science', 'mathematics', 'physics', 'biology', 'chemistry'] },
  { id: 'cat-600', words: ['應用科學', '科技', '電腦', '程式', '人工智慧', '醫學', '健康', '養生', '料理', '烹飪', '工程', '建築', 'technology', 'computer', 'programming', 'medicine', 'health', 'cooking', 'engineering'] },
  { id: 'cat-700', words: ['藝術', '設計', '音樂', '電影', '攝影', '漫畫', '繪本', '運動', '休閒', 'art', 'design', 'music', 'photography', 'comics', 'recreation', 'sports'] },
  { id: 'cat-800', words: ['文學', '小說', '散文', '詩', '推理', '科幻', '奇幻', '故事', 'literature', 'fiction', 'novel', 'poetry', 'mystery', 'fantasy', 'drama'] },
  { id: 'cat-900', words: ['歷史', '地理', '旅遊', '傳記', '回憶錄', '世界史', 'history', 'geography', 'travel', 'biography', 'memoir'] },
  { id: 'cat-000', words: ['總類', '百科', '圖書館', '資訊', 'general', 'reference', 'encyclopedia'] }
];

export async function findCategoryByCodeOrName(input) {
  if (!input) return 'cat-unclassified';
  const norm = String(input).trim().toLowerCase();
  const all = await getAllCategories();
  const direct = all.find(
    (c) =>
      c.id.toLowerCase() === norm ||
      c.code.toLowerCase() === norm ||
      norm.startsWith(c.code.toLowerCase()) ||
      (c.nameEn && c.nameEn.toLowerCase().includes(norm)) ||
      (c.nameZh && c.nameZh.toLowerCase().includes(norm))
  );
  if (direct) return direct.id;

  for (const rule of CATEGORY_KEYWORDS) {
    if (rule.words.some((w) => norm.includes(w.toLowerCase()))) {
      return rule.id;
    }
  }
  return 'cat-unclassified';
}
