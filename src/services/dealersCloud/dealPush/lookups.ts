/** Turn DealersCloud list payloads into id/name pairs and cache them. */
import { emptyLookups } from './config';
import { extractRecords, firstString, posInt } from './normalize';
import type { DcLookups, NamedId } from './types';

const TTL_MS = 15 * 60 * 1000;
const cache = new Map<string, { at: number; value: DcLookups }>();

export function namedIds(raw: unknown): NamedId[] {
  const out: NamedId[] = [];
  const seen = new Set<number>();
  for (const row of extractRecords(raw)) {
    const id = posInt(row.ItemID)
      || posInt(row.ID)
      || posInt(row.Id)
      || posInt(row.EmployeeID)
      || posInt(row.BusinessID)
      || posInt(row.StatusID)
      || posInt(row.LeadSourceID)
      || posInt(row.FeeCategoryID)
      || posInt(row.DescriptionID);
    const name = firstString(row, ['Description', 'Name', 'BusinessName', 'EmployeeName', 'FullName', 'StatusName', 'Title']);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name });
  }
  return out;
}

export function cacheLookups(dealershipId: number, value: DcLookups): void {
  cache.set(String(dealershipId), { at: Date.now(), value });
}

export function cachedLookups(dealershipId: number): DcLookups | null {
  const hit = cache.get(String(dealershipId));
  if (!hit || Date.now() - hit.at > TTL_MS) return null;
  return hit.value;
}

export function clearLookupCache(): void {
  cache.clear();
}

export async function loadLookups(dealershipId: number, fetchLookups: () => Promise<DcLookups>): Promise<DcLookups> {
  const hit = cachedLookups(dealershipId);
  if (hit) return hit;
  try {
    const value = await fetchLookups();
    cacheLookups(dealershipId, value);
    return value;
  } catch {
    return emptyLookups();
  }
}
