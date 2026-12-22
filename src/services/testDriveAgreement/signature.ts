const SIGNATURE_MAX = 200_000;
const DATA_URL = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/;

export function parseSignatureDataUrl(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) throw new Error('Sign in the signature box before continuing.');
  if (raw.length > SIGNATURE_MAX) throw new Error('Your signature is too large to save. Clear the signature box and sign again.');
  if (!DATA_URL.test(raw)) throw new Error("Your signature couldn't be read. Clear the signature box and sign again.");
  return raw;
}

export function signatureImageBuffer(dataUrl: string): { buffer: Buffer; mime: string } | null {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/.exec(dataUrl.replace(/\s+/g, ''));
  if (!match) return null;
  try {
    return { buffer: Buffer.from(match[2], 'base64'), mime: match[1] === 'image/jpg' ? 'image/jpeg' : match[1] };
  } catch {
    return null;
  }
}
