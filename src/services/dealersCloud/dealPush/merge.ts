/**
 * DealersCloud wins.
 *
 * A field DC already holds is left alone when Suprah has a different value,
 * and the difference is recorded. Empty DC fields (blank, null, or an id of 0)
 * take the Suprah value. DC collections are never replaced wholesale: known
 * rows are merged by identity and unknown DC rows stay.
 */
import { isRecord } from './normalize';
import type { Conflict } from './types';

const ARRAY_IDENTITY: Record<string, (row: Record<string, unknown>) => string | null> = {
  TradeIns: (row) => text(row.VIN).toUpperCase() || text(row.StockNumber).toUpperCase(),
  DealershipFees: (row) => text(row.Description),
  StateFees: (row) => text(row.Description),
  DealAllFeesIncluded: (row) => text(row.Description),
  Taxes: (row) => text(row.Description),
  AfterMarketProducts: (row) => text(row.Description) || text(row.Code),
  Phones: (row) => String(row.PhoneNumber || '').replace(/\D/g, '') || null,
  Emails: (row) => text(row.EmailAddress).toLowerCase() || null,
};

function text(value: unknown): string {
  return String(value ?? '').trim();
}

function isEmpty(key: string, value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string' && value.trim() === '') return true;
  if (/id$/i.test(key) && (value === 0 || value === '0')) return true;
  return false;
}

function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (typeof a === 'string' && typeof b === 'string') return a.trim() === b.trim();
  if (typeof a === 'boolean' && typeof b === 'boolean') return a === b;
  return JSON.stringify(a) === JSON.stringify(b);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function mergeDcWins(existing: unknown, incoming: unknown, path = ''): { merged: unknown; conflicts: Conflict[] } {
  const conflicts: Conflict[] = [];
  const merged = mergeNode(existing, incoming, path, conflicts);
  return { merged, conflicts };
}

function mergeNode(existing: unknown, incoming: unknown, path: string, conflicts: Conflict[]): unknown {
  if (incoming === undefined || incoming === null || incoming === '') return existing === undefined ? incoming : existing;
  if (Array.isArray(incoming)) return mergeArray(existing, incoming, path, conflicts);
  if (isRecord(incoming) && (existing === undefined || isRecord(existing))) {
    return mergeObject(isRecord(existing) ? existing : {}, incoming, path, conflicts);
  }
  if (isEmpty(path.split('.').pop() || '', existing)) return incoming;
  if (!same(existing, incoming)) {
    conflicts.push({ path: path || '(root)', dcValue: existing, suprahValue: incoming });
  }
  return existing;
}

function mergeObject(existing: Record<string, unknown>, incoming: Record<string, unknown>, path: string, conflicts: Conflict[]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...existing };
  const keys = new Set([...Object.keys(existing), ...Object.keys(incoming)]);
  for (const key of keys) {
    if (!(key in incoming)) continue;
    const nextPath = path ? `${path}.${key}` : key;
    if (key === 'DownPayments') {
      out[key] = mergeDownPayments(existing[key], incoming[key], nextPath, conflicts);
      continue;
    }
    out[key] = mergeNode(existing[key], incoming[key], nextPath, conflicts);
  }
  return out;
}

function mergeDownPayments(existing: unknown, incoming: unknown, path: string, conflicts: Conflict[]): unknown {
  if (!Array.isArray(existing) || existing.length === 0) return incoming;
  const dcAmount = sumAmounts(existing);
  const ours = sumAmounts(Array.isArray(incoming) ? incoming : []);
  if (ours > 0 && dcAmount !== ours) conflicts.push({ path, dcValue: dcAmount, suprahValue: ours });
  return existing;
}

function sumAmounts(rows: unknown[]): number {
  let total = 0;
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const down = isRecord(row._DownPayment) ? row._DownPayment : row;
    const amount = typeof down.Amount === 'number' ? down.Amount : 0;
    total += amount;
  }
  return Math.round(total * 100) / 100;
}

function mergeArray(existing: unknown, incoming: unknown[], path: string, conflicts: Conflict[]): unknown[] {
  const keyName = path.split('.').pop() || '';
  const identify = ARRAY_IDENTITY[keyName];
  if (!Array.isArray(existing) || existing.length === 0) return clone(incoming);
  if (!identify) {
    conflicts.push({ path, dcValue: existing.length, suprahValue: incoming.length });
    return existing;
  }
  const out = existing.map((row) => (isRecord(row) ? { ...row } : row));
  for (const item of incoming) {
    if (!isRecord(item)) continue;
    const id = identify(item);
    if (!id) {
      out.push(clone(item));
      continue;
    }
    const index = out.findIndex((row) => isRecord(row) && identify(row) === id);
    if (index < 0) {
      out.push(clone(item));
      continue;
    }
    out[index] = mergeObject(out[index] as Record<string, unknown>, item, `${path}[${id}]`, conflicts);
  }
  return out;
}
