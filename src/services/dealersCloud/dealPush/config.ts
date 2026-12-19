/**
 * DealersCloud deal-push configuration.
 *
 * Credentials are read by name only. When any of them is missing the push
 * makes no HTTP call and logs that fact once per process.
 *
 * DEALERS_CLOUD_DEAL_PUSH — on unless false / 0 / off / no.
 * DEALERS_CLOUD_SYNC_DRY_RUN — on unless the value is exactly "false"
 *   (any case). Dry run stores payloads and match decisions and sends no writes.
 * DEALERS_CLOUD_PUSH_SENSITIVE — off unless 1 / true / on / yes.
 *   SSN, date of birth, and driver license stay off the payload when off.
 * DEALERS_CLOUD_PUSH_ALLOW_DEAL_NUMBERS — optional comma/space list of deal
 *   numbers. When set, live writes run only for those deals.
 */
import logger from '../../../utils/logger';
import { envEnabled, envOptIn } from '../../../utils/envFlag';
import type { DcLookups, DcMappingOverrides, PushContext } from './types';

export const CREDENTIAL_ENV = [
  'DEALERSCLOUD_API_BASE_URL',
  'DEALERSCLOUD_API_USERNAME',
  'DEALERSCLOUD_API_PASSWORD',
  'DEALERSCLOUD_API_DEALERSHIP_ID',
  'DEALERSCLOUD_API_USER_ID',
] as const;

let inertLogged = false;

export function dealPushEnabled(): boolean {
  return envEnabled('DEALERS_CLOUD_DEAL_PUSH');
}

/** On unless the variable is explicitly false. */
export function dealPushDryRun(): boolean {
  return String(process.env.DEALERS_CLOUD_SYNC_DRY_RUN ?? '').trim().toLowerCase() !== 'false';
}

export function pushSensitiveEnabled(): boolean {
  return envOptIn('DEALERS_CLOUD_PUSH_SENSITIVE');
}

export function credentialsConfigured(): boolean {
  return CREDENTIAL_ENV.every((name) => String(process.env[name] || '').trim() !== '');
}

export function logInertOnce(): void {
  if (inertLogged) return;
  inertLogged = true;
  logger.warn('DealersCloud deal push is inert because API credentials are not set');
}

/** Reset only for unit tests. */
export function resetInertLogForTests(): void {
  inertLogged = false;
}

export function pushAllowlist(): number[] | null {
  const raw = process.env.DEALERS_CLOUD_PUSH_ALLOW_DEAL_NUMBERS;
  if (raw == null || String(raw).trim() === '') return null;
  return String(raw)
    .split(/[\s,]+/)
    .map((part) => Number(part))
    .filter((n) => Number.isInteger(n) && n > 0);
}

export function dealershipIdFromEnv(): number {
  const n = Number(String(process.env.DEALERSCLOUD_API_DEALERSHIP_ID || '').trim());
  return Number.isInteger(n) && n > 0 ? n : 0;
}

export function apiUserIdFromEnv(): number {
  const n = Number(String(process.env.DEALERSCLOUD_API_USER_ID || '').trim());
  return Number.isInteger(n) && n > 0 ? n : 0;
}

export function apiBaseUrl(): string {
  return String(process.env.DEALERSCLOUD_API_BASE_URL || '').trim().replace(/\/+$/, '');
}

export function emptyLookups(): DcLookups {
  return {
    employees: [],
    leadSources: [],
    dealStatuses: [],
    customerStatuses: [],
    lienHolders: [],
    feeCategories: [],
    taxCategories: [],
    afterMarketTypes: [],
    housingStatuses: [],
  };
}

export function pushContextFromEnv(overrides: DcMappingOverrides = {}, lookups: DcLookups = emptyLookups()): PushContext {
  return {
    dryRun: dealPushDryRun(),
    sensitive: pushSensitiveEnabled(),
    allowlist: pushAllowlist(),
    configured: credentialsConfigured(),
    dealershipId: dealershipIdFromEnv(),
    userId: apiUserIdFromEnv(),
    frontendUrl: String(process.env.FRONTEND_URL || '').trim().replace(/\/+$/, ''),
    overrides,
    lookups,
  };
}
