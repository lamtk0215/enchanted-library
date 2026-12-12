import { recognizeBookCover } from './gemini.js';
import { getGeminiApiKey } from './settings.js';

let zxingModulePromise = null;

export function isBarcodeDetectorSupported() {
  return typeof window !== 'undefined' && 'BarcodeDetector' in window;
}

export function isValidIsbn(raw) {
  const clean = String(raw || '').replace(/[^0-9Xx]/g, '');
  return clean.length === 10 || clean.length === 13;
}

async function loadZxing() {
  if (zxingModulePromise) return zxingModulePromise;
  zxingModulePromise = import('https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/+esm').catch(() => null);
  return zxingModulePromise;
}

/**
 * Starts rear-camera live ISBN scanning.
 * Uses native BarcodeDetector when available, otherwise falls back to @zxing/library (works on iOS Safari).
 */
export async function startIsbnScanner(videoEl, onDetected, onError) {
  let stream = null;
  let stopped = false;
  let rafId = null;
  let zxingReader = null;

  function stop() {
    stopped = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (zxingReader) {
      try {
        zxingReader.reset();
      } catch {
        // Ignore
      }
      zxingReader = null;
    }
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
    if (videoEl) {
      videoEl.srcObject = null;
    }
  }

  try {
    if (isBarcodeDetectorSupported()) {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false
      });
      videoEl.srcObject = stream;
      await videoEl.play();

      const detector = new window.BarcodeDetector({
        formats: ['ean_13', 'ean_8']
      });

      const tick = async () => {
        if (stopped) return;
        try {
          if (videoEl.readyState >= 2) {
            const barcodes = await detector.detect(videoEl);
            for (const bc of barcodes) {
              const val = String(bc.rawValue || '').replace(/[^0-9]/g, '');
              if (val.length === 13 || val.length === 10) {
                stop();
                onDetected?.(val);
                return;
              }
            }
          }
        } catch {
          // Ignore transient frame errors
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
      return stop;
    }

    // iOS Safari fallback: @zxing/library
    const zxing = await loadZxing();
    if (!zxing || !zxing.BrowserMultiFormatReader) {
      throw new Error('ZXING_UNAVAILABLE');
    }

    zxingReader = new zxing.BrowserMultiFormatReader();
    await zxingReader.decodeFromConstraints(
      { video: { facingMode: { ideal: 'environment' } }, audio: false },
      videoEl,
      (result) => {
        if (stopped || !result) return;
        const val = String(result.getText() || '').replace(/[^0-9Xx]/g, '');
        if (isValidIsbn(val)) {
          stop();
          onDetected?.(val);
        }
      }
    );
  } catch (err) {
    stop();
    onError?.(err);
  }

  return stop;
}

/**
 * Decodes an ISBN barcode from an uploaded/captured photo.
 * Tries: 1) native BarcodeDetector, 2) @zxing/library, 3) Gemini AI fallback if configured.
 */
export async function decodeIsbnFromImageFile(fileOrBlob) {
  const url = URL.createObjectURL(fileOrBlob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });

    // 1. Native BarcodeDetector
    if (isBarcodeDetectorSupported()) {
      try {
        const detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8'] });
        const barcodes = await detector.detect(img);
        for (const bc of barcodes) {
          const val = String(bc.rawValue || '').replace(/[^0-9]/g, '');
          if (isValidIsbn(val)) return val;
        }
      } catch {
        // Fall through
      }
    }

    // 2. @zxing/library
    const zxing = await loadZxing();
    if (zxing && zxing.BrowserMultiFormatReader) {
      try {
        const reader = new zxing.BrowserMultiFormatReader();
        const result = await reader.decodeFromImageElement(img);
        const val = String(result?.getText() || '').replace(/[^0-9Xx]/g, '');
        if (isValidIsbn(val)) return val;
      } catch {
        // Fall through
      }
    }

    // 3. Gemini AI fallback (reads ISBN digits from photo)
    if (getGeminiApiKey() && navigator.onLine !== false) {
      try {
        const aiRes = await recognizeBookCover(fileOrBlob);
        const isbn = aiRes.isbn13 || aiRes.isbn10 || '';
        if (isValidIsbn(isbn)) return isbn;
      } catch {
        // Fall through
      }
    }

    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
