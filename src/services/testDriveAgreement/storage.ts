/**
 * Test drive agreement files — driver's license photos and the signed PDF.
 *
 * Same protection as Deal Desk customer documents:
 *   - PRIVATE R2 bucket only
 *   - no local-disk fallback, so a license photo is never written to the API server
 *   - streamed back only through the authenticated staff API
 */
import crypto from 'crypto';
import { Readable } from 'stream';
import { storageService, BucketType } from '../storage.service';

export function agreementFolder(orgId: string, agreementId: string): string {
  return `test-drive-agreements/${orgId}/${agreementId}`;
}

export function agreementFileName(originalName: string): string {
  const ext = (originalName.match(/\.[a-z0-9]{1,5}$/i)?.[0] || '').toLowerCase();
  const base = originalName.replace(/\.[^.]*$/, '').replace(/[^\w\-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'file';
  return `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${base}${ext}`;
}

export async function putAgreementFile(
  orgId: string,
  agreementId: string,
  file: { buffer: Buffer; originalname: string; mimetype: string },
): Promise<string> {
  return storageService.upload(
    { buffer: file.buffer, originalname: agreementFileName(file.originalname), mimetype: file.mimetype },
    agreementFolder(orgId, agreementId),
    BucketType.PRIVATE,
    { allowLocalFallback: false, preserveFilename: true },
  );
}

export async function getAgreementFileStream(key: string): Promise<{ stream: Readable; contentType?: string } | null> {
  const res = await storageService.streamPrivateFile(key);
  return res ? { stream: res.stream, contentType: res.contentType } : null;
}

export async function getAgreementFileBuffer(key: string, maxBytes = 16 * 1024 * 1024): Promise<Buffer> {
  const res = await getAgreementFileStream(key);
  if (!res) throw new Error('File not found in storage');
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of res.stream) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += b.length;
    if (total > maxBytes) {
      res.stream.destroy();
      throw new Error('File too large');
    }
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

export async function deleteAgreementFile(key: string): Promise<void> {
  await storageService.delete(key, BucketType.PRIVATE);
}
