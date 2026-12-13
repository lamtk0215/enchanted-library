import { db, generateId, nowISO } from './database.js';

const thumbUrlCache = new Map();

async function loadOrientedSource(blob) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => {
          try {
            bitmap.close();
          } catch {
            // Ignore
          }
        }
      };
    } catch {
      // Fall back to Image element
    }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({
        source: img,
        width: img.naturalWidth,
        height: img.naturalHeight,
        close: () => {}
      });
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

async function resizeSource(src, maxLongEdge, quality) {
  const longEdge = Math.max(src.width, src.height);
  const ratio = longEdge > maxLongEdge ? maxLongEdge / longEdge : 1;
  const width = Math.max(1, Math.round(src.width * ratio));
  const height = Math.max(1, Math.round(src.height * ratio));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#1B1410';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(src.source, 0, 0, width, height);

  const mimeType = 'image/jpeg';
  const dataUrl = canvas.toDataURL(mimeType, quality);
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('Image compression failed'));
      },
      mimeType,
      quality
    );
  });

  canvas.width = 0;
  canvas.height = 0;
  return { blob, dataUrl, width, height, mimeType };
}

/**
 * Compresses an uploaded/captured image with EXIF orientation normalized:
 * - Cover: max 800px long edge, JPEG quality 0.7 (~80-150KB)
 * - AI upload: max 320px long edge, JPEG quality 0.68 (ultra-fast mobile upload)
 * - Thumbnail: max 160px long edge, JPEG quality 0.68 (smooth 500+ book grid)
 */
export async function compressCoverImage(fileOrBlob) {
  const src = await loadOrientedSource(fileOrBlob);
  try {
    const cover = await resizeSource(src, 800, 0.7);
    const ai = await resizeSource(src, 320, 0.68);
    const thumb = await resizeSource(src, 160, 0.68);
    return {
      blob: cover.blob,
      aiBlob: ai.blob,
      thumbBlob: thumb.blob,
      dataUrl: cover.dataUrl,
      thumbDataUrl: thumb.dataUrl,
      width: cover.width,
      height: cover.height,
      mimeType: cover.mimeType
    };
  } finally {
    src.close();
  }
}

/**
 * Rotates a cover image 90 degrees clockwise via <canvas> and returns freshly compressed
 * cover, AI upload, and thumbnail blobs/dataUrls.
 */
export async function rotateCompressedImage90(compressedOrBlob) {
  const inputBlob =
    compressedOrBlob instanceof Blob
      ? compressedOrBlob
      : compressedOrBlob?.blob ||
        (compressedOrBlob?.dataUrl
          ? base64ToBlob(compressedOrBlob.dataUrl.split(',')[1], 'image/jpeg')
          : null);
  if (!inputBlob) throw new Error('No image to rotate');

  const src = await loadOrientedSource(inputBlob);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = src.height;
    canvas.height = src.width;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#1B1410';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width, 0);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(src.source, 0, 0);

    const rotatedBlob = await new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Rotation failed'))), 'image/jpeg', 0.88);
    });
    return await compressCoverImage(rotatedBlob);
  } finally {
    src.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function saveCompressedBookImage(compressed, bookId = null, type = 'cover') {
  const record = {
    id: generateId(),
    bookId,
    type,
    mimeType: compressed.mimeType,
    width: compressed.width,
    height: compressed.height,
    dataUrl: compressed.dataUrl,
    thumbDataUrl: compressed.thumbDataUrl,
    blob: compressed.blob,
    thumbBlob: compressed.thumbBlob,
    createdAt: nowISO()
  };
  await db.book_images.add(record);
  if (record.thumbDataUrl) {
    thumbUrlCache.set(record.id, record.thumbDataUrl);
  }
  return { ...record, aiBlob: compressed.aiBlob };
}

export async function saveBookImage(fileOrBlob, bookId = null, type = 'cover') {
  const compressed = await compressCoverImage(fileOrBlob);
  return saveCompressedBookImage(compressed, bookId, type);
}

export async function deleteImagesForBook(bookId, coverImageId = null) {
  const byBook = await db.book_images.where('bookId').equals(bookId).toArray();
  const idsToDelete = new Set(byBook.map((i) => i.id));
  if (coverImageId) idsToDelete.add(coverImageId);
  if (idsToDelete.size > 0) {
    await db.book_images.bulkDelete([...idsToDelete]);
    for (const id of idsToDelete) thumbUrlCache.delete(id);
  }
  return idsToDelete.size;
}

/**
 * Scans IndexedDB book_images for orphan records (no matching book or wishlist)
 * and deletes them, plus clears any non-current Cache Storage buckets.
 */
export async function cleanupOrphanImagesAndCaches() {
  const [books, wishlists, images] = await Promise.all([
    db.books.toArray(),
    db.wishlists.toArray(),
    db.book_images.toArray()
  ]);

  const validBookIds = new Set(books.map((b) => b.id));
  const referencedImageIds = new Set([
    ...books.map((b) => b.coverImageId).filter(Boolean),
    ...wishlists.map((w) => w.coverImageId).filter(Boolean)
  ]);

  const orphanIds = images
    .filter((img) => {
      const hasValidBook = img.bookId && validBookIds.has(img.bookId);
      const isReferenced = referencedImageIds.has(img.id);
      return !hasValidBook && !isReferenced;
    })
    .map((img) => img.id);

  if (orphanIds.length > 0) {
    await db.book_images.bulkDelete(orphanIds);
    for (const id of orphanIds) thumbUrlCache.delete(id);
  }

  let removedCaches = 0;
  if (typeof caches !== 'undefined') {
    try {
      const keys = await caches.keys();
      // Keep only the latest pocket-library cache
      const sorted = keys.filter((k) => k.startsWith('pocket-library-')).sort();
      const latest = sorted[sorted.length - 1];
      for (const k of keys) {
        if (k !== latest) {
          await caches.delete(k);
          removedCaches++;
        }
      }
    } catch {
      // Non-fatal
    }
  }

  return { removedImages: orphanIds.length, removedCaches };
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
 * Returns a persistent data: URL for a lightweight thumbnail (for 500+ book grids).
 */
export async function getThumbnailUrl(imageId) {
  if (!imageId) return null;
  if (thumbUrlCache.has(imageId)) return thumbUrlCache.get(imageId);
  const rec = await db.book_images.get(imageId);
  if (!rec) return null;

  let dataUrl = rec.thumbDataUrl || rec.dataUrl || null;
  if (!dataUrl) {
    const targetBlob = rec.thumbBlob || rec.blob;
    if (targetBlob) {
      const b64 = await blobToBase64(targetBlob);
      dataUrl = `data:${rec.mimeType || 'image/jpeg'};base64,${b64}`;
    }
  }
  if (dataUrl) {
    thumbUrlCache.set(imageId, dataUrl);
  }
  return dataUrl;
}

/**
 * Returns a persistent data: URL for the 400px cover image.
 */
export async function getFullCoverUrl(imageId) {
  if (!imageId) return null;
  const rec = await db.book_images.get(imageId);
  if (!rec) return null;
  if (rec.dataUrl) return rec.dataUrl;
  if (rec.blob) {
    const b64 = await blobToBase64(rec.blob);
    return `data:${rec.mimeType || 'image/jpeg'};base64,${b64}`;
  }
  return null;
}

export function clearThumbnailCache() {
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
