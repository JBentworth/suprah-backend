/**
 * Deal Desk calls this after a submit, a later edit, or Send to DealersCloud.
 * The hook never throws, so a DealersCloud problem cannot block the desk.
 */
import logger from '../../../utils/logger';
import { dealPushEnabled } from './config';
import { errorText } from './normalize';
import type { PushReason } from './types';

const waiters = new Map<string, NodeJS.Timeout>();

export function enqueueDealersCloudPush(deal: { _id?: unknown; stage?: string; timestamps?: { submittedAt?: unknown } } | null | undefined, reason: PushReason): void {
  try {
    if (!deal?._id || !dealPushEnabled()) return;
    const stage = String(deal.stage || '');
    const submitted = reason === 'submit' || reason === 'handoff' || (!!stage && stage !== 'draft') || !!deal.timestamps?.submittedAt;
    if (!submitted) return;
    const id = String(deal._id);
    const prev = waiters.get(id);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      waiters.delete(id);
      void import('./outbox')
        .then((mod) => mod.processDealPush(id, reason))
        .catch((err) => logger.error({ err: errorText(err), dealId: id }, 'DealersCloud push failed to start'));
    }, 250);
    timer.unref?.();
    waiters.set(id, timer);
  } catch (err) {
    logger.error({ err: errorText(err) }, 'DealersCloud push hook failed');
  }
}
