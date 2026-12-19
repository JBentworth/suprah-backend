/** Pure helpers for ids, phones, names, and loosely shaped DC responses. */

export function posInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    if (Number.isSafeInteger(n) && n > 0) return n;
  }
  return null;
}

export function digits(value: unknown): string {
  return String(value ?? '').replace(/\D/g, '');
}

/** Compare phones on the last 10 digits so +1 and punctuation do not fork a customer. */
export function phoneKey(value: unknown): string {
  const d = digits(value);
  if (d.length === 11 && d.startsWith('1')) return d.slice(1);
  return d.length >= 10 ? d.slice(-10) : d;
}

export function emailKey(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

export function nameKey(first?: unknown, last?: unknown, full?: unknown): string {
  const combined = full != null && String(full).trim()
    ? String(full)
    : `${String(first ?? '')} ${String(last ?? '')}`;
  return combined.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function vinKey(value: unknown): string {
  return String(value ?? '').trim().toUpperCase().replace(/\s+/g, '');
}

export function stockKey(value: unknown): string {
  return String(value ?? '').trim().toUpperCase();
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function extractRecords(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw.filter(isRecord);
  if (!isRecord(raw)) return [];
  const keys = ['Items', 'items', 'Data', 'data', 'Results', 'results', 'Records', 'records', 'Deals', 'CRMListing', 'Leads', 'Vehicles', 'Value', 'value'];
  for (const key of keys) {
    const inner = raw[key];
    if (Array.isArray(inner)) return inner.filter(isRecord);
  }
  return [raw];
}

const ID_KEYS = ['BusinessID', 'CustomerID', 'DealID', 'VehicleID', 'CreditApplicationID', 'AppraisalRequestID', 'CommentID', 'ApplicantID'];

export function extractId(raw: unknown, keys: string[] = ID_KEYS): number | null {
  const wanted = new Set(keys.map((key) => key.toLowerCase()));
  const seen = new Set<unknown>();
  const walk = (node: unknown, depth: number): number | null => {
    if (!node || typeof node !== 'object' || depth > 6 || seen.has(node)) return null;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) {
        const id = walk(item, depth + 1);
        if (id) return id;
      }
      return null;
    }
    const rec = node as Record<string, unknown>;
    for (const [key, value] of Object.entries(rec)) {
      if (!wanted.has(key.toLowerCase())) continue;
      const id = posInt(value);
      if (id) return id;
    }
    for (const value of Object.values(rec)) {
      if (value && typeof value === 'object') {
        const id = walk(value, depth + 1);
        if (id) return id;
      }
    }
    return null;
  };
  return walk(raw, 0);
}

export function firstString(rec: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

export function compact<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => compact(item)) as T;
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (inner === undefined || inner === null || inner === '') continue;
    out[key] = compact(inner);
  }
  return out as T;
}

export function idempotencyKey(dealId: string, step: string, material: string): string {
  return `${dealId}:${step}:${material}`;
}

export function isTimeoutError(err: unknown): boolean {
  const code = String((err as { code?: string } | null)?.code || '');
  const name = String((err as { name?: string } | null)?.name || '');
  const message = String((err as { message?: string } | null)?.message || err || '').toLowerCase();
  return code === 'ETIMEDOUT' || code === 'ECONNABORTED' || code === 'ABORT_ERR' || name === 'AbortError' || /timeout|timed out|aborted/.test(message);
}

export function errorText(err: unknown): string {
  const message = String((err as { message?: string } | null)?.message || err || 'DealersCloud push failed');
  return message
    .replace(/bearer\s+[a-z0-9._\-]+/gi, 'bearer [redacted]')
    .replace(/access_token["']?\s*[:=]\s*["']?[^"'\s&]+/gi, 'access_token=[redacted]')
    .replace(/password["']?\s*[:=]\s*["']?[^"'\s&]+/gi, 'password=[redacted]')
    .slice(0, 500);
}
