import mongoose, { Types } from 'mongoose';
import Lead from '../../models/lead.model';
import DealDeskDeal from '../../models/DealDeskDeal.model';
import Organization from '../../models/Organization.model';
import TestDriveAgreement, { ITestDriveAgreement } from '../../models/TestDriveAgreement.model';
import { ApiError } from '../../utils/ApiError';
import { orgIdVariants } from '../../utils/crmStaff';
import { touchLeadActivity } from '../../utils/leadActivity';
import { dealershipPublicContact } from '../dealDesk/customerStatus';
import { decryptPii, encryptPii, ensurePiiKeysReady } from '../dealDesk/pii';
import {
  resolveDealVehicle,
  resolveLeadCameInVehicle,
  resolveStaffVehicle,
  sameAgreementVehicle,
  type AgreementVehicleSnapshot,
} from './vehicle';
import { mintTestDriveToken, hashTestDriveToken, isTestDriveToken, testDriveTokenMatches, testDrivePublicUrl, TEST_DRIVE_LINK_TTL_MS, linkIsActive } from './tokens';
import { parseSignatureDataUrl } from './signature';
import { putAgreementFile, deleteAgreementFile } from './storage';
import { ensureSignedPdf } from './signedPdf';
import { staffAgreementDto, publicAgreementDto, customerNameOf } from './serialize';
import { linkAgreementIfDealExists, findOpenDealForAgreement } from './dealDeskLink';

export interface StaffActor {
  id: string;
  name: string;
  orgId: string;
}

const LICENSE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);

function orgFilter(orgId: string) {
  return { organizationId: { $in: orgIdVariants(orgId) } };
}

function person(actor: StaffActor) {
  return { id: new Types.ObjectId(actor.id), name: actor.name };
}

function customerFromLead(lead: any) {
  return {
    firstName: String(lead?.firstName || '').trim() || undefined,
    lastName: String(lead?.lastName || '').trim() || undefined,
    email: lead?.identityEmailExcluded ? undefined : String(lead?.email || '').trim().toLowerCase() || undefined,
    phone: String(lead?.phone || '').trim() || undefined,
  };
}

function customerFromDeal(deal: any) {
  return {
    firstName: String(deal?.customer?.firstName || '').trim() || undefined,
    lastName: String(deal?.customer?.lastName || '').trim() || undefined,
    email: String(deal?.customer?.email || '').trim().toLowerCase() || undefined,
    phone: String(deal?.customer?.phone || '').trim() || undefined,
  };
}

function vehicleDoc(snapshot: AgreementVehicleSnapshot, source: 'lead' | 'deal' | 'staff', actor?: StaffActor) {
  return {
    vehicleId: snapshot.vehicleId && mongoose.isValidObjectId(snapshot.vehicleId) ? new Types.ObjectId(snapshot.vehicleId) : undefined,
    year: snapshot.year,
    make: snapshot.make,
    model: snapshot.model,
    trim: snapshot.trim,
    vin: snapshot.vin,
    stockNumber: snapshot.stockNumber,
    color: snapshot.color,
    mileage: snapshot.mileage,
    photoUrl: snapshot.photoUrl,
    source,
    addedAt: new Date(),
    addedBy: actor ? person(actor) : undefined,
  };
}

const STAFF_SECRET_SELECT = '+license.key +pdfKey +signatureDataUrl +link.tokenHash +link.tokenEncrypted';

async function loadAgreement(orgId: string, id: string, withSecrets = false) {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(404, 'Test drive agreement not found');
  const query = TestDriveAgreement.findOne({ _id: id, ...orgFilter(orgId) });
  query.select(withSecrets ? STAFF_SECRET_SELECT : '+link.tokenEncrypted');
  const agreement = await query;
  if (!agreement) throw new ApiError(404, 'Test drive agreement not found');
  return agreement;
}

async function dealershipNameOf(orgId: unknown) {
  const contact = await dealershipPublicContact(orgId);
  return contact.name;
}

async function signingLinkOf(agreement: any): Promise<{ token: string | null; url: string }> {
  try {
    await ensurePiiKeysReady();
  } catch {
    // Staff still get the agreement if the signing token cannot be decrypted.
  }
  const token = decryptPii(agreement?.link?.tokenEncrypted);
  return { token: token || null, url: token ? testDrivePublicUrl(token) : '' };
}

async function presentStaff(agreement: any) {
  const fresh = agreement?.link?.tokenEncrypted
    ? agreement
    : await TestDriveAgreement.findById(agreement._id).select('+link.tokenEncrypted');
  const row = fresh || agreement;
  const link = await signingLinkOf(row);
  return staffAgreementDto(row, {
    signingUrl: link.url,
    signingToken: link.token,
    dealershipName: await dealershipNameOf(row.organizationId),
  });
}

async function issueLink(agreement: ITestDriveAgreement) {
  await ensurePiiKeysReady();
  const issued = mintTestDriveToken();
  const tokenEncrypted = encryptPii(issued.token);
  if (!tokenEncrypted) throw new ApiError(503, 'Couldn’t save the signing link. Please try again in a moment.');
  agreement.link = {
    tokenHash: issued.tokenHash,
    tokenEncrypted,
    expiresAt: new Date(Date.now() + TEST_DRIVE_LINK_TTL_MS),
    revokedAt: null,
    createdAt: agreement.link?.createdAt || new Date(),
    lastTextedAt: agreement.link?.lastTextedAt,
  };
  await agreement.save();
  return { token: issued.token, url: testDrivePublicUrl(issued.token) };
}

async function existingOpenAgreement(orgId: string, filter: Record<string, unknown>) {
  return TestDriveAgreement.findOne({
    ...orgFilter(orgId),
    ...filter,
    status: { $in: ['awaiting_signature', 'signed'] },
  })
    .select('+link.tokenEncrypted')
    .sort({ createdAt: -1 });
}

function requireCustomerName(customer: { firstName?: string; lastName?: string }) {
  if (!String(customer.firstName || '').trim() && !String(customer.lastName || '').trim()) {
    throw new ApiError(400, 'Add the customer’s name before starting a test drive.');
  }
}

export async function startFromLead(actor: StaffActor, leadId: string, body: { vehicleId?: unknown } = {}) {
  if (!mongoose.isValidObjectId(leadId)) throw new ApiError(404, 'Lead not found');
  const lead: any = await Lead.findOne({ _id: leadId, ...orgFilter(actor.orgId) })
    .select('firstName lastName email identityEmailExcluded phone vehicle vehicleId')
    .lean();
  if (!lead) throw new ApiError(404, 'Lead not found');
  const customer = customerFromLead(lead);
  requireCustomerName(customer);

  const existing = await existingOpenAgreement(actor.orgId, { leadId: lead._id });
  if (existing) {
    const linked = await linkAgreementIfDealExists(existing, actor);
    const agreement = await presentStaff(linked);
    return { agreement, reused: true, url: agreement.signingUrl };
  }

  let vehicle = await resolveLeadCameInVehicle(actor.orgId, lead);
  if (!vehicle && body.vehicleId) vehicle = await resolveStaffVehicle(actor.orgId, { vehicleId: body.vehicleId });
  if (!vehicle) throw new ApiError(400, 'This lead has no vehicle. Add the car on the lead, then start the test drive.');

  const agreement = await TestDriveAgreement.create({
    organizationId: new Types.ObjectId(actor.orgId),
    leadId: lead._id,
    status: 'awaiting_signature',
    customer,
    vehicles: [vehicleDoc(vehicle, 'lead', actor)],
    createdBy: person(actor),
  });
  const link = await issueLink(agreement);
  const linked = await linkAgreementIfDealExists(agreement, actor);
  await touchLeadActivity(lead._id, actor.orgId);
  const presented = await presentStaff(linked);
  return { agreement: presented, reused: false, url: presented.signingUrl || link.url, token: link.token };
}

export async function startFromDeal(actor: StaffActor, dealId: string, body: { vehicleId?: unknown } = {}) {
  if (!mongoose.isValidObjectId(dealId)) throw new ApiError(404, 'Deal not found');
  const deal: any = await DealDeskDeal.findOne({ _id: dealId, organizationId: new Types.ObjectId(actor.orgId) });
  if (!deal) throw new ApiError(404, 'Deal not found');
  requireCustomerName(customerFromDeal(deal));

  const existing = await existingOpenAgreement(actor.orgId, {
    $or: [{ dealId: deal._id }, ...(deal.customer?.leadId ? [{ leadId: deal.customer.leadId }] : [])],
  });
  if (existing) {
    existing.dealId = deal._id;
    const linked = await linkAgreementIfDealExists(existing, actor);
    const agreement = await presentStaff(linked);
    return { agreement, reused: true, url: agreement.signingUrl };
  }

  let vehicle = await resolveDealVehicle(actor.orgId, deal.vehicle);
  if (!vehicle && deal.customer?.leadId) {
    const lead: any = await Lead.findOne({ _id: deal.customer.leadId, ...orgFilter(actor.orgId) }).select('vehicle vehicleId').lean();
    if (lead) vehicle = await resolveLeadCameInVehicle(actor.orgId, lead);
  }
  if (!vehicle && body.vehicleId) vehicle = await resolveStaffVehicle(actor.orgId, { vehicleId: body.vehicleId });
  if (!vehicle) throw new ApiError(400, 'This deal has no vehicle. Add the car, then start the test drive.');

  const agreement = await TestDriveAgreement.create({
    organizationId: new Types.ObjectId(actor.orgId),
    leadId: deal.customer?.leadId || undefined,
    dealId: deal._id,
    status: 'awaiting_signature',
    customer: customerFromDeal(deal),
    vehicles: [vehicleDoc(vehicle, deal.customer?.leadId ? 'lead' : 'deal', actor)],
    createdBy: person(actor),
  });
  await issueLink(agreement);
  if (agreement.leadId) await touchLeadActivity(agreement.leadId, actor.orgId);
  const presented = await presentStaff(agreement);
  return { agreement: presented, reused: false, url: presented.signingUrl, token: presented.signingToken };
}

export async function listAgreements(actor: StaffActor, query: { leadId?: unknown; dealId?: unknown }) {
  const filter: any = { ...orgFilter(actor.orgId) };
  if (query.leadId) {
    if (!mongoose.isValidObjectId(String(query.leadId))) throw new ApiError(400, 'Lead not found');
    filter.leadId = query.leadId;
  }
  if (query.dealId) {
    if (!mongoose.isValidObjectId(String(query.dealId))) throw new ApiError(400, 'Deal not found');
    filter.dealId = query.dealId;
  }
  const rows = await TestDriveAgreement.find(filter).select('+link.tokenEncrypted').sort({ createdAt: -1 }).limit(50);
  return Promise.all(rows.map((row) => presentStaff(row)));
}

export async function getAgreement(actor: StaffActor, id: string) {
  const agreement = await loadAgreement(actor.orgId, id);
  return presentStaff(agreement);
}

export async function refreshLink(actor: StaffActor, id: string) {
  const agreement = await loadAgreement(actor.orgId, id, true);
  if (agreement.status === 'cancelled') throw new ApiError(409, 'This test drive agreement was cancelled.');
  if (agreement.status === 'signed') throw new ApiError(409, 'This agreement is already signed.');
  const link = await issueLink(agreement);
  const presented = await presentStaff(agreement);
  return { agreement: presented, url: presented.signingUrl || link.url, token: link.token };
}

export async function addVehicle(actor: StaffActor, id: string, body: { vehicleId?: unknown; vin?: unknown; stockNumber?: unknown; confirmLicenseOnFile?: unknown }) {
  const agreement = await loadAgreement(actor.orgId, id);
  if (agreement.status === 'cancelled') throw new ApiError(409, 'This test drive agreement was cancelled.');
  const snapshot = await resolveStaffVehicle(actor.orgId, body);
  if (!snapshot) throw new ApiError(400, 'Vehicle not found in inventory.');
  const already = (agreement.vehicles || []).some((vehicle: any) =>
    sameAgreementVehicle(
      { vehicleId: vehicle.vehicleId ? String(vehicle.vehicleId) : undefined, vin: vehicle.vin, stockNumber: vehicle.stockNumber },
      snapshot,
    ),
  );
  if (already) throw new ApiError(409, 'That car is already on this agreement.');
  agreement.vehicles.push(vehicleDoc(snapshot, 'staff', actor) as any);
  await agreement.save();
  if (agreement.leadId) await touchLeadActivity(agreement.leadId, actor.orgId);
  const presented = await presentStaff(await loadAgreement(actor.orgId, id));
  return {
    agreement: presented,
    licenseCheck: {
      required: false,
      confirmed: body.confirmLicenseOnFile === true || body.confirmLicenseOnFile === 'true',
      reason: 'The customer already signed this agreement. Extra cars are recorded with the time they were added. A new license photo or signature is optional.',
    },
  };
}

export async function cancelAgreement(actor: StaffActor, id: string) {
  const agreement = await loadAgreement(actor.orgId, id, true);
  if (agreement.status === 'signed') throw new ApiError(409, 'A signed agreement cannot be cancelled.');
  agreement.status = 'cancelled';
  agreement.cancelledAt = new Date();
  if (agreement.link) agreement.link.revokedAt = new Date();
  await agreement.save();
  return presentStaff(agreement);
}

export async function streamLicense(actor: StaffActor, id: string) {
  const agreement = await loadAgreement(actor.orgId, id, true);
  if (!agreement.license?.key) throw new ApiError(404, 'No driver license photo is on this agreement.');
  return agreement;
}

export async function streamPdf(actor: StaffActor, id: string) {
  const agreement = await loadAgreement(actor.orgId, id, true);
  if (agreement.status !== 'signed') throw new ApiError(404, 'The signed agreement PDF is not ready yet.');
  if (!agreement.pdfKey) {
    const ready = await ensureSignedPdf(agreement);
    if (!ready.pdfKey) throw new ApiError(404, 'The signed agreement PDF is not ready yet.');
    return ready;
  }
  return agreement;
}

export async function streamSignature(actor: StaffActor, id: string) {
  const agreement = await loadAgreement(actor.orgId, id, true);
  if (agreement.status !== 'signed' || !agreement.signatureDataUrl) throw new ApiError(404, 'No signature is on this agreement.');
  return agreement;
}

export async function textLink(actor: StaffActor, id: string) {
  const agreement = await loadAgreement(actor.orgId, id, true);
  if (agreement.status !== 'awaiting_signature') throw new ApiError(400, 'Only an unsigned agreement can be texted.');
  const phone = String(agreement.customer?.phone || '').trim();
  if (!phone) throw new ApiError(400, 'Add a customer phone number before texting the test drive link.');
  const link = await signingLinkOf(agreement);
  if (!link.url) throw new ApiError(400, 'This signing link is no longer available.');
  const comm = await import('../communication.service');
  if (await comm.isSmsOptedOut(actor.orgId, phone)) {
    throw new ApiError(400, 'This customer opted out of texts (replied STOP), so the test drive link was not sent.');
  }
  const first = String(agreement.customer?.firstName || '').trim() || 'there';
  const org: any = await Organization.findById(actor.orgId).select('name').lean();
  const dealer = String(org?.name || 'the dealership').trim();
  const body = `Hi ${first}, please attach your driver's license and sign your test drive agreement at ${dealer}: ${link.url} Reply STOP to opt out.`;
  const sent = await comm.sendStaffAttributedSms({
    orgId: actor.orgId,
    toPhone: phone,
    body,
    customerName: customerNameOf(agreement.customer),
    leadId: agreement.leadId,
    actor: { userId: actor.id, name: actor.name },
  });
  if (sent === false) throw new ApiError(400, 'The test drive link was not sent.');
  agreement.link = { ...(agreement.link || {}), lastTextedAt: new Date() };
  await agreement.save();
  return { sent: true as const, url: link.url, agreement: await presentStaff(agreement) };
}

export async function findByPublicToken(token: string) {
  if (!isTestDriveToken(token)) return null;
  const tokenHash = hashTestDriveToken(token);
  const agreement = await TestDriveAgreement.findOne({ 'link.tokenHash': tokenHash }).select('+link.tokenHash +license.key');
  if (!agreement) return null;
  if (!testDriveTokenMatches(token, agreement.link?.tokenHash) || !linkIsActive(agreement.link)) return null;
  if (agreement.status === 'cancelled') return null;
  return agreement;
}

export async function publicPayload(token: string) {
  const agreement = await findByPublicToken(token);
  if (!agreement) throw new ApiError(404, 'Not found');
  const contact = await dealershipPublicContact(agreement.organizationId);
  return publicAgreementDto(agreement, contact.name);
}

export async function publicUploadLicense(token: string, file: { buffer: Buffer; originalname: string; mimetype: string; size: number }) {
  const agreement = await findByPublicToken(token);
  if (!agreement) throw new ApiError(404, 'Not found');
  if (agreement.status === 'signed') throw new ApiError(409, 'This agreement is already signed.');
  if (!LICENSE_MIMES.has(file.mimetype)) throw new ApiError(400, 'Upload a photo of your driver\'s license (JPG, PNG, WEBP, HEIC).');
  let key: string;
  try {
    key = await putAgreementFile(String(agreement.organizationId), String(agreement._id), file);
  } catch (err: any) {
    console.error('[test-drive] license upload failed', err?.message);
    throw new ApiError(503, 'Couldn’t save the license photo. Please try again in a moment.');
  }
  const previous = agreement.license?.key;
  agreement.license = {
    key,
    name: String(file.originalname || 'drivers-license.jpg').slice(0, 200),
    mime: file.mimetype,
    size: file.size,
    uploadedAt: new Date(),
  };
  await agreement.save();
  if (previous && previous !== key) deleteAgreementFile(previous).catch(() => undefined);
  const contact = await dealershipPublicContact(agreement.organizationId);
  return publicAgreementDto(agreement, contact.name);
}

export async function publicSign(token: string, signatureDataUrl: unknown) {
  const agreement = await findByPublicToken(token);
  if (!agreement) throw new ApiError(404, 'Not found');
  if (agreement.status === 'signed') {
    const contact = await dealershipPublicContact(agreement.organizationId);
    const error: any = new ApiError(409, 'This agreement is already signed.');
    error.publicView = publicAgreementDto(agreement, contact.name);
    throw error;
  }
  if (!agreement.license?.uploadedAt) throw new ApiError(400, 'Attach a photo of your driver\'s license, then sign.');
  let signature: string;
  try {
    signature = parseSignatureDataUrl(signatureDataUrl);
  } catch (err: any) {
    throw new ApiError(400, err.message);
  }

  const withLicense: any = await TestDriveAgreement.findById(agreement._id).select('+license.key');
  agreement.signatureDataUrl = signature;
  agreement.signerName = customerNameOf(agreement.customer);
  agreement.signedAt = new Date();
  agreement.status = 'signed';

  const contact = await dealershipPublicContact(agreement.organizationId);
  await agreement.save();
  try {
    await ensureSignedPdf(agreement);
  } catch (err: any) {
    console.error('[test-drive] signed PDF failed', err?.message);
  }
  if (withLicense?.license?.key && !agreement.license?.key) {
    agreement.license = withLicense.license;
  }
  await linkAgreementIfDealExists(agreement);
  if (agreement.leadId) await touchLeadActivity(agreement.leadId, agreement.organizationId);
  return publicAgreementDto(agreement, contact.name);
}

export async function listForDeal(actor: StaffActor, dealId: string) {
  if (!mongoose.isValidObjectId(dealId)) throw new ApiError(404, 'Deal not found');
  const deal: any = await DealDeskDeal.findOne({ _id: dealId, organizationId: new Types.ObjectId(actor.orgId) }).select('customer.leadId').lean();
  if (!deal) throw new ApiError(404, 'Deal not found');
  const filter: any = {
    ...orgFilter(actor.orgId),
    $or: [{ dealId: deal._id }],
  };
  if (deal.customer?.leadId) filter.$or.push({ leadId: deal.customer.leadId });
  const rows = await TestDriveAgreement.find(filter).select('+link.tokenEncrypted').sort({ createdAt: -1 }).limit(20);
  return Promise.all(rows.map((row) => presentStaff(row)));
}

export { findOpenDealForAgreement };
