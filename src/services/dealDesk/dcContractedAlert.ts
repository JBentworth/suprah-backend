/**
 * Flag Draft and open Deal Desk deals whose VIN, or whose customer
 * (name plus phone or email), matches a DealersCloud deal stored as Contracted.
 *
 * This is an alert only. It never changes stage, never writes to DealersCloud,
 * and never texts a customer.
 *
 * Suprah currently has no DealersCloud deal-status read:
 *   - inventory FTP / feed sync is vehicle stock (VIN, sold/archived), not deal status
 *   - credit-app ADF email is a prospect / application, not a contracted deal
 *   - Send to DealersCloud is a clerk entry sheet; the server never calls DC
 *   - `dcDealNumber` is typed in when staff mark a deal Signed
 * Until a read-only contracted-deal feed exists, `upsertDcContractedSnapshots`
 * is the local write a later import can call. Matching already runs on list
 * and detail, so feeding rows is enough to light the flag.
 */
import mongoose, { Types } from 'mongoose';
import DealDeskDcContracted from '../../models/DealDeskDcContracted.model';
import { OPEN_STAGES } from './constants';
import { normalizeVin } from './inventoryMatcher';

export const DC_CONTRACTED_ALERT_STAGES = ['draft', ...OPEN_STAGES] as const;

export interface DcContractedSnapshot {
  dcDealNumber?: number | null;
  status?: string | null;
  lender?: string | null;
  vin?: string | null;
  customerFirstName?: string | null;
  customerLastName?: string | null;
  customerPhone?: string | null;
  customerEmail?: string | null;
  contractedAt?: Date | string | null;
}

export interface DcContractedAlert {
  contracted: true;
  dcDealNumber: number | null;
  lender: string | null;
  matchedBy: 'vin' | 'customer';
  status: 'Contracted';
  contractedAt: string | null;
  vin: string | null;
  customerName: string | null;
  message: string;
}

const ALERT_STAGE = new Set<string>(DC_CONTRACTED_ALERT_STAGES);

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value != null && (typeof value === 'number' || typeof value === 'boolean') ? String(value).trim() : '';
}

function nameKey(first: unknown, last: unknown): string {
  return `${text(first)} ${text(last)}`.trim().toLowerCase().replace(/\s+/g, ' ');
}

function phoneKey(value: unknown): string {
  const digits = text(value).replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

function emailKey(value: unknown): string {
  return text(value).toLowerCase();
}

function iso(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function contractedNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function isContractedStatus(value: unknown): boolean {
  return text(value).toLowerCase() === 'contracted';
}

export function dealQualifiesForDcContractedAlert(deal: { stage?: unknown; dead?: { at?: unknown } | null } | null | undefined): boolean {
  if (!deal || deal.dead?.at) return false;
  return ALERT_STAGE.has(String(deal.stage || ''));
}

function customerNameOf(row: { customerFirstName?: unknown; customerLastName?: unknown; firstName?: unknown; lastName?: unknown }): string {
  return [text(row.customerFirstName ?? row.firstName), text(row.customerLastName ?? row.lastName)].filter(Boolean).join(' ');
}

function alertMessage(alert: Omit<DcContractedAlert, 'message'>): string {
  const dealBit = alert.dcDealNumber != null ? `DealersCloud #${alert.dcDealNumber}` : 'DealersCloud';
  const lenderBit = alert.lender ? ` with ${alert.lender}` : '';
  return `${dealBit} is Contracted${lenderBit}. This Suprah deal is still open.`;
}

function toAlert(row: DcContractedSnapshot, matchedBy: 'vin' | 'customer'): DcContractedAlert {
  const base = {
    contracted: true as const,
    dcDealNumber: contractedNumber(row.dcDealNumber),
    lender: text(row.lender) || null,
    matchedBy,
    status: 'Contracted' as const,
    contractedAt: iso(row.contractedAt),
    vin: normalizeVin(row.vin) || null,
    customerName: customerNameOf(row) || null,
  };
  return { ...base, message: alertMessage(base) };
}

function newer(a: DcContractedSnapshot, b: DcContractedSnapshot): DcContractedSnapshot {
  const aAt = a.contractedAt ? new Date(a.contractedAt).getTime() : 0;
  const bAt = b.contractedAt ? new Date(b.contractedAt).getTime() : 0;
  if (bAt !== aAt) return bAt > aAt ? b : a;
  return (contractedNumber(b.dcDealNumber) || 0) >= (contractedNumber(a.dcDealNumber) || 0) ? b : a;
}

/**
 * VIN match wins. Otherwise the customer must match on name plus phone or email.
 * Name alone is not enough.
 */
export function matchDcContractedAlert(deal: any, rows: DcContractedSnapshot[]): DcContractedAlert | null {
  if (!dealQualifiesForDcContractedAlert(deal)) return null;
  const contracted = (rows || []).filter((row) => isContractedStatus(row?.status ?? 'Contracted'));
  if (!contracted.length) return null;

  const vin = normalizeVin(deal?.vehicle?.vin);
  if (vin) {
    const vinHits = contracted.filter((row) => normalizeVin(row.vin) === vin);
    if (vinHits.length) return toAlert(vinHits.reduce(newer), 'vin');
  }

  const dealName = nameKey(deal?.customer?.firstName, deal?.customer?.lastName);
  if (!dealName) return null;
  const dealPhone = phoneKey(deal?.customer?.phone);
  const dealEmail = emailKey(deal?.customer?.email);
  if (!dealPhone && !dealEmail) return null;

  const customerHits = contracted.filter((row) => {
    if (nameKey(row.customerFirstName, row.customerLastName) !== dealName) return false;
    const phone = phoneKey(row.customerPhone);
    const email = emailKey(row.customerEmail);
    return (!!dealPhone && !!phone && dealPhone === phone) || (!!dealEmail && !!email && dealEmail === email);
  });
  if (!customerHits.length) return null;
  return toAlert(customerHits.reduce(newer), 'customer');
}

export function dcContractedAlertDto(deal: any): DcContractedAlert | null {
  if (deal?.dcContractedAlert && deal.dcContractedAlert.contracted === true) return deal.dcContractedAlert;
  return null;
}

function orgObjectId(organizationId: unknown): Types.ObjectId | null {
  const raw = String(organizationId || '');
  return Types.ObjectId.isValid(raw) ? new Types.ObjectId(raw) : null;
}

export async function loadDcContractedSnapshots(organizationId: unknown): Promise<DcContractedSnapshot[]> {
  const orgId = orgObjectId(organizationId);
  if (!orgId) return [];
  // Queue sockets must not wait on a disconnected buffer.
  if (mongoose.connection.readyState !== 1) return [];
  try {
    return await DealDeskDcContracted.find({ organizationId: orgId, status: 'Contracted' })
      .select('dcDealNumber status lender vin customerFirstName customerLastName customerPhone customerEmail contractedAt')
      .lean();
  } catch (err) {
    console.error('[deal-desk] DealersCloud contracted snapshot lookup failed', err);
    return [];
  }
}

export async function attachDcContractedAlerts(organizationId: unknown, deals: any[]): Promise<void> {
  if (!deals?.length) return;
  const rows = await loadDcContractedSnapshots(organizationId ?? deals[0]?.organizationId);
  for (const deal of deals) {
    if (!deal) continue;
    deal.dcContractedAlert = matchDcContractedAlert(deal, rows);
  }
}

export async function attachDcContractedAlert(deal: any): Promise<any> {
  if (!deal) return deal;
  await attachDcContractedAlerts(deal.organizationId, [deal]);
  return deal;
}

export interface DcContractedUpsertRow {
  dcDealNumber: number;
  status?: string;
  lender?: string | null;
  vin?: string | null;
  customerFirstName?: string | null;
  customerLastName?: string | null;
  customerPhone?: string | null;
  customerEmail?: string | null;
  contractedAt?: Date | string | null;
  source?: string | null;
}

/**
 * Store contracted-deal snapshots locally. Does not call DealersCloud and
 * does not change any Suprah deal stage.
 */
export async function upsertDcContractedSnapshots(organizationId: unknown, rows: DcContractedUpsertRow[]): Promise<number> {
  const orgId = orgObjectId(organizationId);
  if (!orgId) return 0;
  let written = 0;
  for (const row of rows || []) {
    const dcDealNumber = contractedNumber(row?.dcDealNumber);
    if (dcDealNumber == null) continue;
    if (row.status != null && !isContractedStatus(row.status)) continue;
    await DealDeskDcContracted.findOneAndUpdate(
      { organizationId: orgId, dcDealNumber },
      {
        $set: {
          status: 'Contracted',
          lender: text(row.lender) || null,
          vin: normalizeVin(row.vin) || null,
          customerFirstName: text(row.customerFirstName) || null,
          customerLastName: text(row.customerLastName) || null,
          customerPhone: phoneKey(row.customerPhone) || null,
          customerEmail: emailKey(row.customerEmail) || null,
          contractedAt: row.contractedAt ? new Date(row.contractedAt) : null,
          source: text(row.source) || 'import',
        },
      },
      { upsert: true, new: true },
    );
    written += 1;
  }
  return written;
}
