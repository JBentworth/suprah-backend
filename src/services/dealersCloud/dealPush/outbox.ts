/**
 * Per-deal queue for the DealersCloud push.
 *
 * A push failure is stored on the deal and retried. It is never thrown back
 * to Deal Desk. The Mongo lock stops two workers from creating at once, and
 * the step ledger stops a retry from posting a create that was already sent.
 */
import mongoose, { Types } from 'mongoose';
import DealDeskDeal from '../../../models/DealDeskDeal.model';
import { DealersCloudPushMap } from '../../../models/DealersCloudPushMap.model';
import logger from '../../../utils/logger';
import { decryptPii } from '../../dealDesk/pii';
import { createHttpDealersCloudClient } from './client';
import {
  credentialsConfigured,
  dealPushEnabled,
  emptyLookups,
  logInertOnce,
  pushContextFromEnv,
} from './config';
import { createMemoryLedger } from './lock';
import { loadLookups } from './lookups';
import { errorText } from './normalize';
import { runDealPush } from './pushDeal';
import type { DealLock, LedgerSnapshot, PushReason, PushStep, StepLedger, StepState } from './types';

const RETRY_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000, 2 * 60 * 60_000];
const MAX_ATTEMPTS = RETRY_MS.length;

let sweeping = false;
let timer: NodeJS.Timeout | null = null;

export function mongoDealLock(dealId: string): DealLock {
  return {
    async claim(token: string, ttlMs: number) {
      const now = new Date();
      const until = new Date(Date.now() + ttlMs);
      const updated = await DealDeskDeal.findOneAndUpdate(
        {
          _id: dealId,
          $or: [
            { 'dcPush.lock.until': { $exists: false } },
            { 'dcPush.lock.until': null },
            { 'dcPush.lock.until': { $lte: now } },
            { 'dcPush.lock.token': token },
          ],
        },
        { $set: { 'dcPush.lock': { token, until } } },
      );
      return !!updated;
    },
    async release(token: string) {
      await DealDeskDeal.updateOne(
        { _id: dealId, 'dcPush.lock.token': token },
        { $unset: { 'dcPush.lock': '' } },
      );
    },
  };
}

export function mongoStepLedger(dealId: string, initial: LedgerSnapshot): StepLedger {
  const memory = createMemoryLedger(initial);
  return {
    snapshot: () => memory.snapshot(),
    wasSent: (step, key) => memory.wasSent(step, key),
    async markCreateSent(step, key) {
      if (memory.wasSent(step, key)) return false;
      const token = `${step}:${key}`;
      const filter: Record<string, unknown> = { _id: dealId, 'dcPush.sentKeys': { $ne: token } };
      if (step !== 'appraisal') filter[`dcPush.steps.${step}.phase`] = { $nin: ['sent', 'confirmed'] };
      const updated = await DealDeskDeal.findOneAndUpdate(
        filter,
        {
          $addToSet: { 'dcPush.sentKeys': token },
          $set: { [`dcPush.steps.${step}`]: { phase: 'sent', key, at: new Date().toISOString() } },
        },
        { new: true },
      );
      if (!updated) return false;
      memory.markCreateSent(step, key);
      return true;
    },
    async markConfirmed(step, id, decision) {
      memory.markConfirmed(step, id, decision);
      const $set: Record<string, unknown> = { [`dcPush.steps.${step}`]: memory.snapshot().steps[step] };
      if (step === 'customer' && id) $set['dcPush.dcCustomerId'] = id;
      if (step === 'coBuyer' && id) $set['dcPush.dcCoBuyerId'] = id;
      if (step === 'deal' && id) $set['dcPush.dcDealId'] = id;
      if (step === 'credit' && id) $set['dcPush.dcCreditApplicationId'] = id;
      await DealDeskDeal.updateOne({ _id: dealId }, { $set });
    },
  };
}

function snapshotFrom(deal: any): LedgerSnapshot {
  const push = deal?.dcPush || {};
  const steps = (push.steps || {}) as Partial<Record<PushStep, StepState>>;
  return {
    customerId: push.dcCustomerId || null,
    coBuyerId: push.dcCoBuyerId || null,
    dealId: push.dcDealId || null,
    creditApplicationId: push.dcCreditApplicationId || null,
    steps,
    sentKeys: Array.isArray(push.sentKeys) ? push.sentKeys : [],
  };
}

export async function processDealPush(dealId: string, reason: PushReason): Promise<void> {
  if (!dealPushEnabled()) return;
  if (mongoose.connection.readyState !== 1) return;
  if (!Types.ObjectId.isValid(dealId)) return;
  try {
    const deal = await DealDeskDeal.findById(dealId).select('+creditApp.ssnEncrypted');
    if (!deal) return;
    const orgId = String(deal.organizationId);
    const map = await DealersCloudPushMap.findOne({ organizationId: deal.organizationId }).lean();
    const overrides = map ? { ...map, organizationId: undefined } : {};
    const configured = credentialsConfigured();
    if (!configured) logInertOnce();
    const client = configured ? createHttpDealersCloudClient({ employeeTypes: map?.employeeTypes }) : null;
    const lookups = client ? await loadLookups(Number(process.env.DEALERSCLOUD_API_DEALERSHIP_ID) || 0, () => client.fetchLookups()) : emptyLookups();
    const ctx = pushContextFromEnv(overrides as any, lookups);
    const outcome = await runDealPush({
      deal: typeof (deal as any).toObject === 'function' ? (deal as any).toObject({ virtuals: false }) : deal,
      ctx,
      client,
      lock: mongoDealLock(dealId),
      ledger: mongoStepLedger(dealId, snapshotFrom(deal)),
      decrypt: ctx.sensitive ? decryptPii : null,
    });
    if (outcome.blockedByLock) return;
    const attempts = Number(deal.dcPush?.attempts || 0) + 1;
    const retry = outcome.retryable && outcome.status !== 'pushed' && outcome.status !== 'conflict' && attempts < MAX_ATTEMPTS;
    const nextAttemptAt = retry ? new Date(Date.now() + RETRY_MS[Math.min(attempts - 1, RETRY_MS.length - 1)]) : null;
    const $set: Record<string, unknown> = {
      'dcPush.status': outcome.status === 'skipped' ? 'failed' : outcome.status,
      'dcPush.reason': reason,
      'dcPush.attempts': attempts,
      'dcPush.nextAttemptAt': nextAttemptAt,
      'dcPush.lastError': outcome.lastError || null,
      'dcPush.lastAttemptAt': new Date(),
      'dcPush.matchDecision': outcome.matchDecision,
      'dcPush.customerDecision': outcome.customer,
      'dcPush.dealDecision': outcome.dealMatch,
      'dcPush.coBuyerDecision': outcome.coBuyer,
      'dcPush.candidates': [
        ...(outcome.customer.candidates || []),
        ...(outcome.coBuyer?.candidates || []),
        ...(outcome.dealMatch.candidates || []),
      ],
      'dcPush.conflicts': outcome.conflicts,
      'dcPush.payloads': outcome.payloads,
      'dcPush.unmapped': outcome.unmapped,
      'dcPush.heldByAllowlist': outcome.heldByAllowlist,
      'dcPush.retryable': outcome.retryable && !!nextAttemptAt,
      'dcPush.updatedAt': new Date(),
      'dcPush.steps': outcome.steps,
    };
    if (outcome.dcCustomerId) $set['dcPush.dcCustomerId'] = outcome.dcCustomerId;
    if (outcome.dcCoBuyerId) $set['dcPush.dcCoBuyerId'] = outcome.dcCoBuyerId;
    if (outcome.dcDealId) $set['dcPush.dcDealId'] = outcome.dcDealId;
    if (outcome.dcVehicleId) $set['dcPush.dcVehicleId'] = outcome.dcVehicleId;
    if (outcome.dcCreditApplicationId) $set['dcPush.dcCreditApplicationId'] = outcome.dcCreditApplicationId;
    if (outcome.dcCustomerId && !deal.externalRefs?.dealersCloud?.customerId) {
      $set['externalRefs.dealersCloud.customerId'] = String(outcome.dcCustomerId);
    }
    if (outcome.dcDealId && !deal.externalRefs?.dealersCloud?.dealId) {
      $set['externalRefs.dealersCloud.dealId'] = String(outcome.dcDealId);
    }
    await DealDeskDeal.updateOne({ _id: dealId }, { $set });
  } catch (err) {
    logger.error({ err: errorText(err), dealId }, 'DealersCloud push failed');
    try {
      await DealDeskDeal.updateOne(
        { _id: dealId },
        {
          $set: {
            'dcPush.status': 'failed',
            'dcPush.lastError': errorText(err),
            'dcPush.lastAttemptAt': new Date(),
            'dcPush.updatedAt': new Date(),
          },
        },
      );
    } catch {
      /* the desk action already finished; losing the status row is logged above */
    }
  }
}

export async function sweepDealPushes(): Promise<void> {
  if (!dealPushEnabled() || mongoose.connection.readyState !== 1) return;
  if (sweeping) return;
  sweeping = true;
  try {
    const now = new Date();
    const due = await DealDeskDeal.find({
      $or: [
        { 'dcPush.status': { $in: ['pending', 'failed'] }, 'dcPush.nextAttemptAt': { $lte: now } },
        { 'dcPush.status': 'needs_review', 'dcPush.retryable': true, 'dcPush.nextAttemptAt': { $lte: now } },
      ],
    }).select('_id').limit(20).lean();
    for (const row of due) {
      await processDealPush(String(row._id), 'retry');
    }
  } catch (err) {
    logger.error({ err: errorText(err) }, 'DealersCloud push sweep failed');
  } finally {
    sweeping = false;
  }
}

export function startDealersCloudPushWorker(): void {
  if (timer || process.env.DISABLE_SCHEDULERS === 'true' || !dealPushEnabled()) return;
  timer = setInterval(() => { void sweepDealPushes(); }, 30_000);
  timer.unref?.();
}
