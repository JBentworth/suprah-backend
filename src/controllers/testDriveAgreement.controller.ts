import { Request, Response } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { ApiResponse } from '../utils/ApiResponse';
import { ApiError } from '../utils/ApiError';
import * as service from '../services/testDriveAgreement/service';
import { getAgreementFileStream } from '../services/testDriveAgreement/storage';
import { attachAgreementToDeal, linkSignedAgreementsToDeal } from '../services/testDriveAgreement/dealDeskLink';
import { contextFromRequest, canOpenOnDealDesk } from '../services/dealDesk/access';
import DealDeskDeal from '../models/DealDeskDeal.model';
import TestDriveAgreement from '../models/TestDriveAgreement.model';
import mongoose from 'mongoose';
import { toDealDetail } from '../services/dealDesk/serialize';
import { signatureImageBuffer } from '../services/testDriveAgreement/signature';

const ok = (res: Response, data: unknown, message = 'OK', status = 200) => res.status(status).json(new ApiResponse(status, data, message));

function actorFrom(req: Request): service.StaffActor {
  const u = req.crmUser as any;
  if (!u || !req.orgId) throw new ApiError(401, 'Please sign in.');
  return {
    id: String(u._id),
    name: u.fullName || u.username || u.email || 'User',
    orgId: String(req.orgId),
  };
}

export const startFromLead = asyncHandler(async (req: Request, res: Response) => {
  const result = await service.startFromLead(actorFrom(req), String(req.params.leadId || ''), req.body || {});
  ok(res, result, result.reused ? 'Test drive agreement opened' : 'Test drive agreement created', result.reused ? 200 : 201);
});

export const startFromDeal = asyncHandler(async (req: Request, res: Response) => {
  const { actor, roles } = await contextFromRequest(req);
  const deal = await DealDeskDeal.findOne({ _id: req.params.dealId, organizationId: actor.orgId });
  if (!deal || !canOpenOnDealDesk(actor, roles, deal)) throw new ApiError(404, 'Deal not found');
  const result = await service.startFromDeal(actorFrom(req), String(req.params.dealId || ''), req.body || {});
  ok(res, result, result.reused ? 'Test drive agreement opened' : 'Test drive agreement created', result.reused ? 200 : 201);
});

export const listAgreements = asyncHandler(async (req: Request, res: Response) => {
  const agreements = await service.listAgreements(actorFrom(req), { leadId: req.query.leadId, dealId: req.query.dealId });
  ok(res, { agreements });
});

export const getAgreement = asyncHandler(async (req: Request, res: Response) => {
  ok(res, { agreement: await service.getAgreement(actorFrom(req), String(req.params.id || '')) });
});

export const refreshLink = asyncHandler(async (req: Request, res: Response) => {
  ok(res, await service.refreshLink(actorFrom(req), String(req.params.id || '')), 'Customer link ready');
});

export const addVehicle = asyncHandler(async (req: Request, res: Response) => {
  ok(res, await service.addVehicle(actorFrom(req), String(req.params.id || ''), req.body || {}), 'Vehicle added');
});

export const cancelAgreement = asyncHandler(async (req: Request, res: Response) => {
  ok(res, { agreement: await service.cancelAgreement(actorFrom(req), String(req.params.id || '')) }, 'Test drive agreement cancelled');
});

export const textLink = asyncHandler(async (req: Request, res: Response) => {
  const result = await service.textLink(actorFrom(req), String(req.params.id || ''));
  ok(res, { sent: true, url: result.url }, 'Test drive link sent');
});

export const listForLead = asyncHandler(async (req: Request, res: Response) => {
  const agreements = await service.listAgreements(actorFrom(req), { leadId: req.params.leadId });
  ok(res, { agreements });
});

async function pipeFile(res: Response, key: string, mime: string, name: string, download: boolean) {
  const file = await getAgreementFileStream(key);
  if (!file) throw new ApiError(404, 'This file is missing from storage.');
  res.setHeader('Content-Type', mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${encodeURIComponent(name)}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  file.stream.on('error', () => res.destroy());
  file.stream.pipe(res);
}

export const getLicense = asyncHandler(async (req: Request, res: Response) => {
  const agreement = await service.streamLicense(actorFrom(req), String(req.params.id || ''));
  await pipeFile(res, String(agreement.license?.key), agreement.license?.mime || 'image/jpeg', agreement.license?.name || 'drivers-license.jpg', !!req.query.download);
});

export const getSignature = asyncHandler(async (req: Request, res: Response) => {
  const agreement = await service.streamSignature(actorFrom(req), String(req.params.id || ''));
  const image = signatureImageBuffer(String(agreement.signatureDataUrl || ''));
  if (!image) throw new ApiError(404, 'No signature is on this agreement.');
  res.setHeader('Content-Type', image.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(image.buffer);
});

export const getPdf = asyncHandler(async (req: Request, res: Response) => {
  const agreement = await service.streamPdf(actorFrom(req), String(req.params.id || ''));
  await pipeFile(res, String(agreement.pdfKey), 'application/pdf', 'test-drive-agreement.pdf', !!req.query.download);
});

export const listForDeal = asyncHandler(async (req: Request, res: Response) => {
  const { actor, roles } = await contextFromRequest(req);
  const deal = await DealDeskDeal.findOne({ _id: req.params.id, organizationId: actor.orgId });
  if (!deal || !canOpenOnDealDesk(actor, roles, deal)) throw new ApiError(404, 'Deal not found');
  ok(res, { agreements: await service.listForDeal(actorFrom(req), String(req.params.id || '')) });
});

export const attachToDeal = asyncHandler(async (req: Request, res: Response) => {
  const { actor, roles } = await contextFromRequest(req);
  const deal = await DealDeskDeal.findOne({ _id: req.params.id, organizationId: actor.orgId });
  if (!deal || !canOpenOnDealDesk(actor, roles, deal)) throw new ApiError(404, 'Deal not found');
  const agreementId = String(req.params.agreementId || req.body?.agreementId || '');
  if (!mongoose.isValidObjectId(agreementId)) throw new ApiError(404, 'Test drive agreement not found');
  const agreement = await TestDriveAgreement.findOne({ _id: agreementId, organizationId: actor.orgId }).select('+license.key +pdfKey');
  if (!agreement) throw new ApiError(404, 'Test drive agreement not found');
  if (agreement.status !== 'signed') throw new ApiError(400, 'Wait until the customer signs before attaching this agreement to the deal.');
  if (agreement.leadId && deal.customer?.leadId && String(agreement.leadId) !== String(deal.customer.leadId) && String(agreement.dealId || '') !== String(deal._id)) {
    throw new ApiError(409, 'This agreement belongs to a different customer.');
  }
  const updated = await attachAgreementToDeal(agreement, deal, actor);
  const freshDeal = await DealDeskDeal.findById(deal._id);
  ok(res, { deal: toDealDetail(freshDeal || deal), agreement: await service.getAgreement(actorFrom(req), String(updated._id)) }, 'Test drive agreement attached to the deal');
});

export const attachToDealFromBody = attachToDeal;

export const pullAgreementsOntoDeal = asyncHandler(async (req: Request, res: Response) => {
  const { actor, roles } = await contextFromRequest(req);
  const deal = await DealDeskDeal.findOne({ _id: req.params.id, organizationId: actor.orgId });
  if (!deal || !canOpenOnDealDesk(actor, roles, deal)) throw new ApiError(404, 'Deal not found');
  await linkSignedAgreementsToDeal(deal, actor);
  ok(res, { agreements: await service.listForDeal(actorFrom(req), String(req.params.id || '')) }, 'Signed test drive agreements pulled onto the deal');
});
