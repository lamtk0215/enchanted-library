import { db, generateId, nowISO } from './database.js';

const thumbUrlCache = new Map();

function supportsWebP() {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 2;
    return canvas.toDataURL('image/webp').startsWith('data:image/webp');
  } catch {
    return false;
  }
}

function loadImageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

async function resizeImageToBlob(img, maxWidth, mimeType, quality) {
  const ratio = img.naturalWidth > maxWidth ? maxWidth / img.naturalWidth : 1;
  const width = Math.max(1, Math.round(img.naturalWidth * ratio));
  const height = Math.max(1, Math.round(img.naturalHeight * ratio));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, width, height);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve({ blob, width, height, mimeType });
        else reject(new Error('Image compression failed'));
      },
      mimeType,
      quality
    );
  });
}

/**
 * Compresses an uploaded/captured image to ~400px width (cover) and ~160px width (thumbnail),
 * preserving aspect ratio and using WebP when supported (JPEG fallback).
 */
export async function compressCoverImage(fileOrBlob) {
  const img = await loadImageFromBlob(fileOrBlob);
  const mimeType = supportsWebP() ? 'image/webp' : 'image/jpeg';
  const cover = await resizeImageToBlob(img, 400, mimeType, 0.82);
  const thumb = await resizeImageToBlob(img, 160, mimeType, 0.72);
  return {
    blob: cover.blob,
    thumbBlob: thumb.blob,
    width: cover.width,
    height: cover.height,
    mimeType
  };
}

export async function saveBookImage(fileOrBlob, bookId = null, type = 'cover') {
  const compressed = await compressCoverImage(fileOrBlob);
  const record = {
    id: generateId(),
    bookId,
    type,
    mimeType: compressed.mimeType,
    width: compressed.width,
    height: compressed.height,
    blob: compressed.blob,
    thumbBlob: compressed.thumbBlob,
    createdAt: nowISO()
  };
  await db.book_images.add(record);
  return record;
}

export async function linkImageToBook(imageId, bookId) {
  if (!imageId || !bookId) return;
  await db.book_images.update(imageId, { bookId });
}

export async function getImageRecord(imageId) {
  if (!imageId) return null;
  return db.book_images.get(imageId);
}

/**
 * Returns a cached ObjectURL for a lightweight thumbnail (for 500+ book grids).
 */
export async function getThumbnailUrl(imageId) {
  if (!imageId) return null;
  if (thumbUrlCache.has(imageId)) return thumbUrlCache.get(imageId);
  const rec = await db.book_images.get(imageId);
  if (!rec) return null;
  const targetBlob = rec.thumbBlob || rec.blob;
  if (!targetBlob) return null;
  const url = URL.createObjectURL(targetBlob);
  thumbUrlCache.set(imageId, url);
  return url;
}

/**
 * Returns a fresh ObjectURL for the 400px cover image (caller should revoke when done if needed).
 */
export async function getFullCoverUrl(imageId) {
  if (!imageId) return null;
  const rec = await db.book_images.get(imageId);
  if (!rec || !rec.blob) return null;
  return URL.createObjectURL(rec.blob);
}

export function clearThumbnailCache() {
  for (const url of thumbUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  thumbUrlCache.clear();
}

export async function blobToBase64(blob) {
  if (typeof blob.arrayBuffer === 'function') {
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export function base64ToBlob(base64, mimeType = 'image/jpeg') {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}
