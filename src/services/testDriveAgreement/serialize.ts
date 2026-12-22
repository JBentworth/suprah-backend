import { TEST_DRIVE_AGREEMENT_TEXT } from './pdf';
import { testDrivePublicUrl } from './tokens';
import { vehicleLabel, type AgreementVehicleSnapshot } from './vehicle';

export function customerNameOf(customer: { firstName?: string; lastName?: string } | null | undefined): string {
  return [customer?.firstName, customer?.lastName].map((part) => String(part || '').trim()).filter(Boolean).join(' ') || 'Customer';
}

export function staffStatusOf(agreement: any, now = new Date()): 'awaiting_signature' | 'signed' | 'expired' | 'cancelled' {
  if (agreement?.status === 'cancelled') return 'cancelled';
  if (agreement?.status === 'signed') return 'signed';
  const expiresAt = agreement?.link?.expiresAt ? new Date(agreement.link.expiresAt).getTime() : 0;
  if (agreement?.link?.revokedAt || (expiresAt && expiresAt <= now.getTime())) return 'expired';
  return 'awaiting_signature';
}

function yearNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  return Number.isInteger(n) && n >= 1900 && n <= 2100 ? n : null;
}

export function vehicleDto(vehicle: any) {
  const snapshot: AgreementVehicleSnapshot = {
    vehicleId: vehicle?.vehicleId ? String(vehicle.vehicleId) : undefined,
    year: vehicle?.year,
    make: vehicle?.make,
    model: vehicle?.model,
    trim: vehicle?.trim,
    vin: vehicle?.vin,
    stockNumber: vehicle?.stockNumber,
    color: vehicle?.color,
    mileage: vehicle?.mileage,
    photoUrl: vehicle?.photoUrl,
  };
  const source = vehicle?.source === 'added' ? 'staff' : vehicle?.source || 'lead';
  return {
    id: vehicle?._id ? String(vehicle._id) : undefined,
    vehicleId: snapshot.vehicleId || null,
    year: yearNumber(snapshot.year),
    make: snapshot.make || '',
    model: snapshot.model || '',
    trim: snapshot.trim || null,
    vin: snapshot.vin || null,
    stockNumber: snapshot.stockNumber || null,
    color: snapshot.color || null,
    mileage: snapshot.mileage ?? null,
    photoUrl: snapshot.photoUrl || null,
    label: vehicleLabel(snapshot),
    source,
    addedAt: vehicle?.addedAt || null,
    addedBy: vehicle?.addedBy ? { id: vehicle.addedBy.id ? String(vehicle.addedBy.id) : undefined, name: vehicle.addedBy.name || 'Staff' } : null,
  };
}

export function staffAgreementDto(
  agreement: any,
  extras: { signingUrl?: string | null; signingToken?: string | null; dealershipName?: string | null } = {},
) {
  const id = String(agreement._id);
  const licenseAttached = !!agreement.license?.uploadedAt;
  const signed = agreement.status === 'signed';
  const signingUrl = extras.signingUrl || '';
  return {
    id,
    status: staffStatusOf(agreement),
    leadId: agreement.leadId ? String(agreement.leadId) : null,
    dealId: agreement.dealId ? String(agreement.dealId) : null,
    customer: {
      firstName: agreement.customer?.firstName || '',
      lastName: agreement.customer?.lastName || '',
      email: agreement.customer?.email || null,
      phone: agreement.customer?.phone || null,
      name: customerNameOf(agreement.customer),
    },
    vehicles: (agreement.vehicles || []).map(vehicleDto),
    license: licenseAttached
      ? {
          attached: true,
          uploadedAt: agreement.license.uploadedAt,
          url: `/api/crm/test-drive-agreements/${id}/license`,
          mime: agreement.license.mime || null,
          name: agreement.license.name || 'drivers-license',
          size: agreement.license.size || null,
        }
      : { attached: false, uploadedAt: null, url: null, mime: null },
    signature: signed
      ? {
          signedAt: agreement.signedAt || null,
          url: `/api/crm/test-drive-agreements/${id}/signature`,
        }
      : null,
    signingUrl,
    signingToken: extras.signingToken || undefined,
    url: signingUrl,
    agreementText: TEST_DRIVE_AGREEMENT_TEXT,
    dealershipName: extras.dealershipName || 'Action Auto Utah',
    signedAt: agreement.signedAt || null,
    signerName: agreement.signerName || null,
    attachedToDeal: !!agreement.dealAttachments?.agreementDocId || !!agreement.dealAttachments?.attachedAt,
    createdBy: agreement.createdBy ? { id: agreement.createdBy.id ? String(agreement.createdBy.id) : null, name: agreement.createdBy.name || null } : null,
    createdAt: agreement.createdAt,
    updatedAt: agreement.updatedAt,
  };
}

export function publicAgreementDto(agreement: any, dealerName: string) {
  const signed = agreement.status === 'signed';
  const licenseAttached = !!agreement.license?.uploadedAt;
  return {
    dealershipName: dealerName,
    dealerName,
    customerFirstName: agreement.customer?.firstName || '',
    customerName: customerNameOf(agreement.customer),
    status: staffStatusOf(agreement),
    agreementText: TEST_DRIVE_AGREEMENT_TEXT,
    vehicles: (agreement.vehicles || []).map(vehicleDto),
    licenseAttached,
    licenseReceived: licenseAttached,
    signed,
    signedAt: agreement.signedAt || null,
  };
}

export function signingUrlForToken(token: string | null | undefined): string {
  return token ? testDrivePublicUrl(token) : '';
}
