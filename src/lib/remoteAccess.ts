/**
 * Remote-control helpers: the session token carried by every remote link and
 * the QR code shown in Settings → Automation. Free and local: QR generation
 * happens in-process with `qrcode-generator` (MIT), no external image service.
 */
import qrcode from 'qrcode-generator';

const TOKEN_BYTES = 16;

/** 32 hex characters from the platform CSPRNG (with a Math.random fallback). */
export function generateRemoteToken(): string {
  const bytes = new Uint8Array(TOKEN_BYTES);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Inline SVG QR code for the given URL (scannable by any phone camera). */
export function buildRemoteQrSvg(url: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  return qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
}
