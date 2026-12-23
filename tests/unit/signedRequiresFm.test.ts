/**
 * Marking a deal Signed requires a finance manager on deal.financeManager.
 */
import { ApiError } from '../../src/utils/ApiError';
import {
  SIGNED_REQUIRES_FM_MESSAGE,
  assertFinanceManagerForSigned,
  financeManagerAssigned,
} from '../../src/services/dealDesk/signedFm';
import { readFileSync } from 'fs';
import { join } from 'path';

describe('finance manager required before Signed', () => {
  test('a deal with financeManager.id is assigned', () => {
    expect(financeManagerAssigned({ financeManager: { id: 'fm-1', name: 'Riley FM' } })).toBe(true);
  });

  test('missing, empty, or name-only finance manager is not assigned', () => {
    expect(financeManagerAssigned({})).toBe(false);
    expect(financeManagerAssigned({ financeManager: null })).toBe(false);
    expect(financeManagerAssigned({ financeManager: { name: 'Riley FM' } })).toBe(false);
    expect(financeManagerAssigned({ financeManager: { id: '' } })).toBe(false);
  });

  test('Signed fails with a clear 400 when no FM is on the deal', () => {
    try {
      assertFinanceManagerForSigned({ financeManager: null });
      throw new Error('expected Signed to fail');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).statusCode).toBe(400);
      expect((err as ApiError).message).toBe(SIGNED_REQUIRES_FM_MESSAGE);
    }
  });

  test('a pending financeManager set on the same transition counts', () => {
    expect(() =>
      assertFinanceManagerForSigned({ financeManager: null }, { financeManager: { id: 'fm-2', name: 'Riley FM' } }),
    ).not.toThrow();
  });

  test('every Signed path goes through transition, which enforces the FM check', () => {
    const queue = readFileSync(join(__dirname, '../../src/services/dealDesk/queue.ts'), 'utf8');
    expect(queue).toMatch(/if \(to === 'signed'\) \{\s*assertFinanceManagerForSigned\(deal, opts\.set\);/);

    const controller = readFileSync(join(__dirname, '../../src/controllers/dealDesk.controller.ts'), 'utf8');
    expect(controller).toMatch(/assertFinanceManagerForSigned\(deal\)/);
    // Mark signed (changeStage) and undo Funded are the two controller paths that set Signed.
    expect(controller).toMatch(/if \(to === 'signed'\)/);
    expect(controller).toMatch(/transition\(deal, 'signed'/);
    expect(controller).toMatch(/force: to === 'signed'/);
  });
});
