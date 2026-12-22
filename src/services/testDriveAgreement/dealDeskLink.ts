/**
 * Link a signed test drive agreement to a Deal Desk deal and copy the license
 * photo and signed PDF onto the deal as Deal Desk documents. Does not write
 * to DealersCloud.
 */
import { Types } from 'mongoose';
import DealDeskDeal from '../../models/DealDeskDeal.model';
import TestDriveAgreement from '../../models/TestDriveAgreement.model';
import { putDealFile } from '../dealDesk/storage';
import { logEvent } from '../dealDesk/queue';
import { emitDealChanged } from '../dealDesk/realtime';
import { getAgreementFileBuffer } from './storage';
import { ensureSignedPdf } from './signedPdf';
import { customerNameOf } from './serialize';

const FINISHED_STAGES = ['funded', 'cancelled'];

export async function findOpenDealForAgreement(agreement: any) {
  if (agreement.dealId) {
    const existing = await DealDeskDeal.findOne({ _id: agreement.dealId, organizationId: agreement.organizationId });
    if (existing) return existing;
  }
  if (!agreement.leadId) return null;
  return DealDeskDeal.findOne({
    organizationId: agreement.organizationId,
    'customer.leadId': agreement.leadId,
    stage: { $nin: FINISHED_STAGES },
    'dead.at': { $exists: false },
  }).sort({ createdAt: -1 });
}

export async function attachAgreementToDeal(agreement: any, deal: any, actor?: { id?: string; name?: string } | null) {
  if (!agreement || !deal) return agreement;
  if (agreement.status !== 'signed') {
    if (!agreement.dealId) {
      agreement.dealId = deal._id;
      await agreement.save();
    }
    return agreement;
  }

  const withFiles: any = await TestDriveAgreement.findById(agreement._id).select('+license.key +pdfKey');
  if (!withFiles) return agreement;

  const already = withFiles.dealAttachments?.agreementDocId && String(withFiles.dealId) === String(deal._id);
  if (already) return withFiles;

  const uploadedBy = actor?.id && Types.ObjectId.isValid(actor.id)
    ? { id: new Types.ObjectId(actor.id), name: actor.name || 'Deal Desk' }
    : { name: actor?.name || 'Test drive agreement' };

  const dealHasLicense = (deal.documents || []).some((doc: any) => doc.kind === 'drivers_license');
  if (withFiles.license?.key && !dealHasLicense && !withFiles.dealAttachments?.licenseDocId) {
    const buffer = await getAgreementFileBuffer(withFiles.license.key);
    const key = await putDealFile(String(deal.organizationId), String(deal._id), {
      buffer,
      originalname: withFiles.license.name || 'drivers-license.jpg',
      mimetype: withFiles.license.mime || 'image/jpeg',
    });
    deal.documents.push({
      kind: 'drivers_license',
      name: withFiles.license.name || `Driver license — ${customerNameOf(withFiles.customer)}`,
      key,
      mime: withFiles.license.mime || 'image/jpeg',
      size: withFiles.license.size || buffer.length,
      uploadedBy,
      uploadedAt: new Date(),
    } as any);
  }

  if (!withFiles.pdfKey) {
    try {
      const ready = await ensureSignedPdf(withFiles);
      if (ready?.pdfKey) withFiles.pdfKey = ready.pdfKey;
    } catch (err: any) {
      console.error('[test-drive] could not build agreement PDF for deal attach', err?.message);
    }
  }

  if (withFiles.pdfKey && !withFiles.dealAttachments?.agreementDocId) {
    const buffer = await getAgreementFileBuffer(withFiles.pdfKey);
    const key = await putDealFile(String(deal.organizationId), String(deal._id), {
      buffer,
      originalname: 'test-drive-agreement.pdf',
      mimetype: 'application/pdf',
    });
    deal.documents.push({
      kind: 'test_drive_agreement',
      name: `Test Drive Agreement — ${customerNameOf(withFiles.customer)}.pdf`,
      key,
      mime: 'application/pdf',
      size: buffer.length,
      uploadedBy,
      uploadedAt: new Date(),
    } as any);
  }

  deal.lastActivityAt = new Date();
  await deal.save();

  const licenseDoc = [...(deal.documents || [])].reverse().find((doc: any) => doc.kind === 'drivers_license');
  const agreementDoc = [...(deal.documents || [])].reverse().find((doc: any) => doc.kind === 'test_drive_agreement');
  withFiles.dealId = deal._id;
  withFiles.dealAttachments = {
    licenseDocId: withFiles.dealAttachments?.licenseDocId || licenseDoc?._id,
    agreementDocId: agreementDoc?._id,
    attachedAt: new Date(),
  };
  await withFiles.save();

  if (actor?.id) {
    await logEvent(deal, { id: actor.id, name: actor.name || 'Deal Desk' } as any, 'document_uploaded', {
      source: 'test_drive_agreement',
      agreementId: String(withFiles._id),
    }).catch(() => undefined);
  }
  emitDealChanged(deal, 'document_uploaded');
  return withFiles;
}

export async function linkSignedAgreementsToDeal(deal: any, actor?: { id?: string; name?: string } | null) {
  const leadId = deal?.customer?.leadId;
  const filter: any = {
    organizationId: deal.organizationId,
    status: 'signed',
    $or: [{ dealId: deal._id }],
  };
  if (leadId) filter.$or.push({ leadId, dealId: { $in: [null, undefined] } }, { leadId, dealId: deal._id });
  const agreements = await TestDriveAgreement.find(filter).select('+license.key +pdfKey');
  const linked = [];
  for (const agreement of agreements) {
    try {
      linked.push(await attachAgreementToDeal(agreement, deal, actor));
    } catch (err: any) {
      console.error('[test-drive] could not attach agreement to deal', err?.message);
    }
  }
  return linked;
}

export async function linkAgreementIfDealExists(agreement: any, actor?: { id?: string; name?: string } | null) {
  const deal = await findOpenDealForAgreement(agreement);
  if (!deal) {
    return agreement;
  }
  if (agreement.status === 'signed') {
    try {
      return await attachAgreementToDeal(agreement, deal, actor);
    } catch (err: any) {
      agreement.dealId = deal._id;
      await agreement.save();
      console.error('[test-drive] signed agreement linked but files were not copied', err?.message);
      return agreement;
    }
  }
  agreement.dealId = deal._id;
  await agreement.save();
  return agreement;
}
