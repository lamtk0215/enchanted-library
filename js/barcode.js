export function isBarcodeDetectorSupported() {
  return typeof window !== 'undefined' && 'BarcodeDetector' in window;
}

export function isValidIsbn(raw) {
  const clean = String(raw || '').replace(/[^0-9Xx]/g, '');
  return clean.length === 10 || clean.length === 13;
}

export async function startIsbnScanner(videoEl, onDetected, onError) {
  if (!isBarcodeDetectorSupported()) {
    onError?.(new Error('UNSUPPORTED'));
    return () => {};
  }

  let stream = null;
  let stopped = false;
  let rafId = null;

  try {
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
        // Ignore transient frame decode errors
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  } catch (err) {
    onError?.(err);
  }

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
  }

  return stop;
}
