/**
 * Signed test drive agreement PDF. Built with pdfkit the same way Deal Desk
 * builds its summary PDF (lazy require so Jest does not load fontkit).
 */
import { signatureImageBuffer } from './signature';
import { vehicleLabel, type AgreementVehicleSnapshot } from './vehicle';

type PdfKitCtor = typeof import('pdfkit');
let pdfKit: PdfKitCtor | null = null;
function loadPdfKit(): PdfKitCtor {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  if (!pdfKit) pdfKit = require('pdfkit') as PdfKitCtor;
  return pdfKit;
}

export const TEST_DRIVE_AGREEMENT_TEXT = [
  'Action Auto Utah Test Drive Agreement',
  '',
  'I confirm that I hold a valid driver\'s license and that I will drive the vehicle(s) listed on this agreement carefully, obey traffic laws, and return the vehicle(s) to the dealership.',
  '',
  'I understand that I am responsible for the vehicle(s) while they are in my care, including tickets, damage, and loss, except as covered by the dealership\'s insurance and applicable law.',
  '',
  'Additional vehicles may be added to this same agreement later. I do not need to sign again for those cars.',
  '',
  'By signing, I agree to these terms and I confirm that the license photo I attached is mine.',
].join('\n');

export interface AgreementPdfInput {
  dealerName: string;
  customerName: string;
  customerPhone?: string;
  customerEmail?: string;
  vehicles: AgreementVehicleSnapshot[];
  signedAt: Date;
  signerName: string;
  signatureDataUrl?: string;
  licenseOnFile: boolean;
}

export async function buildAgreementPdf(input: AgreementPdfInput): Promise<Buffer> {
  const PDFDocument = loadPdfKit();
  const doc = new PDFDocument({ size: 'LETTER', margin: 54 });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  doc.fontSize(18).text('Test Drive Agreement', { align: 'left' });
  doc.moveDown(0.3);
  doc.fontSize(11).fillColor('#333333').text(input.dealerName || 'Dealership');
  doc.moveDown();
  doc.fillColor('#000000').fontSize(12).text('Customer');
  doc.fontSize(11).text(input.customerName || 'Customer');
  if (input.customerPhone) doc.text(input.customerPhone);
  if (input.customerEmail) doc.text(input.customerEmail);
  doc.moveDown();
  doc.fontSize(12).text('Vehicles');
  doc.fontSize(11);
  for (const vehicle of input.vehicles) {
    const bits = [vehicleLabel(vehicle), vehicle.vin ? `VIN ${vehicle.vin}` : '', vehicle.color || ''].filter(Boolean);
    doc.text(`• ${bits.join(' · ') || 'Vehicle'}`);
  }
  doc.moveDown();
  doc.fontSize(12).text('Agreement');
  doc.fontSize(10).text(TEST_DRIVE_AGREEMENT_TEXT, { align: 'left' });
  doc.moveDown();
  doc.fontSize(11).text(input.licenseOnFile ? "Driver's license: photo on file" : "Driver's license: not attached");
  doc.text(`Signed by: ${input.signerName}`);
  doc.text(`Signed at: ${input.signedAt.toISOString()}`);
  const image = input.signatureDataUrl ? signatureImageBuffer(input.signatureDataUrl) : null;
  if (image?.buffer?.length) {
    try {
      doc.moveDown(0.5);
      doc.image(image.buffer, { fit: [240, 80] });
    } catch {
      doc.text('(signature image on file)');
    }
  }
  doc.end();
  return done;
}
