// The Plus profile picture's shape in the shell (mobile/www): crop to the circle, 256×256, WebP else JPEG, up to 100 KB.
// The shell loads classic scripts and cannot import web/plus-avatar.mjs, so the numbers and the crop math are copied here;
// tests/unit/mobile-avatar.mjs checks they give the same answers as web/plus-avatar.mjs, so the two cannot drift apart.
(function () {
  const MAX_BYTES = 100 * 1024;
  const SIZE = 256;
  const ZOOM = Object.freeze({ min: 1, max: 2.5, step: 0.01, initial: 1.25 });
  const PAN_LIMIT = 0.4;
  const MASK_INSET = 0.08;
  const MASK_SIDE = 1 - 2 * MASK_INSET;

  function clampZoom(value) {
    return Math.max(ZOOM.min, Math.min(ZOOM.max, Number.isFinite(value) ? value : ZOOM.initial));
  }

  function clampPan({ x, y }, image, zoom) {
    const limitOf = length => {
      if (!image) return PAN_LIMIT;
      const short = Math.min(image.width, image.height);
      return Math.min(PAN_LIMIT, Math.max(0, clampZoom(zoom) * length / (2 * short) - MASK_SIDE / 2));
    };
    const limit = (value, max) => Math.max(-max, Math.min(max, Number.isFinite(value) ? value : 0));
    return { x: limit(x, limitOf(image?.width)), y: limit(y, limitOf(image?.height)) };
  }

  function previewRect(image, view, frame) {
    const zoom = clampZoom(view.zoom);
    const pan = clampPan(view, image, zoom);
    const scale = frame / Math.min(image.width, image.height) * zoom;
    const width = image.width * scale;
    const height = image.height * scale;
    return { dx: frame / 2 + pan.x * frame - width / 2, dy: frame / 2 + pan.y * frame - height / 2, width, height };
  }

  function cropRect(image, view) {
    const zoom = clampZoom(view.zoom);
    const pan = clampPan(view, image, zoom);
    const short = Math.min(image.width, image.height);
    const side = Math.min(short, MASK_SIDE * short / zoom);
    const center = (length, offset) => length / 2 - offset * short / zoom;
    const start = (length, offset) => Math.max(0, Math.min(length - side, center(length, offset) - side / 2));
    return { sx: start(image.width, pan.x), sy: start(image.height, pan.y), side };
  }

  /** The Plus api's HTTP status → the message's code (avatar.errors.<code>); 0 (unreachable) and the rest are "failed". */
  function failure(status) {
    return { 413: 'tooLarge', 400: 'image', 409: 'noGooglePhoto', 429: 'busy', 503: 'unavailable' }[status] || 'failed';
  }

  const toBlob = (canvas, type, quality) => new Promise(resolve => {
    try { canvas.toBlob(resolve, type, quality); } catch { resolve(null); }
  });

  /** The cropped picture as a Blob; throws { code: 'image' | 'tooLarge' }. Redrawing on a canvas drops EXIF and the like. */
  async function encode(image, view) {
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const context = canvas.getContext('2d');
    if (!context) throw { code: 'image' };
    const { sx, sy, side } = cropRect(image, view);
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, sx, sy, side, side, 0, 0, SIZE, SIZE);
    for (const type of ['image/webp', 'image/jpeg']) {
      for (const quality of [0.9, 0.8, 0.7, 0.6]) {
        const blob = await toBlob(canvas, type, quality);
        // A WebView that cannot write WebP answers PNG: go on to JPEG
        if (!blob || blob.type !== type) break;
        if (blob.size <= MAX_BYTES) return blob;
      }
    }
    throw { code: 'tooLarge' };
  }

  async function base64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  }

  window.shellAvatar = Object.freeze({
    MAX_BYTES, SIZE, ZOOM, PAN_LIMIT, MASK_INSET, clampZoom, clampPan, previewRect, cropRect, failure, encode, base64,
  });
})();
