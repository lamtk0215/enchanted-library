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

export async function findCategoryByCodeOrName(input) {
  if (!input) return 'cat-unclassified';
  const norm = String(input).trim().toLowerCase();
  const all = await getAllCategories();
  const match = all.find(
    (c) =>
      c.id.toLowerCase() === norm ||
      c.code.toLowerCase() === norm ||
      norm.startsWith(c.code.toLowerCase()) ||
      (c.nameEn && c.nameEn.toLowerCase().includes(norm)) ||
      (c.nameZh && c.nameZh.toLowerCase().includes(norm))
  );
  return match ? match.id : 'cat-unclassified';
}
