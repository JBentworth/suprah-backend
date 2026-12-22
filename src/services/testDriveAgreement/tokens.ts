/**
 * Customer test-drive link tokens. Same pattern as Deal Desk customer status
 * links: 32-byte token, store only the SHA-256 hash.
 */
import { createStatusToken, hashStatusToken, isStatusToken, tokenMatches } from '../dealDesk/customerStatus';
import config from '../../config';

export const TEST_DRIVE_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function mintTestDriveToken(): { token: string; tokenHash: string } {
  return createStatusToken();
}

export function hashTestDriveToken(token: string): string {
  return hashStatusToken(token);
}

export function isTestDriveToken(token: string): boolean {
  return isStatusToken(token);
}

export function testDriveTokenMatches(token: string, hash: unknown): boolean {
  return tokenMatches(token, hash);
}

export function testDrivePublicUrl(token: string): string {
  const base = String(config.frontendUrl || 'https://www.suprah-app.com').replace(/\/$/, '');
  return `${base}/test-drive/${token}`;
}

export function linkIsActive(
  link: { tokenHash?: string | null; expiresAt?: Date | string | null; revokedAt?: Date | string | null } | null | undefined,
  now = new Date(),
): boolean {
  if (!link?.tokenHash) return false;
  if (link.revokedAt) return false;
  if (!link.expiresAt) return false;
  return new Date(link.expiresAt).getTime() > now.getTime();
}
