import { vehicleLabel, type AgreementVehicleSnapshot } from './vehicle';

export function customerNameOf(customer: { firstName?: string; lastName?: string } | null | undefined): string {
  return [customer?.firstName, customer?.lastName].map((part) => String(part || '').trim()).filter(Boolean).join(' ') || 'Customer';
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
  };
  return {
    id: vehicle?._id ? String(vehicle._id) : undefined,
    vehicleId: snapshot.vehicleId || null,
    year: snapshot.year || null,
    make: snapshot.make || null,
    model: snapshot.model || null,
    trim: snapshot.trim || null,
    vin: snapshot.vin || null,
    stockNumber: snapshot.stockNumber || null,
    color: snapshot.color || null,
    mileage: snapshot.mileage ?? null,
    label: vehicleLabel(snapshot),
    source: vehicle?.source || 'lead',
    addedAt: vehicle?.addedAt || null,
    addedBy: vehicle?.addedBy ? { id: vehicle.addedBy.id ? String(vehicle.addedBy.id) : null, name: vehicle.addedBy.name || null } : null,
  };
}

export function staffAgreementDto(agreement: any, extras: { url?: string | null } = {}) {
  const link = agreement.link || {};
  return {
    id: String(agreement._id),
    status: agreement.status,
    leadId: agreement.leadId ? String(agreement.leadId) : null,
    dealId: agreement.dealId ? String(agreement.dealId) : null,
    customer: {
      firstName: agreement.customer?.firstName || null,
      lastName: agreement.customer?.lastName || null,
      email: agreement.customer?.email || null,
      phone: agreement.customer?.phone || null,
      name: customerNameOf(agreement.customer),
    },
    vehicles: (agreement.vehicles || []).map(vehicleDto),
    license: agreement.license?.uploadedAt
      ? {
          name: agreement.license.name || 'drivers-license',
          mime: agreement.license.mime || null,
          size: agreement.license.size || null,
          uploadedAt: agreement.license.uploadedAt,
        }
      : null,
    signedAt: agreement.signedAt || null,
    signerName: agreement.signerName || null,
    hasSignedPdf: !!agreement.pdfKey || agreement.status === 'signed',
    link: {
      active: !link.revokedAt && !!link.expiresAt && new Date(link.expiresAt).getTime() > Date.now(),
      expiresAt: link.expiresAt || null,
      revokedAt: link.revokedAt || null,
      lastTextedAt: link.lastTextedAt || null,
      url: extras.url || null,
    },
    dealAttachments: agreement.dealAttachments?.attachedAt
      ? {
          licenseDocId: agreement.dealAttachments.licenseDocId ? String(agreement.dealAttachments.licenseDocId) : null,
          agreementDocId: agreement.dealAttachments.agreementDocId ? String(agreement.dealAttachments.agreementDocId) : null,
          attachedAt: agreement.dealAttachments.attachedAt,
        }
      : null,
    createdBy: agreement.createdBy ? { id: agreement.createdBy.id ? String(agreement.createdBy.id) : null, name: agreement.createdBy.name || null } : null,
    createdAt: agreement.createdAt,
    updatedAt: agreement.updatedAt,
  };
}

export function publicAgreementDto(agreement: any, dealerName: string) {
  const signed = agreement.status === 'signed';
  return {
    status: agreement.status,
    dealerName,
    customerFirstName: agreement.customer?.firstName || null,
    customerName: customerNameOf(agreement.customer),
    vehicles: (agreement.vehicles || []).map((vehicle: any) => ({
      label: vehicleDto(vehicle).label,
      year: vehicle.year || null,
      make: vehicle.make || null,
      model: vehicle.model || null,
      stockNumber: vehicle.stockNumber || null,
    })),
    licenseReceived: !!agreement.license?.uploadedAt,
    signed,
    signedAt: agreement.signedAt || null,
    needsLicense: !signed && !agreement.license?.uploadedAt,
    needsSignature: !signed,
    agreementText: signed
      ? null
      : "Please attach a photo of your driver's license and sign. Everything else is already filled in.",
  };
}
