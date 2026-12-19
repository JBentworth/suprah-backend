/**
 * Push one Deal Desk deal into DealersCloud without creating duplicates.
 *
 * Search before every create. One strong match is linked and updated.
 * Several candidates, or a name-only / vehicle-only match, stop at
 * needs_review. The step ledger accepts each create once; a timeout or a
 * response with no id re-searches and does not post that create again.
 */
import { randomUUID } from 'crypto';
import { logInertOnce } from './config';
import { licenseFrom, mapDealToDc, type MapInput } from './mapDeal';
import {
  decideCustomerMatch,
  decideDealMatch,
  parseCustomerHits,
  parseDealHits,
  type CustomerHit,
  type CustomerKeys,
  type DealHit,
  type DealKeys,
} from './match';
import { mergeDcWins } from './merge';
import {
  compact,
  errorText,
  extractId,
  extractRecords,
  idempotencyKey,
  isRecord,
  isTimeoutError,
  phoneKey,
  posInt,
  stockKey,
  vinKey,
} from './normalize';
import { redactSensitive } from './redact';
import type {
  Candidate,
  DealersCloudClient,
  DealLock,
  MatchDecision,
  PushContext,
  PushOutcome,
  StepLedger,
} from './types';

const LOCK_TTL_MS = 120_000;
const RETRYABLE = new Set(['create_timeout', 'create_no_id', 'create_unconfirmed', 'create_already_sent']);

export interface PushArgs {
  deal: any;
  ctx: PushContext;
  client: DealersCloudClient | null;
  lock: DealLock;
  ledger: StepLedger;
  token?: string;
  decrypt?: ((payload: string) => string | null) | null;
}

function blank(reason: string, action: MatchDecision['action'] = 'needs_review', id: number | null = null, candidates: Candidate[] = []): MatchDecision {
  return { action, id, reason, candidates, executed: false };
}

function allowlisted(ctx: PushContext, dealNumber: unknown): boolean {
  if (!ctx.allowlist) return true;
  const n = Number(dealNumber);
  return Number.isInteger(n) && ctx.allowlist.includes(n);
}

function overall(parts: MatchDecision[]): MatchDecision['action'] {
  if (parts.some((part) => part.action === 'needs_review')) return 'needs_review';
  if (parts.some((part) => part.action === 'created')) return 'created';
  return 'linked_existing';
}

export async function runDealPush(args: PushArgs): Promise<PushOutcome> {
  const token = args.token || randomUUID();
  const claimed = await args.lock.claim(token, LOCK_TTL_MS);
  if (!claimed) {
    return {
      ...emptyOutcome(),
      status: 'pending',
      blockedByLock: true,
      lastError: 'in_flight',
      matchDecision: 'needs_review',
      customer: blank('in_flight'),
      dealMatch: blank('in_flight'),
    };
  }
  try {
    return await runLocked(args);
  } finally {
    await args.lock.release(token);
  }
}

async function runLocked(args: PushArgs): Promise<PushOutcome> {
  const { deal, ctx, ledger } = args;
  const writes: string[] = [];
  const dealMongoId = String(deal?._id || deal?.id || '');
  const client = args.client;
  const canSearch = !!(client && ctx.configured);
  if (!canSearch) logInertOnce();
  const holdWrites = ctx.dryRun || !canSearch || !allowlisted(ctx, deal?.dealNumber);

  const sensitive = readSensitive(deal, ctx, args.decrypt);
  const snap = ledger.snapshot();
  const storedCustomer = storedCustomerId(deal, snap.customerId);
  const storedCo = posInt(deal?.dcPush?.dcCoBuyerId) || snap.coBuyerId;
  const storedDeal = storedDealId(deal, snap.dealId);
  const buyer = partyKeys(deal?.customer, storedCustomer.id, storedCustomer.unresolved);
  const coPerson = deal?.coBuyer?.present || deal?.coBuyer?.firstName || deal?.coBuyer?.lastName ? deal.coBuyer : null;

  let vehicleId = posInt(deal?.dcPush?.dcVehicleId);
  let vehicleReview: MatchDecision | null = null;
  if (canSearch && client && (buyer || true)) {
    const vin = vinKey(deal?.vehicle?.vin);
    const stock = stockKey(deal?.vehicle?.stockNumber);
    if (vin || stock) {
      const vehicle = await readVehicle(client, vin, stock);
      if (vehicle.review) vehicleReview = vehicle.review;
      else vehicleId = vehicle.id || vehicleId;
    }
  }

  let customer = canSearch && client
    ? await planCustomer(client, ledger, buyer, 'customer')
    : storedCustomer.id
      ? blank('stored_id', 'linked_existing', storedCustomer.id)
      : blank(storedCustomer.unresolved ? 'unresolved_credit_app_id' : 'search_unavailable', 'needs_review', null, storedCustomer.unresolved ? [{ id: storedCustomer.unresolved, source: 'credit_app_feed' }] : []);

  let coBuyer: MatchDecision | null = null;
  if (coPerson) {
    const coKeys = partyKeys(coPerson, storedCo, null);
    coBuyer = canSearch && client && customer.action !== 'needs_review'
      ? await planCustomer(client, ledger, coKeys, 'coBuyer')
      : storedCo
        ? blank('stored_id', 'linked_existing', storedCo)
        : null;
  }

  const dealKeys: DealKeys = {
    vin: vinKey(deal?.vehicle?.vin),
    stock: stockKey(deal?.vehicle?.stockNumber),
    buyerId: customer.id,
    phone: buyer.phone,
    email: buyer.email,
    storedId: storedDeal.id,
    unresolvedStoredId: storedDeal.unresolved,
  };
  let dealMatch: MatchDecision;
  if (vehicleReview) dealMatch = vehicleReview;
  else if (customer.action === 'needs_review' || coBuyer?.action === 'needs_review') dealMatch = blank('blocked_by_customer');
  else if (canSearch && client) dealMatch = await planDeal(client, ledger, dealKeys);
  else if (storedDeal.id) dealMatch = blank('stored_id', 'linked_existing', storedDeal.id);
  else dealMatch = blank(storedDeal.unresolved ? 'unresolved_deal_id' : 'search_unavailable');

  const creatingDeal = dealMatch.action === 'created';
  const mapped = mapDealToDc(mapInput(args, sensitive, customer.id, coBuyer?.id || null, vehicleId, creatingDeal));
  if (creatingDeal && mapped.unmapped.includes('DealStatusID:Prospect')) {
    dealMatch = blank('prospect_status_unmapped');
  }
  if (holdWrites) {
    if (customer.reason === 'ready_to_create') customer = { ...customer, reason: 'would_create' };
    if (coBuyer?.reason === 'ready_to_create') coBuyer = { ...coBuyer, reason: 'would_create' };
    if (dealMatch.reason === 'ready_to_create') dealMatch = { ...dealMatch, reason: 'would_create' };
  }

  const matchDecision = overall([customer, ...(coBuyer ? [coBuyer] : []), dealMatch]);
  const outcome: PushOutcome = {
    status: matchDecision === 'needs_review' ? 'needs_review' : 'dry_run',
    matchDecision,
    customer,
    coBuyer,
    dealMatch,
    conflicts: [],
    payloads: redactSensitive({
      customer: mapped.customer,
      coBuyer: mapped.coBuyer,
      creditApplication: mapped.creditApplication,
      appraisals: mapped.appraisals,
      deal: mapped.deal,
      note: mapped.note,
      match: {
        customer: customer.action,
        coBuyer: coBuyer?.action || null,
        deal: dealMatch.action,
        overall: matchDecision,
      },
    }) as Record<string, unknown>,
    unmapped: mapped.unmapped,
    dcCustomerId: customer.id,
    dcCoBuyerId: coBuyer?.id || null,
    dcDealId: dealMatch.id,
    dcVehicleId: vehicleId,
    dcCreditApplicationId: ledger.snapshot().creditApplicationId,
    heldByAllowlist: !ctx.dryRun && canSearch && !allowlisted(ctx, deal?.dealNumber),
    blockedByLock: false,
    retryable: [customer, coBuyer, dealMatch].some((part) => part && RETRYABLE.has(part.reason)),
    writes,
    steps: ledger.snapshot().steps,
    dryRun: holdWrites,
  };

  if (holdWrites || matchDecision === 'needs_review' || !client) {
    if (outcome.heldByAllowlist && matchDecision !== 'needs_review') outcome.status = 'pending';
    return outcome;
  }

  try {
    if (customer.action === 'linked_existing' && customer.id) {
      await updateParty(client, mapped.customer, customer.id, writes, outcome);
    } else if (customer.reason === 'ready_to_create') {
      const created = await createParty(client, ledger, dealMongoId, 'customer', buyer, mapped.customer, writes);
      outcome.customer = created;
      outcome.dcCustomerId = created.id;
    }
    if (outcome.customer.action !== 'needs_review' && coBuyer?.action === 'linked_existing' && coBuyer.id && mapped.coBuyer) {
      await updateParty(client, mapped.coBuyer, coBuyer.id, writes, outcome);
    } else if (outcome.customer.action !== 'needs_review' && coBuyer?.reason === 'ready_to_create' && mapped.coBuyer) {
      const coKeys = partyKeys(coPerson, null, null);
      const created = await createParty(client, ledger, dealMongoId, 'coBuyer', coKeys, mapped.coBuyer, writes);
      outcome.coBuyer = created;
      outcome.dcCoBuyerId = created.id;
    }
    if (outcome.customer.action === 'needs_review' || outcome.coBuyer?.action === 'needs_review') {
      outcome.matchDecision = 'needs_review';
      outcome.status = 'needs_review';
      outcome.retryable = RETRYABLE.has(outcome.customer.reason) || RETRYABLE.has(outcome.coBuyer?.reason || '');
      outcome.steps = ledger.snapshot().steps;
      return outcome;
    }

    const buyerId = outcome.dcCustomerId;
    if (buyerId) {
      await saveCredit(client, ledger, dealMongoId, mapped.creditApplication, buyerId, outcome.dcCoBuyerId || 0, writes, outcome);
      await saveAppraisals(client, ledger, dealMongoId, mapped.appraisals, buyerId, writes);
    }
    if (buyerId && dealMatch.reason === 'ready_to_create') {
      dealMatch = await planDeal(client, ledger, { ...dealKeys, buyerId });
      outcome.dealMatch = dealMatch;
      if (dealMatch.action === 'needs_review') {
        outcome.matchDecision = 'needs_review';
        outcome.status = 'needs_review';
        outcome.retryable = RETRYABLE.has(dealMatch.reason);
        outcome.steps = ledger.snapshot().steps;
        return outcome;
      }
    }
    if (dealMatch.action === 'linked_existing' && dealMatch.id) {
      await updateDeal(client, mapped.deal, dealMatch.id, buyerId, writes, outcome);
    } else if (dealMatch.reason === 'ready_to_create' && buyerId) {
      const created = await createDeal(client, ledger, deal, dealKeys, mapped.deal, buyerId, writes);
      outcome.dealMatch = created;
      outcome.dcDealId = created.id;
      if (created.action === 'needs_review') {
        outcome.matchDecision = 'needs_review';
        outcome.status = 'needs_review';
        outcome.retryable = RETRYABLE.has(created.reason);
        outcome.steps = ledger.snapshot().steps;
        return outcome;
      }
    }
    if (outcome.dcCustomerId || outcome.dcDealId) {
      await saveNoteOnce(client, ledger, dealMongoId, mapped.note, mapped.noteText, outcome.dcCustomerId, outcome.dcDealId, writes);
    }
    outcome.steps = ledger.snapshot().steps;
    outcome.dcCreditApplicationId = ledger.snapshot().creditApplicationId;
    outcome.matchDecision = overall([outcome.customer, ...(outcome.coBuyer ? [outcome.coBuyer] : []), outcome.dealMatch]);
    outcome.status = outcome.conflicts.length ? 'conflict' : 'pushed';
    outcome.dryRun = false;
    outcome.payloads = redactSensitive({
      ...(outcome.payloads || {}),
      match: {
        customer: outcome.customer.action,
        coBuyer: outcome.coBuyer?.action || null,
        deal: outcome.dealMatch.action,
        overall: outcome.matchDecision,
      },
    }) as Record<string, unknown>;
    return outcome;
  } catch (err) {
    outcome.status = 'failed';
    outcome.lastError = errorText(err);
    outcome.retryable = true;
    outcome.dryRun = false;
    outcome.steps = ledger.snapshot().steps;
    return outcome;
  }
}

function mapInput(args: PushArgs, sensitive: MapInput['sensitive'], customerId: number | null, coBuyerId: number | null, vehicleId: number | null, creatingDeal: boolean): MapInput {
  return {
    deal: args.deal,
    dealershipId: args.ctx.dealershipId,
    userId: args.ctx.userId,
    frontendUrl: args.ctx.frontendUrl,
    lookups: args.ctx.lookups,
    overrides: args.ctx.overrides,
    sensitive,
    vehicleId,
    customerId,
    coBuyerId,
    creatingDeal,
  };
}

function readSensitive(deal: any, ctx: PushContext, decrypt?: ((payload: string) => string | null) | null): MapInput['sensitive'] {
  if (!ctx.sensitive) return null;
  const license = licenseFrom(deal);
  const dob = deal?.customer?.dob ? new Date(deal.customer.dob).toISOString() : null;
  const coDob = deal?.coBuyer?.dob ? new Date(deal.coBuyer.dob).toISOString() : null;
  const ssn = deal?.creditApp?.ssnEncrypted && decrypt ? decrypt(deal.creditApp.ssnEncrypted) : null;
  return { ssn, dob, coDob, driverLicense: license.number || null, dlState: license.state || null };
}

function storedCustomerId(deal: any, ledgerId: number | null): { id: number | null; unresolved: string | null } {
  const fromPush = posInt(deal?.dcPush?.dcCustomerId) || posInt(ledgerId);
  if (fromPush) return { id: fromPush, unresolved: null };
  const credit = String(deal?.externalRefs?.dealersCloud?.id || '').trim();
  const creditId = posInt(credit);
  if (creditId) return { id: creditId, unresolved: null };
  if (credit) return { id: null, unresolved: credit };
  return { id: null, unresolved: null };
}

function storedDealId(deal: any, ledgerId: number | null): { id: number | null; unresolved: string | null } {
  const fromPush = posInt(deal?.dcPush?.dcDealId) || posInt(ledgerId);
  if (fromPush) return { id: fromPush, unresolved: null };
  const raw = String(deal?.externalRefs?.dealersCloud?.dealId || deal?.dcHandoff?.dcDealId || '').trim();
  const parsed = posInt(raw);
  if (parsed) return { id: parsed, unresolved: null };
  if (raw) return { id: null, unresolved: raw };
  return { id: null, unresolved: null };
}

function partyKeys(person: any, storedId: number | null, unresolved: string | null): CustomerKeys {
  return {
    phone: phoneKey(person?.phone),
    email: String(person?.email || '').trim().toLowerCase(),
    name: [person?.firstName, person?.lastName].filter(Boolean).join(' ').trim().toLowerCase().replace(/\s+/g, ' '),
    storedId,
    unresolvedStoredId: unresolved,
  };
}

async function searchCustomers(client: DealersCloudClient, keys: CustomerKeys): Promise<CustomerHit[]> {
  const hits: CustomerHit[] = [];
  const run = async (filter: Record<string, unknown>, source: string) => {
    hits.push(...parseCustomerHits(extractRecords(await client.searchLeads(filter)), source));
  };
  if (keys.phone) await run({ Phone: keys.phone, EmailOrPhoneSearch: true }, 'phone');
  if (keys.email) await run({ EmailAddress: keys.email, EmailOrPhoneSearch: true }, 'email');
  if (keys.name) await run({ Customer: keys.name }, 'name');
  return hits;
}

async function planCustomer(client: DealersCloudClient, ledger: StepLedger, keys: CustomerKeys, step: 'customer' | 'coBuyer'): Promise<MatchDecision> {
  if (keys.storedId || keys.unresolvedStoredId) return decideCustomerMatch(keys, []);
  const found = decideCustomerMatch(keys, await searchCustomers(client, keys));
  if (found.action !== 'created') return found;
  const material = `${keys.phone}|${keys.email}|${keys.name}`;
  if (ledger.wasSent(step, material) || ledger.snapshot().steps[step]?.phase) {
    const again = decideCustomerMatch(keys, await searchCustomers(client, keys));
    if (again.action === 'linked_existing' && again.id) return { ...again, reason: 'research_after_create' };
    return blank('create_unconfirmed', 'needs_review', null, again.candidates);
  }
  return { ...found, reason: 'ready_to_create' };
}

async function createParty(
  client: DealersCloudClient,
  ledger: StepLedger,
  dealMongoId: string,
  step: 'customer' | 'coBuyer',
  keys: CustomerKeys,
  payload: Record<string, unknown>,
  writes: string[],
): Promise<MatchDecision> {
  const material = `${keys.phone}|${keys.email}|${keys.name}`;
  const claimed = await ledger.markCreateSent(step, idempotencyKey(dealMongoId, step, material));
  if (!claimed) {
    const again = decideCustomerMatch(keys, await searchCustomers(client, keys));
    if (again.action === 'linked_existing' && again.id) {
      await ledger.markConfirmed(step, again.id, 'linked_existing');
      return { ...again, reason: 'research_after_create' };
    }
    return blank('create_already_sent', 'needs_review', null, again.candidates);
  }
  let raw: unknown;
  try {
    writes.push('saveCustomer');
    raw = await client.saveCustomer(withBusinessId(payload, 0));
  } catch (err) {
    return afterFailedCreate(client, ledger, step, keys, isTimeoutError(err) ? 'create_timeout' : 'create_unconfirmed');
  }
  const id = extractId(raw, ['BusinessID', 'CustomerID']);
  if (!id) return afterFailedCreate(client, ledger, step, keys, 'create_no_id');
  await ledger.markConfirmed(step, id, 'created');
  return { action: 'created', id, reason: 'created', candidates: [], executed: true };
}

async function afterFailedCreate(
  client: DealersCloudClient,
  ledger: StepLedger,
  step: 'customer' | 'coBuyer',
  keys: CustomerKeys,
  reason: string,
): Promise<MatchDecision> {
  const again = decideCustomerMatch(keys, await searchCustomers(client, keys));
  if (again.action === 'linked_existing' && again.id) {
    await ledger.markConfirmed(step, again.id, 'created');
    return { ...again, action: 'created', reason: 'research_after_create', executed: true };
  }
  return blank(reason, 'needs_review', null, again.candidates);
}

async function searchDeals(client: DealersCloudClient, keys: DealKeys): Promise<DealHit[]> {
  const hits: DealHit[] = [];
  const run = async (filter: Record<string, unknown>, source: string) => {
    hits.push(...parseDealHits(extractRecords(await client.getDeals(filter)), source));
  };
  if (keys.vin) await run({ VIN: keys.vin }, 'vin');
  if (keys.stock) await run({ StockNumber: keys.stock }, 'stock');
  if (keys.buyerId) await run({ BuyerID: keys.buyerId }, 'buyer');
  return hits;
}

async function planDeal(client: DealersCloudClient, ledger: StepLedger, keys: DealKeys): Promise<MatchDecision> {
  if (keys.storedId || keys.unresolvedStoredId) return decideDealMatch(keys, []);
  const found = decideDealMatch(keys, await searchDeals(client, keys));
  if (found.action !== 'created') return found;
  const material = `${keys.buyerId || ''}|${keys.vin}|${keys.stock}`;
  if (ledger.wasSent('deal', material) || ledger.snapshot().steps.deal?.phase) {
    const again = decideDealMatch(keys, await searchDeals(client, keys));
    if (again.action === 'linked_existing' && again.id) return { ...again, reason: 'research_after_create' };
    return blank('create_unconfirmed', 'needs_review', null, again.candidates);
  }
  return { ...found, reason: 'ready_to_create' };
}

async function createDeal(
  client: DealersCloudClient,
  ledger: StepLedger,
  deal: any,
  keys: DealKeys,
  payload: Record<string, unknown>,
  buyerId: number,
  writes: string[],
): Promise<MatchDecision> {
  const material = `${buyerId}|${keys.vin}|${keys.stock}`;
  const claimed = await ledger.markCreateSent('deal', idempotencyKey(String(deal._id || deal.id), 'deal', material));
  if (!claimed) {
    const again = decideDealMatch({ ...keys, buyerId }, await searchDeals(client, { ...keys, buyerId }));
    if (again.action === 'linked_existing' && again.id) {
      await ledger.markConfirmed('deal', again.id, 'linked_existing');
      return { ...again, reason: 'research_after_create' };
    }
    return blank('create_already_sent', 'needs_review', null, again.candidates);
  }
  let raw: unknown;
  try {
    writes.push('saveDeal');
    raw = await client.saveDeal(stampDealId(payload, 0, buyerId));
  } catch (err) {
    return afterFailedDeal(client, ledger, { ...keys, buyerId }, isTimeoutError(err) ? 'create_timeout' : 'create_unconfirmed');
  }
  const id = extractId(raw, ['DealID']);
  if (!id) return afterFailedDeal(client, ledger, { ...keys, buyerId }, 'create_no_id');
  await ledger.markConfirmed('deal', id, 'created');
  return { action: 'created', id, reason: 'created', candidates: [], executed: true };
}

async function afterFailedDeal(client: DealersCloudClient, ledger: StepLedger, keys: DealKeys, reason: string): Promise<MatchDecision> {
  const again = decideDealMatch(keys, await searchDeals(client, keys));
  if (again.action === 'linked_existing' && again.id) {
    await ledger.markConfirmed('deal', again.id, 'created');
    return { ...again, action: 'created', reason: 'research_after_create', executed: true };
  }
  return blank(reason, 'needs_review', null, again.candidates);
}

async function readVehicle(client: DealersCloudClient, vin: string, stock: string): Promise<{ id: number | null; review: MatchDecision | null }> {
  const ids = new Set<number>();
  const pull = async (query: { vin?: string; stockNumber?: string }) => {
    for (const row of extractRecords(await client.getVehicles(query))) {
      const id = posInt(row.VehicleID) || posInt(row.Id) || posInt(row.ID);
      if (!id) continue;
      const rowVin = vinKey(row.VIN || row.Vin);
      const rowStock = stockKey(row.StockNumber || row.Stock);
      if ((vin && rowVin === vin) || (stock && rowStock === stock) || (!rowVin && !rowStock)) ids.add(id);
    }
  };
  if (stock) await pull({ stockNumber: stock });
  if (vin) await pull({ vin });
  if (ids.size > 1) {
    return {
      id: null,
      review: blank('ambiguous_vehicle', 'needs_review', null, [...ids].map((id) => ({ id, vin, stock, source: 'vehicle' }))),
    };
  }
  return { id: ids.size === 1 ? [...ids][0] : null, review: null };
}

function withBusinessId(payload: Record<string, unknown>, id: number): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
  const party = copy.businessPartyDTO as Record<string, unknown> | undefined;
  const customer = copy.customer as Record<string, unknown> | undefined;
  if (party) {
    party.BusinessID = id;
    const person = party.person as Record<string, unknown> | undefined;
    if (person) person.BusinessID = id;
  }
  if (customer) customer.BusinessID = id;
  return copy;
}

function stampDealId(payload: Record<string, unknown>, dealId: number, buyerId: number | null): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
  const info = (copy.DealInfo && isRecord(copy.DealInfo) ? copy.DealInfo : {}) as Record<string, unknown>;
  info.DealID = dealId;
  if (buyerId) info.BuyerID = buyerId;
  copy.DealInfo = info;
  if (isRecord(copy.FinanceDetail)) copy.FinanceDetail.DealID = dealId;
  return copy;
}

function unwrapLead(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  if (raw.businessPartyDTO || raw.customer) return raw;
  for (const key of ['Data', 'data', 'Lead', 'Customer', 'CustomerDTO']) {
    if (isRecord(raw[key])) return raw[key];
  }
  return raw;
}

async function updateParty(client: DealersCloudClient, payload: Record<string, unknown>, id: number, writes: string[], outcome: PushOutcome): Promise<void> {
  let existing: unknown;
  try {
    existing = unwrapLead(await client.getLead(id));
  } catch (err) {
    outcome.conflicts.push({ path: 'customer', dcValue: 'unreadable', suprahValue: errorText(err) });
    return;
  }
  if (existing == null) return;
  const { merged, conflicts } = mergeDcWins(existing, withBusinessId(payload, id));
  outcome.conflicts.push(...conflicts);
  writes.push('saveCustomer');
  await client.saveCustomer(compact(merged));
}

async function updateDeal(
  client: DealersCloudClient,
  payload: Record<string, unknown>,
  id: number,
  buyerId: number | null,
  writes: string[],
  outcome: PushOutcome,
): Promise<void> {
  const existing = unwrapDeal(await client.getDeal(id));
  if (existing == null) {
    outcome.conflicts.push({ path: 'deal', dcValue: 'unreadable', suprahValue: 'skipped' });
    outcome.dcDealId = id;
    return;
  }
  const { merged, conflicts } = mergeDcWins(existing, stampDealId(payload, id, buyerId));
  outcome.conflicts.push(...conflicts);
  writes.push('saveDeal');
  await client.saveDeal(compact(stampDealId(merged as Record<string, unknown>, id, buyerId)));
  outcome.dcDealId = id;
}

function unwrapDeal(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  if (raw.DealInfo) return raw;
  for (const key of ['Data', 'data', 'Deal', 'DealDTO']) {
    if (isRecord(raw[key])) return raw[key];
  }
  return raw;
}

async function saveCredit(
  client: DealersCloudClient,
  ledger: StepLedger,
  dealMongoId: string,
  payload: Record<string, unknown>,
  customerId: number,
  coBuyerId: number,
  writes: string[],
  outcome: PushOutcome,
): Promise<void> {
  const existingRaw = await client.getCreditApplication(customerId, coBuyerId);
  const existingId = extractId(existingRaw, ['CreditApplicationID']);
  if (existingRaw && existingId) {
    const { merged, conflicts } = mergeDcWins(existingRaw, payload);
    outcome.conflicts.push(...conflicts);
    const body = JSON.parse(JSON.stringify(merged)) as Record<string, unknown>;
    const app = (isRecord(body._CreditApplication) ? body._CreditApplication : {}) as Record<string, unknown>;
    app.CreditApplicationID = existingId;
    app.ApplicantID = customerId;
    body._CreditApplication = app;
    writes.push('saveCreditApplication');
    await client.saveCreditApplication(compact(body));
    await ledger.markConfirmed('credit', existingId, 'linked_existing');
    return;
  }
  if (ledger.wasSent('credit', String(customerId))) {
    const again = extractId(await client.getCreditApplication(customerId, coBuyerId), ['CreditApplicationID']);
    if (again) await ledger.markConfirmed('credit', again, 'linked_existing');
    return;
  }
  const claimed = await ledger.markCreateSent('credit', idempotencyKey(dealMongoId, 'credit', String(customerId)));
  if (!claimed) return;
  const body = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
  const app = (isRecord(body._CreditApplication) ? body._CreditApplication : {}) as Record<string, unknown>;
  app.ApplicantID = customerId;
  if (coBuyerId) app.CoApplicantID = coBuyerId;
  body._CreditApplication = app;
  writes.push('saveCreditApplication');
  try {
    const raw = await client.saveCreditApplication(compact(body));
    const id = extractId(raw, ['CreditApplicationID']) || extractId(await client.getCreditApplication(customerId, coBuyerId), ['CreditApplicationID']);
    if (id) await ledger.markConfirmed('credit', id, 'created');
  } catch (err) {
    if (!isTimeoutError(err)) throw err;
    const again = extractId(await client.getCreditApplication(customerId, coBuyerId), ['CreditApplicationID']);
    if (again) await ledger.markConfirmed('credit', again, 'created');
  }
}

async function saveAppraisals(
  client: DealersCloudClient,
  ledger: StepLedger,
  dealMongoId: string,
  appraisals: Record<string, unknown>[],
  customerId: number,
  writes: string[],
): Promise<void> {
  if (!appraisals.length) return;
  const existing = extractRecords(await client.getAppraisalRequests(customerId));
  const vins = new Set(existing.map((row) => vinKey(row.VIN)).filter(Boolean));
  for (const appraisal of appraisals) {
    const vin = vinKey(appraisal.VIN);
    if (vin && vins.has(vin)) continue;
    const material = vin || String(appraisal.Year || 'trade');
    if (ledger.wasSent('appraisal', material)) continue;
    const claimed = await ledger.markCreateSent('appraisal', material);
    if (!claimed) continue;
    writes.push('saveAppraisalRequest');
    try {
      await client.saveAppraisalRequest({ ...appraisal, ApplicantID: customerId });
    } catch (err) {
      if (!isTimeoutError(err)) throw err;
    }
  }
}

async function saveNoteOnce(
  client: DealersCloudClient,
  ledger: StepLedger,
  dealMongoId: string,
  note: Record<string, unknown>,
  noteText: string,
  customerId: number | null,
  dcDealId: number | null,
  writes: string[],
): Promise<void> {
  if (ledger.wasSent('note', noteText)) return;
  const claimed = await ledger.markCreateSent('note', idempotencyKey(dealMongoId, 'note', noteText));
  if (!claimed) return;
  writes.push('saveNote');
  try {
    await client.saveNote({ ...note, ObjectID: customerId || dcDealId || undefined, Description: noteText });
    await ledger.markConfirmed('note', null, 'created');
  } catch (err) {
    if (!isTimeoutError(err)) throw err;
  }
}

function emptyOutcome(): PushOutcome {
  return {
    status: 'skipped',
    matchDecision: 'needs_review',
    customer: blank('skipped'),
    coBuyer: null,
    dealMatch: blank('skipped'),
    conflicts: [],
    payloads: {},
    unmapped: [],
    dcCustomerId: null,
    dcCoBuyerId: null,
    dcDealId: null,
    dcVehicleId: null,
    dcCreditApplicationId: null,
    heldByAllowlist: false,
    blockedByLock: false,
    retryable: false,
    writes: [],
    steps: {},
    dryRun: false,
  };
}
