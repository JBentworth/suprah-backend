import TestDriveAgreement, { ITestDriveAgreement } from '../../models/TestDriveAgreement.model';
import { dealershipPublicContact } from '../dealDesk/customerStatus';
import { buildAgreementPdf } from './pdf';
import { putAgreementFile } from './storage';
import { customerNameOf } from './serialize';

export async function ensureSignedPdf(agreement: ITestDriveAgreement) {
  if (agreement.pdfKey) return agreement;
  const full: any = await TestDriveAgreement.findById(agreement._id).select('+license.key +pdfKey +signatureDataUrl');
  if (!full || full.status !== 'signed') return agreement;
  if (full.pdfKey) return full;
  const contact = await dealershipPublicContact(full.organizationId);
  const pdf = await buildAgreementPdf({
    dealerName: contact.name,
    customerName: customerNameOf(full.customer),
    customerPhone: full.customer?.phone,
    customerEmail: full.customer?.email,
    vehicles: (full.vehicles || []).map((vehicle: any) => ({
      year: vehicle.year,
      make: vehicle.make,
      model: vehicle.model,
      trim: vehicle.trim,
      vin: vehicle.vin,
      stockNumber: vehicle.stockNumber,
      color: vehicle.color,
    })),
    signedAt: full.signedAt || new Date(),
    signerName: full.signerName || customerNameOf(full.customer),
    signatureDataUrl: full.signatureDataUrl,
    licenseOnFile: !!full.license?.uploadedAt,
  });
  full.pdfKey = await putAgreementFile(String(full.organizationId), String(full._id), {
    buffer: pdf,
    originalname: 'test-drive-agreement.pdf',
    mimetype: 'application/pdf',
  });
  await full.save();
  return full;
}
