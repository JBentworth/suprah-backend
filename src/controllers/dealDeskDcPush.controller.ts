/**
 * Read the stored DealersCloud push (including dry-run payloads) and edit
 * the id maps an admin maintains. These routes do not call DealersCloud.
 */
import { Request, Response } from 'express';
import mongoose, { Types } from 'mongoose';
import { z } from 'zod';
import DealDeskDeal from '../models/DealDeskDeal.model';
import { DealersCloudPushMap } from '../models/DealersCloudPushMap.model';
import { actorFromRequest, assertAdmin, assertCanView, contextFromRequest } from '../services/dealDesk/access';
import { ApiError } from '../utils/ApiError';
import { ApiResponse } from '../utils/ApiResponse';
import { asyncHandler } from '../utils/asyncHandler';

const ok = (res: Response, data: unknown, message = 'OK') => res.status(200).json(new ApiResponse(200, data, message));

const intId = z.number().int().positive();
const mapBody = z.object({
  employees: z.array(z.object({ suprahUserId: z.string().min(1), dcEmployeeId: intId, name: z.string().optional() })).optional(),
  lienHolders: z.array(z.object({ lenderName: z.string().min(1), lienHolderId: intId })).optional(),
  leadSources: z.array(z.object({ source: z.string().min(1), leadSourceId: intId })).optional(),
  stages: z.array(z.object({ stage: z.string().min(1), dealStatusId: intId })).optional(),
  prospectStatusId: intId.optional(),
  housing: z.object({ own: intId.optional(), rent: intId.optional(), family: intId.optional(), other: intId.optional() }).optional(),
  typeOfDeal: z.object({ cash: intId.optional(), finance: intId.optional(), purchase_contract: intId.optional() }).optional(),
  feeCategories: z.array(z.object({ key: z.string().min(1), feeCategoryId: intId, description: z.string().optional() })).optional(),
  taxCategoryId: intId.optional(),
  afterMarketTypeId: intId.optional(),
  noteObjectTypeId: intId.optional(),
  customerTypeId: intId.optional(),
  financeFrequencyMonthly: intId.optional(),
  paymentMode: z.record(z.string(), intId).optional(),
  employeeTypes: z.array(intId).optional(),
}).strict();

function pushView(push: any) {
  if (!push) return null;
  return {
    status: push.status || null,
    matchDecision: push.matchDecision || null,
    reason: push.reason || null,
    attempts: push.attempts || 0,
    lastError: push.lastError || null,
    lastAttemptAt: push.lastAttemptAt || null,
    nextAttemptAt: push.nextAttemptAt || null,
    dcCustomerId: push.dcCustomerId || null,
    dcCoBuyerId: push.dcCoBuyerId || null,
    dcDealId: push.dcDealId || null,
    dcVehicleId: push.dcVehicleId || null,
    heldByAllowlist: !!push.heldByAllowlist,
    retryable: !!push.retryable,
    customer: push.customerDecision || null,
    coBuyer: push.coBuyerDecision || null,
    deal: push.dealDecision || null,
    candidates: push.candidates || [],
    conflicts: push.conflicts || [],
    unmapped: push.unmapped || [],
    payloads: push.payloads || null,
    updatedAt: push.updatedAt || null,
  };
}

export const getDcPush = asyncHandler(async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  if (!mongoose.isValidObjectId(id)) throw new ApiError(404, 'Deal not found');
  const ctx = await contextFromRequest(req);
  const deal = await DealDeskDeal.findOne({ _id: id, organizationId: new Types.ObjectId(ctx.actor.orgId) }).select('dcPush stage salesperson createdBy reviewer financeManager');
  if (!deal) throw new ApiError(404, 'Deal not found');
  assertCanView(ctx.actor, ctx.roles, deal);
  ok(res, { dcPush: pushView(deal.dcPush) });
});

export const listDcPushes = asyncHandler(async (req: Request, res: Response) => {
  const ctx = await contextFromRequest(req);
  assertAdmin(ctx.roles);
  const status = String(req.query.status || '').trim();
  const filter: Record<string, unknown> = {
    organizationId: new Types.ObjectId(ctx.actor.orgId),
    'dcPush.status': status ? status : { $type: 'string' },
  };
  const rows = await DealDeskDeal.find(filter)
    .select('dealNumber stage dcPush.status dcPush.matchDecision dcPush.lastError dcPush.updatedAt dcPush.dcCustomerId dcPush.dcDealId dcPush.heldByAllowlist dcPush.candidates customer.firstName customer.lastName vehicle.stockNumber')
    .sort({ 'dcPush.updatedAt': -1 })
    .limit(200)
    .lean();
  ok(res, {
    pushes: rows.map((row: any) => ({
      id: String(row._id),
      dealNumber: row.dealNumber,
      stage: row.stage,
      customer: [row.customer?.firstName, row.customer?.lastName].filter(Boolean).join(' '),
      stockNumber: row.vehicle?.stockNumber || null,
      status: row.dcPush?.status || null,
      matchDecision: row.dcPush?.matchDecision || null,
      lastError: row.dcPush?.lastError || null,
      updatedAt: row.dcPush?.updatedAt || null,
      dcCustomerId: row.dcPush?.dcCustomerId || null,
      dcDealId: row.dcPush?.dcDealId || null,
      heldByAllowlist: !!row.dcPush?.heldByAllowlist,
      candidateCount: Array.isArray(row.dcPush?.candidates) ? row.dcPush.candidates.length : 0,
    })),
  });
});

export const getDcPushMappings = asyncHandler(async (req: Request, res: Response) => {
  const actor = actorFromRequest(req);
  const ctx = await contextFromRequest(req);
  assertAdmin(ctx.roles);
  const map = await DealersCloudPushMap.findOne({ organizationId: new Types.ObjectId(actor.orgId) }).lean();
  ok(res, { mappings: map || null });
});

export const putDcPushMappings = asyncHandler(async (req: Request, res: Response) => {
  const actor = actorFromRequest(req);
  const ctx = await contextFromRequest(req);
  assertAdmin(ctx.roles);
  const body = mapBody.parse(req.body || {});
  const map = await DealersCloudPushMap.findOneAndUpdate(
    { organizationId: new Types.ObjectId(actor.orgId) },
    { $set: body },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();
  ok(res, { mappings: map });
});
