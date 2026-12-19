/**
 * Duplicate prevention.
 *
 * A customer links only on one strong hit: the same normalized phone, the
 * same email, or a DealersCloud id already stored from the credit-app feed.
 * A name-only hit is weak. Several strong hits are ambiguous. Both stop
 * before any create and return needs_review with the candidates.
 *
 * A deal links only when one hit shares the VIN or stock AND the buyer.
 * A vehicle hit for a different buyer is not a second deal we are allowed
 * to open.
 */
import { emailKey, firstString, isRecord, nameKey, phoneKey, posInt, stockKey, vinKey } from './normalize';
import type { Candidate, MatchDecision } from './types';

export interface CustomerKeys {
  phone: string;
  email: string;
  name: string;
  /** Numeric id already stored on the deal, including the credit-app feed. */
  storedId: number | null;
  /** Raw credit-app id when it is present but not a positive integer. */
  unresolvedStoredId: string | null;
}

export interface CustomerHit {
  id: number;
  name: string;
  phone: string;
  email: string;
  source: string;
}

export interface DealKeys {
  vin: string;
  stock: string;
  buyerId: number | null;
  phone: string;
  email: string;
  storedId: number | null;
  unresolvedStoredId: string | null;
}

export interface DealHit {
  id: number;
  buyerId: number | null;
  vin: string;
  stock: string;
  phone: string;
  email: string;
  name: string;
  source: string;
}

const empty = (action: MatchDecision['action'], reason: string, candidates: Candidate[] = [], id: number | null = null): MatchDecision => ({
  action,
  id,
  reason,
  candidates,
  executed: false,
});

export function customerKeysFrom(input: {
  phone?: unknown;
  email?: unknown;
  firstName?: unknown;
  lastName?: unknown;
  storedId?: unknown;
  creditAppId?: unknown;
}): CustomerKeys {
  const stored = posInt(input.storedId) || posInt(input.creditAppId);
  const rawCredit = String(input.creditAppId ?? '').trim();
  return {
    phone: phoneKey(input.phone),
    email: emailKey(input.email),
    name: nameKey(input.firstName, input.lastName),
    storedId: stored,
    unresolvedStoredId: !stored && rawCredit ? rawCredit : null,
  };
}

export function parseCustomerHits(raw: unknown, source: string): CustomerHit[] {
  const rows = Array.isArray(raw) ? raw : [];
  const hits: CustomerHit[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const id = posInt(row.CustomerID) || posInt(row.BusinessID) || posInt(row.ApplicantID) || posInt(row.Id) || posInt(row.ID);
    if (!id) continue;
    const first = firstString(row, ['FirstName', 'firstName']);
    const last = firstString(row, ['LastName', 'lastName']);
    hits.push({
      id,
      name: nameKey(first, last, firstString(row, ['Customer', 'BusinessName', 'Name', 'FullName'])),
      phone: phoneKey(firstString(row, ['Phone', 'PhoneNumber', 'Cell', 'Mobile'])),
      email: emailKey(firstString(row, ['EmailAddress', 'Email', 'email'])),
      source,
    });
  }
  return dedupeHits(hits);
}

function dedupeHits(hits: CustomerHit[]): CustomerHit[] {
  const byId = new Map<number, CustomerHit>();
  for (const hit of hits) {
    const prev = byId.get(hit.id);
    if (!prev) {
      byId.set(hit.id, hit);
      continue;
    }
    byId.set(hit.id, {
      ...prev,
      name: prev.name || hit.name,
      phone: prev.phone || hit.phone,
      email: prev.email || hit.email,
    });
  }
  return [...byId.values()];
}

function toCandidate(hit: CustomerHit): Candidate {
  return { id: hit.id, name: hit.name || undefined, phone: hit.phone || undefined, email: hit.email || undefined, source: hit.source };
}

/**
 * Strong means one phone or one email. Name-only never links and never creates.
 * A stored numeric id (credit-app feed or a previous push) links without a search.
 */
export function decideCustomerMatch(keys: CustomerKeys, hits: CustomerHit[]): MatchDecision {
  if (keys.storedId) return empty('linked_existing', 'stored_id', [], keys.storedId);
  if (keys.unresolvedStoredId) {
    return empty('needs_review', 'unresolved_credit_app_id', [{ id: keys.unresolvedStoredId, source: 'credit_app_feed' }]);
  }
  if (!keys.phone && !keys.email && !keys.name) return empty('needs_review', 'insufficient_identity');

  const phoneHits = keys.phone ? hits.filter((hit) => hit.phone && hit.phone === keys.phone) : [];
  const emailHits = keys.email ? hits.filter((hit) => hit.email && hit.email === keys.email) : [];
  const strong = dedupeHits([...phoneHits, ...emailHits]);
  if (strong.length === 1) {
    const via = phoneHits.some((hit) => hit.id === strong[0].id) ? 'phone' : 'email';
    return empty('linked_existing', via, [toCandidate(strong[0])], strong[0].id);
  }
  if (strong.length > 1) return empty('needs_review', 'ambiguous', strong.map(toCandidate));

  const nameHits = keys.name ? hits.filter((hit) => hit.name && hit.name === keys.name) : [];
  if (nameHits.length) return empty('needs_review', 'weak_name_only', dedupeHits(nameHits).map(toCandidate));
  return empty('created', 'no_match');
}

export function parseDealHits(raw: unknown, source: string): DealHit[] {
  const rows = Array.isArray(raw) ? raw : [];
  const hits: DealHit[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const info = isRecord(row.DealInfo) ? row.DealInfo : row;
    const id = posInt(info.DealID) || posInt(row.DealID) || posInt(row.Id);
    if (!id) continue;
    hits.push({
      id,
      buyerId: posInt(info.BuyerID) || posInt(row.BuyerID) || posInt(row.CustomerID),
      vin: vinKey(firstString(info, ['VIN', 'Vin']) || firstString(row, ['VIN', 'Vin'])),
      stock: stockKey(firstString(info, ['StockNumber', 'Stock']) || firstString(row, ['StockNumber', 'Stock'])),
      phone: phoneKey(firstString(row, ['Phone', 'PhoneNumber'])),
      email: emailKey(firstString(row, ['EmailAddress', 'Email'])),
      name: nameKey(undefined, undefined, firstString(row, ['Customer', 'BuyerName', 'Name'])),
      source,
    });
  }
  const byId = new Map<number, DealHit>();
  for (const hit of hits) if (!byId.has(hit.id)) byId.set(hit.id, hit);
  return [...byId.values()];
}

function buyerMatches(hit: DealHit, keys: DealKeys): boolean {
  if (keys.buyerId && hit.buyerId && hit.buyerId === keys.buyerId) return true;
  if (keys.phone && hit.phone && hit.phone === keys.phone) return true;
  if (keys.email && hit.email && hit.email === keys.email) return true;
  return false;
}

function vehicleMatches(hit: DealHit, keys: DealKeys): boolean {
  if (keys.vin && hit.vin && hit.vin === keys.vin) return true;
  if (keys.stock && hit.stock && hit.stock === keys.stock) return true;
  return false;
}

export function decideDealMatch(keys: DealKeys, hits: DealHit[]): MatchDecision {
  const unique = new Map<number, DealHit>();
  for (const hit of hits) if (!unique.has(hit.id)) unique.set(hit.id, hit);
  hits = [...unique.values()];
  if (keys.storedId) return empty('linked_existing', 'stored_id', [], keys.storedId);
  if (keys.unresolvedStoredId) {
    return empty('needs_review', 'unresolved_deal_id', [{ id: keys.unresolvedStoredId, source: 'stored_deal_id' }]);
  }
  if (!keys.vin && !keys.stock) return empty('needs_review', 'missing_vehicle');

  const vehicleHits = hits.filter((hit) => vehicleMatches(hit, keys));
  const owned = vehicleHits.filter((hit) => buyerMatches(hit, keys));
  const candidates = (rows: DealHit[]): Candidate[] => rows.map((hit) => ({
    id: hit.id,
    name: hit.name || undefined,
    phone: hit.phone || undefined,
    email: hit.email || undefined,
    vin: hit.vin || undefined,
    stock: hit.stock || undefined,
    source: hit.source,
  }));
  if (owned.length === 1) return empty('linked_existing', 'vin_or_stock_and_buyer', candidates(owned), owned[0].id);
  if (owned.length > 1) return empty('needs_review', 'ambiguous_deal', candidates(owned));
  if (vehicleHits.length) return empty('needs_review', 'vehicle_without_buyer', candidates(vehicleHits));
  if (!keys.buyerId && !keys.phone && !keys.email) return empty('needs_review', 'missing_buyer');
  return empty('created', 'no_match');
}
