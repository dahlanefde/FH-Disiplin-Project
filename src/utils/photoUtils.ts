import { APPS_SCRIPT_URL } from '../config.js';
import { getLocalTimeString } from './dateUtils';

export interface CompressedPhotoResult {
  imageDataUrl: string;
  thumbDataUrl: string;
  sizeKB: number;
  jamLokal: string;
}

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file foto.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Format gambar tidak didukung.'));
      img.onload = () => resolve(img);
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function estimateDataUrlKB(dataUrl: string): number {
  const base64 = dataUrl.split(',')[1] || '';
  const bytes = Math.ceil((base64.length * 3) / 4);
  return Math.max(1, Math.round(bytes / 1024));
}

/**
 * Compresses photo via HTML5 Canvas:
 * - Semi-flexible center-crop ONLY for extreme ratios (>4:3 portrait -> 3:4, >16:9 landscape -> 16:9);
 *   standard ratios (4:3, 3:4, 16:9, 1:1) remain 100% untouched
 * - Max longest edge 1280px, JPEG quality 0.78 (auto-fallback to 0.68 if >1.3M chars / ~1 MB Apps Script cap)
 * - High-quality canvas downscaling + 2-line bottom watermark (activity & group, date & WIB time)
 */
export async function compressAndWatermarkPhoto(
  file: File,
  options: {
    tanggal: string;
    namaKegiatan?: string;
    targetGrup: string;
    unit?: string;
  }
): Promise<CompressedPhotoResult> {
  const img = await loadImageFromFile(file);
  const jamLokal = getLocalTimeString();

  // Semi-flexible center-crop only for extreme aspect ratios
  let srcX = 0;
  let srcY = 0;
  let srcW = img.width;
  let srcH = img.height;

  if (img.height > img.width && img.height / img.width > 4 / 3) {
    // Extreme portrait (e.g. 9:20) -> symmetric top/bottom crop to 3:4
    const targetH = Math.max(1, Math.round(img.width * (4 / 3)));
    srcY = Math.max(0, Math.round((img.height - targetH) / 2));
    srcH = Math.min(img.height - srcY, targetH);
  } else if (img.width > img.height && img.width / img.height > 16 / 9) {
    // Extreme panoramic landscape -> symmetric left/right crop to 16:9
    const targetW = Math.max(1, Math.round(img.height * (16 / 9)));
    srcX = Math.max(0, Math.round((img.width - targetW) / 2));
    srcW = Math.min(img.width - srcX, targetW);
  }

  const MAX_LONGEST_EDGE = 1280;
  const longestEdge = Math.max(srcW, srcH);
  const scale =
    longestEdge > MAX_LONGEST_EDGE ? MAX_LONGEST_EDGE / longestEdge : 1;
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser tidak mendukung HTML5 Canvas.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, width, height);

  // Draw 2-line bottom watermark strip with high-contrast scrim
  const primaryFontSize = Math.max(15, Math.min(24, Math.round(width * 0.022)));
  const secondaryFontSize = Math.max(
    13,
    Math.min(19, Math.round(primaryFontSize * 0.82))
  );
  const lineGap = Math.max(6, Math.round(primaryFontSize * 0.35));
  const padY = Math.max(12, Math.round(primaryFontSize * 0.65));
  const barHeight = padY * 2 + primaryFontSize + lineGap + secondaryFontSize;
  const paddingX = Math.max(16, Math.round(width * 0.024));
  const maxTextWidth = Math.max(80, width - paddingX * 2);

  ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
  ctx.fillRect(0, height - barHeight, width, barHeight);

  const unitLabel = options.unit
    ? ` (${
        options.unit === 'semua'
          ? 'Putra & Putri'
          : options.unit === 'putra'
          ? 'Putra'
          : 'Putri'
      })`
    : '';
  const cleanActivity = (options.namaKegiatan || '').trim();
  const primaryText = cleanActivity
    ? `${cleanActivity} · ${options.targetGrup}${unitLabel}`
    : `${options.targetGrup}${unitLabel}`;
  const secondaryText = `${options.tanggal}  |  ${jamLokal} WIB`;

  ctx.textBaseline = 'middle';

  const line1Y = height - barHeight + padY + primaryFontSize / 2;
  ctx.font = `700 ${primaryFontSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(primaryText, paddingX, line1Y, maxTextWidth);

  const line2Y =
    height -
    barHeight +
    padY +
    primaryFontSize +
    lineGap +
    secondaryFontSize / 2;
  ctx.font = `500 ${secondaryFontSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
  ctx.fillText(secondaryText, paddingX, line2Y, maxTextWidth);

  let imageDataUrl = canvas.toDataURL('image/jpeg', 0.78);

  // Apps Script Code.gs ~1 MB safety guard
  if (imageDataUrl.length > 1300000) {
    imageDataUrl = canvas.toDataURL('image/jpeg', 0.68);
  }

  // Keep under Firestore rule limit (300 KB) only when Drive Apps Script is not configured
  const hasDriveEndpoint = (APPS_SCRIPT_URL || '').trim().length > 0;
  if (!hasDriveEndpoint && imageDataUrl.length > 270000) {
    imageDataUrl = canvas.toDataURL('image/jpeg', 0.62);
  }

  // Create crisp thumbnail for fast preview in cards (stays well below 100 KB Firestore cap)
  const THUMB_MAX_WIDTH = 320;
  const thumbScale = width > THUMB_MAX_WIDTH ? THUMB_MAX_WIDTH / width : 1;
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = Math.round(width * thumbScale);
  thumbCanvas.height = Math.round(height * thumbScale);
  const thumbCtx = thumbCanvas.getContext('2d');
  let thumbDataUrl = imageDataUrl;
  if (thumbCtx) {
    thumbCtx.imageSmoothingEnabled = true;
    thumbCtx.imageSmoothingQuality = 'high';
    thumbCtx.drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
    thumbDataUrl = thumbCanvas.toDataURL('image/jpeg', 0.72);
  }

  return {
    imageDataUrl,
    thumbDataUrl,
    sizeKB: estimateDataUrlKB(imageDataUrl),
    jamLokal,
  };
}

export function extractGoogleDriveFileId(url: string): string | null {
  const trimmed = (url || '').trim();
  if (!trimmed || trimmed.startsWith('data:')) return null;

  const match =
    trimmed.match(/lh3\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]+)/) ||
    trimmed.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/) ||
    trimmed.match(/drive\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/) ||
    trimmed.match(/drive\.google\.com\/uc\?[^#]*[?&]id=([a-zA-Z0-9_-]+)/) ||
    trimmed.match(/drive\.google\.com\/thumbnail\?[^#]*[?&]id=([a-zA-Z0-9_-]+)/);

  return match?.[1] || null;
}

export function deriveDriveThumbnailUrl(
  fotoUrl: string,
  fallbackThumb = ''
): string {
  const trimmed = (fotoUrl || '').trim();
  if (!trimmed) return fallbackThumb || '';

  const fileId = extractGoogleDriveFileId(trimmed);
  if (fileId) {
    return `https://lh3.googleusercontent.com/d/${fileId}=w320`;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  return fallbackThumb || trimmed;
}

/**
 * Builds an ordered list of direct <img> preview URLs (HD first, then Drive thumbnail fallbacks).
 * Converts Drive web viewer links (/view) into renderable direct image URLs with 0 Firebase reads.
 */
export function deriveDirectPhotoPreviewCandidates(
  fotoUrl: string,
  fallbackThumb = '',
  maxWidth = 1280
): string[] {
  const trimmed = (fotoUrl || '').trim();
  const trimmedFallback = (fallbackThumb || '').trim();
  const candidates: string[] = [];

  const pushUnique = (candidate: string) => {
    const clean = candidate.trim();
    if (clean && !candidates.includes(clean)) {
      candidates.push(clean);
    }
  };

  if (trimmed.startsWith('data:')) {
    pushUnique(trimmed);
    return candidates;
  }

  const fileId =
    extractGoogleDriveFileId(trimmed) ||
    extractGoogleDriveFileId(trimmedFallback);

  if (fileId) {
    pushUnique(`https://lh3.googleusercontent.com/d/${fileId}=w${maxWidth}`);
    pushUnique(
      `https://drive.google.com/thumbnail?id=${fileId}&sz=w${maxWidth}`
    );
    if (trimmedFallback) pushUnique(trimmedFallback);
    pushUnique(`https://lh3.googleusercontent.com/d/${fileId}=w320`);
    return candidates;
  }

  if (trimmed) pushUnique(trimmed);
  if (trimmedFallback) pushUnique(trimmedFallback);
  return candidates;
}

export function deriveDirectPhotoPreviewUrl(
  fotoUrl: string,
  fallbackThumb = '',
  maxWidth = 960
): string {
  return (
    deriveDirectPhotoPreviewCandidates(fotoUrl, fallbackThumb, maxWidth)[0] ||
    ''
  );
}

export function deriveOriginalDriveUrl(fotoUrl: string): string | null {
  const trimmed = (fotoUrl || '').trim();
  if (!trimmed || trimmed.startsWith('data:')) return null;

  const fileId = extractGoogleDriveFileId(trimmed);
  if (fileId) {
    if (/^https?:\/\/drive\.google\.com\//i.test(trimmed)) {
      return trimmed;
    }
    return `https://drive.google.com/file/d/${fileId}/view`;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  return null;
}

export interface UploadPhotoResult {
  fotoUrl: string;
  thumbUrl: string;
  uploadedToDrive: boolean;
}

/**
 * Uploads compressed photo to Google Apps Script (if APPS_SCRIPT_URL is configured)
 * using text/plain;charset=utf-8 (anti-CORS) with 1x automatic retry.
 * Returns a lightweight Google Drive thumbnail URL (=w320) so Firestore stores < 1 KB.
 */
export async function uploadPhotoToAppsScript(
  imageDataUrl: string,
  fileName: string,
  monthFolder: string
): Promise<UploadPhotoResult> {
  const endpoint = (APPS_SCRIPT_URL || '').trim();
  if (!endpoint) {
    return {
      fotoUrl: imageDataUrl,
      thumbUrl: imageDataUrl,
      uploadedToDrive: false,
    };
  }

  const imageBase64 = imageDataUrl.includes(',')
    ? imageDataUrl.split(',')[1]
    : imageDataUrl;

  const payload = JSON.stringify({
    imageBase64,
    fileName,
    monthFolder,
  });

  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller
      ? setTimeout(() => controller.abort(), 25000)
      : null;

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: payload,
        signal: controller?.signal,
      });

      if (timeoutId) clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`Upload gagal (HTTP ${response.status})`);
      }

      const text = await response.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(text);
      } catch {
        // Apps Script might return a plain URL string
        if (text.startsWith('http')) {
          const cleanUrl = text.trim();
          return {
            fotoUrl: cleanUrl,
            thumbUrl: deriveDriveThumbnailUrl(cleanUrl),
            uploadedToDrive: true,
          };
        }
        throw new Error('Respons server unggah foto tidak valid.');
      }

      if (parsed.error) {
        throw new Error(String(parsed.error));
      }

      const driveUrl =
        (parsed.url as string) ||
        (parsed.fileUrl as string) ||
        (parsed.webViewLink as string) ||
        (parsed.driveUrl as string) ||
        imageDataUrl;

      const uploaded = /^https?:\/\//i.test(driveUrl);
      return {
        fotoUrl: driveUrl,
        thumbUrl: uploaded
          ? deriveDriveThumbnailUrl(driveUrl)
          : imageDataUrl,
        uploadedToDrive: uploaded,
      };
    } catch (err) {
      if (timeoutId) clearTimeout(timeoutId);
      if (err instanceof DOMException && err.name === 'AbortError') {
        lastError = new Error(
          'Waktu unggah foto habis (koneksi internet terlalu lambat).'
        );
      } else {
        lastError =
          err instanceof Error ? err : new Error('Gagal mengunggah foto.');
      }
      if (attempt < 2 && (typeof navigator === 'undefined' || navigator.onLine)) {
        await new Promise((r) => setTimeout(r, 700));
      } else {
        break;
      }
    }
  }

  throw lastError || new Error('Gagal mengunggah foto setelah 2 percobaan.');
}

/**
 * Generates an inline SVG preview for pre-seeded demo attendance record
 * (no fragile external URLs).
 */
export function createDemoProofDataUrl(
  tanggal: string,
  jam: string,
  targetGrup: string
): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600" viewBox="0 0 900 600">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#065f46"/>
        <stop offset="100%" stop-color="#047857"/>
      </linearGradient>
    </defs>
    <rect width="900" height="600" fill="url(#bg)"/>
    <g opacity="0.14" stroke="#ffffff" stroke-width="1.5" fill="none">
      <circle cx="450" cy="260" r="140"/>
      <circle cx="450" cy="260" r="100"/>
      <rect x="350" y="160" width="200" height="200" transform="rotate(45 450 260)"/>
    </g>
    <text x="450" y="245" fill="#ecfdf5" font-family="sans-serif" font-size="28" font-weight="700" text-anchor="middle">Dokumentasi Kehadiran Santri</text>
    <text x="450" y="288" fill="#a7f3d0" font-family="sans-serif" font-size="18" text-anchor="middle">Contoh Foto Bukti Mode Simulasi Lokal</text>
    <rect x="0" y="544" width="900" height="56" fill="rgba(15,23,42,0.82)"/>
    <text x="24" y="578" fill="#ffffff" font-family="sans-serif" font-size="18" font-weight="600">${tanggal}  |  ${jam} WIB  |  ${targetGrup} (Putra)</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
