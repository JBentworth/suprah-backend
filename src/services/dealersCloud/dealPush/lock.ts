/**
 * In-process lock and step ledger.
 *
 * The check-and-set is synchronous on purpose. Two overlapping pushes on this
 * process cannot both observe an open lock or an unsent create. The Mongo
 * ledger in the outbox is the same claim across processes.
 */
import type { DealLock, LedgerSnapshot, MatchAction, PushStep, StepLedger, StepState } from './types';

export function createMemoryLock(): DealLock {
  let token: string | null = null;
  let until = 0;
  return {
    claim(next: string, ttlMs: number) {
      const now = Date.now();
      if (token && token !== next && until > now) return false;
      token = next;
      until = now + ttlMs;
      return true;
    },
    release(next: string) {
      if (token === next) {
        token = null;
        until = 0;
      }
    },
  };
}

/** A lock that always grants. Tests use it to prove the step ledger alone stops a second create. */
export function createOpenLock(): DealLock {
  return {
    claim() {
      return true;
    },
    release() {
      /* nothing held */
    },
  };
}

export function createMemoryLedger(initial?: Partial<LedgerSnapshot>): StepLedger {
  const steps: Partial<Record<PushStep, StepState>> = { ...(initial?.steps || {}) };
  const sent = new Set<string>(initial?.sentKeys || []);
  for (const [step, state] of Object.entries(steps) as [PushStep, StepState][]) {
    if (state?.key) sent.add(`${step}:${state.key}`);
    if (state?.phase === 'sent' || state?.phase === 'confirmed') sent.add(`${step}:*`);
  }
  const ids = {
    customerId: initial?.customerId ?? null,
    coBuyerId: initial?.coBuyerId ?? null,
    dealId: initial?.dealId ?? null,
    creditApplicationId: initial?.creditApplicationId ?? null,
  };
  const wasSent = (step: PushStep, key: string) => sent.has(`${step}:${key}`) || (step !== 'appraisal' && sent.has(`${step}:*`));
  return {
    snapshot(): LedgerSnapshot {
      return { ...ids, steps: { ...steps }, sentKeys: [...sent] };
    },
    wasSent,
    markCreateSent(step: PushStep, key: string) {
      if (wasSent(step, key)) return false;
      sent.add(`${step}:${key}`);
      if (step !== 'appraisal') sent.add(`${step}:*`);
      steps[step] = { phase: 'sent', key, at: new Date().toISOString() };
      return true;
    },
    markConfirmed(step: PushStep, id: number | null, decision: MatchAction) {
      steps[step] = {
        phase: 'confirmed',
        key: steps[step]?.key || '',
        id,
        decision,
        at: new Date().toISOString(),
      };
      if (step === 'customer' && id) ids.customerId = id;
      if (step === 'coBuyer' && id) ids.coBuyerId = id;
      if (step === 'deal' && id) ids.dealId = id;
      if (step === 'credit' && id) ids.creditApplicationId = id;
    },
  };
}
