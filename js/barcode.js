let wasmDetectorPromise = null;

export function isValidIsbn(raw) {
  const clean = String(raw || '').replace(/[^0-9Xx]/g, '');
  return clean.length === 10 || clean.length === 13;
}

/**
 * Returns a BarcodeDetector instance restricted strictly to EAN-13 and EAN-8.
 * Uses native BarcodeDetector when available, otherwise loads the zxing-wasm powered
 * barcode-detector ponyfill for ultra-fast (<0.5s) local WebAssembly decoding on iOS Safari.
 */
async function getFastDetector() {
  if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
    try {
      return new window.BarcodeDetector({ formats: ['ean_13', 'ean_8'] });
    } catch {
      // Fall through to WASM ponyfill
    }
  }
  if (!wasmDetectorPromise) {
    wasmDetectorPromise = import('https://cdn.jsdelivr.net/npm/barcode-detector@3/dist/es/ponyfill.min.js')
      .then((mod) => {
        const DetectorCtor = mod.BarcodeDetector || mod.default;
        return new DetectorCtor({ formats: ['ean_13', 'ean_8'] });
      })
      .catch(() => null);
  }
  return wasmDetectorPromise;
}

/**
 * Starts rear-camera live ISBN scanning using center-ROI cropping and local WASM decoding.
 * Vibrates and automatically closes the camera immediately upon detection.
 */
export async function startIsbnScanner(videoEl, onDetected, onError) {
  let stream = null;
  let stopped = false;
  let rafId = null;
  let busy = false;
  const roiCanvas = document.createElement('canvas');
  const roiCtx = roiCanvas.getContext('2d', { willReadFrequently: true });

  function stop() {
    stopped = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
    if (videoEl) {
      videoEl.srcObject = null;
    }
    roiCanvas.width = 0;
    roiCanvas.height = 0;
  }

  try {
    const detector = await getFastDetector();
    if (!detector) {
      throw new Error('WASM_BARCODE_ENGINE_UNAVAILABLE');
    }

    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 }
      },
      audio: false
    });
    videoEl.srcObject = stream;
    await videoEl.play();

    const tick = async () => {
      if (stopped) return;
      if (!busy && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
        busy = true;
        try {
          const vw = videoEl.videoWidth;
          const vh = videoEl.videoHeight;
          // Crop center ROI (76% width x 36% height) for high-frequency local decoding
          const sx = Math.round(vw * 0.12);
          const sy = Math.round(vh * 0.32);
          const sw = Math.round(vw * 0.76);
          const sh = Math.round(vh * 0.36);

          const scale = sw > 640 ? 640 / sw : 1;
          roiCanvas.width = Math.max(1, Math.round(sw * scale));
          roiCanvas.height = Math.max(1, Math.round(sh * scale));
          roiCtx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, roiCanvas.width, roiCanvas.height);

          const barcodes = await detector.detect(roiCanvas);
          for (const bc of barcodes) {
            const val = String(bc.rawValue || '').replace(/[^0-9]/g, '');
            if (isValidIsbn(val)) {
              if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                navigator.vibrate(60);
              }
              stop();
              onDetected?.(val);
              return;
            }
          }
        } catch {
          // Ignore transient frame errors
        } finally {
          busy = false;
        }
      }
      if (!stopped) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
  } catch (err) {
    stop();
    onError?.(err);
  }

  return stop;
}

/**
 * Decodes an ISBN barcode from a temporary photo file using local WASM (EAN-13 / EAN-8 only).
 * - Resizes image to max 800px width on a temporary canvas before decoding.
 * - Enforces a strict 3-second timeout.
 * - NEVER stores the barcode photo in IndexedDB or as a book cover; releases memory immediately.
 */
export async function decodeIsbnFromImageFile(fileOrBlob, timeoutMs = 3000) {
  const url = URL.createObjectURL(fileOrBlob);
  const canvas = document.createElement('canvas');
  let timerId = null;

  try {
    const decodeTask = (async () => {
      const detector = await getFastDetector();
      if (!detector) return null;

      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });

      const maxW = 800;
      const scale = img.naturalWidth > maxW ? maxW / img.naturalWidth : 1;
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      const barcodes = await detector.detect(canvas);
      for (const bc of barcodes) {
        const val = String(bc.rawValue || '').replace(/[^0-9]/g, '');
        if (isValidIsbn(val)) return val;
      }
      return null;
    })();

    const timeoutTask = new Promise((resolve) => {
      timerId = setTimeout(() => resolve('__TIMEOUT__'), timeoutMs);
    });

    const result = await Promise.race([decodeTask, timeoutTask]);
    return result === '__TIMEOUT__' ? null : result;
  } catch {
    return null;
  } finally {
    if (timerId) clearTimeout(timerId);
    URL.revokeObjectURL(url);
    canvas.width = 0;
    canvas.height = 0;
  }
}
