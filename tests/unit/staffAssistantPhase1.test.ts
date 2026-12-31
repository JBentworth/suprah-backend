/**
 * Phase 1 staff assistant: flags, eligibility, coverage windows, validation,
 * RBAC context, admin takeover, offboarding, and plan-exempt reminders.
 */

const leadFind = jest.fn();
const leadFindOne = jest.fn();
const leadExists = jest.fn();
const leadAggregate = jest.fn();
const appointmentFind = jest.fn();
const inboxScopeCondition = jest.fn();
const appointmentListFilter = jest.fn();

jest.mock('../../src/models/lead.model', () => ({
  __esModule: true,
  default: {
    find: (...args: unknown[]) => leadFind(...args),
    findOne: (...args: unknown[]) => leadFindOne(...args),
    exists: (...args: unknown[]) => leadExists(...args),
    aggregate: (...args: unknown[]) => leadAggregate(...args),
  },
}));

jest.mock('../../src/models/Appointment.model', () => ({
  __esModule: true,
  default: {
    find: (...args: unknown[]) => appointmentFind(...args),
  },
}));

jest.mock('../../src/models/TimeLog.model', () => ({ __esModule: true, default: { find: jest.fn() } }));
jest.mock('../../src/models/Feed.model', () => ({ __esModule: true, default: { find: jest.fn() } }));
jest.mock('../../src/models/FeedComment.model', () => ({ __esModule: true, default: { find: jest.fn() } }));
jest.mock('../../src/models/SupraSpaceConversation.model', () => ({ __esModule: true, default: { find: jest.fn() } }));
jest.mock('../../src/models/SupraSpaceMessage.model', () => ({ __esModule: true, default: { countDocuments: jest.fn() } }));
jest.mock('../../src/models/CrmUser.model', () => ({
  __esModule: true,
  default: { findById: jest.fn(), findOne: jest.fn() },
}));

jest.mock('../../src/utils/leadRepAccess', () => ({
  inboxScopeCondition: (...args: unknown[]) => inboxScopeCondition(...args),
}));

jest.mock('../../src/services/appointmentAccess.service', () => ({
  appointmentListFilter: (...args: unknown[]) => appointmentListFilter(...args),
}));

const seatFindOne = jest.fn();
const seatFind = jest.fn();
const seatCreate = jest.fn();
const memoryFind = jest.fn();
const memoryFindOne = jest.fn();
const memoryCreate = jest.fn();
const memoryUpdateMany = jest.fn();
const memoryInsertMany = jest.fn();
const memoryAggregate = jest.fn();
const auditCreate = jest.fn();
const auditFind = jest.fn();
const crmUserFindOne = jest.fn();

jest.mock('../../src/models/StaffAssistantSeat.model', () => {
  const ctor: any = jest.fn().mockImplementation(function (this: any, data: any) {
    Object.assign(this, data);
    this._id = data._id || 'seat-new';
    this.save = jest.fn().mockImplementation(async () => this);
    this.toObject = () => ({ ...this });
  });
  ctor.findOne = (...args: unknown[]) => seatFindOne(...args);
  ctor.find = (...args: unknown[]) => seatFind(...args);
  ctor.create = (...args: unknown[]) => seatCreate(...args);
  return { __esModule: true, default: ctor };
});

jest.mock('../../src/models/StaffAssistantMemory.model', () => ({
  __esModule: true,
  default: {
    find: (...args: unknown[]) => memoryFind(...args),
    findOne: (...args: unknown[]) => memoryFindOne(...args),
    create: (...args: unknown[]) => memoryCreate(...args),
    updateMany: (...args: unknown[]) => memoryUpdateMany(...args),
    insertMany: (...args: unknown[]) => memoryInsertMany(...args),
    aggregate: (...args: unknown[]) => memoryAggregate(...args),
  },
}));

jest.mock('../../src/models/StaffAssistantAuditLog.model', () => ({
  __esModule: true,
  default: {
    create: (...args: unknown[]) => auditCreate(...args),
    find: (...args: unknown[]) => auditFind(...args),
  },
  STAFF_ASSISTANT_AUDIT_ACTIONS: [],
}));

import { staffAssistantFlags, staffAssistantEnabled } from '../../src/services/staffAssistant/flags';
import { isEligibleForStaffAssistant } from '../../src/services/staffAssistant/eligibility';
import { resolvePartialDayCoverageWindow } from '../../src/services/staffAssistant/partialDayCoverage';
import {
  lockedConfirmRiskyWrites,
  parseBody,
  staffAssistantSeatPatchSchema,
  DEFAULT_STAFF_ASSISTANT_SEAT,
} from '../../src/services/staffAssistant/validation';
import {
  fetchStaffAssistantModuleContext,
  leadFilterForViewer,
  leadSelectForViewer,
  stripLeadPiiForViewer,
} from '../../src/services/staffAssistant/context';
import {
  adminCloneSeat,
  adminTransferSeat,
  createMyMemory,
  saveMySeat,
  updateMyMemory,
} from '../../src/services/staffAssistant/seat.service';
import {
  archiveStaffAssistantSeatOnOffboard,
  detachStaffAssistantSeatOnUserDelete,
} from '../../src/services/staffAssistant/offboard.service';
import { requireStaffAssistantAdmin } from '../../src/services/staffAssistant/guards';
import { PLAN_GATED_ROUTES, routeMatches } from '../../src/utils/planFeatures';
import { ApiError } from '../../src/utils/ApiError';
import CrmUser from '../../src/models/CrmUser.model';

const ORG = '64b000000000000000000001';
const USER = '64b000000000000000000002';
const TARGET = '64b000000000000000000003';
const SEAT = '64b000000000000000000004';
const OTHER_SEAT = '64b000000000000000000005';

function chain(result: unknown) {
  const q: any = {
    sort: () => q,
    limit: () => q,
    select: () => q,
    populate: () => q,
    lean: async () => result,
  };
  return q;
}

function actor(overrides: Record<string, unknown> = {}) {
  return {
    _id: USER,
    organizationId: ORG,
    fullName: 'Jordan Lee',
    role: 'employee',
    isActive: true,
    isOffboarded: false,
    ...overrides,
  };
}

describe('staff assistant flags default OFF', () => {
  const names = [
    'STAFF_ASSISTANT_ENABLED',
    'STAFF_ASSISTANT_VOICE_ENABLED',
    'STAFF_ASSISTANT_TOOLS_ENABLED',
    'STAFF_ASSISTANT_HANDOFF_ENABLED',
  ] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const name of names) {
      saved[name] = process.env[name];
      delete process.env[name];
    }
  });

  afterEach(() => {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  it('treats unset flags as false', () => {
    expect(staffAssistantEnabled()).toBe(false);
    expect(staffAssistantFlags()).toEqual({
      staffAssistant: false,
      voice: false,
      tools: false,
      handoff: false,
    });
  });

  it('turns on only for explicit opt-in values', () => {
    process.env.STAFF_ASSISTANT_ENABLED = 'true';
    process.env.STAFF_ASSISTANT_VOICE_ENABLED = 'yes';
    expect(staffAssistantFlags()).toMatchObject({ staffAssistant: true, voice: true, tools: false });
  });
});

describe('staff assistant eligibility', () => {
  it('allows a normal active employee', () => {
    expect(isEligibleForStaffAssistant(actor())).toBe(true);
  });

  it.each([
    ['bot', { isBot: true }],
    ['system', { isSystem: true }],
    ['assistant', { isAssistant: true }],
    ['inactive', { isActive: false }],
    ['offboarded', { isOffboarded: true }],
  ])('skips %s accounts', (_label, extra) => {
    expect(isEligibleForStaffAssistant(actor(extra))).toBe(false);
  });
});

describe('partial-day coverage windows', () => {
  it('models morning PTO as hours-only by default', () => {
    const window = resolvePartialDayCoverageWindow(
      { startDate: '2026-12-24', partialDay: 'morning' },
      'America/Denver',
    );
    expect(window.partialDayRule).toBe('hours_only');
    expect(window.coverage).toBe('hours');
    expect(window.localStart).toBe('2026-12-24T00:00:00');
    expect(window.localEnd).toBe('2026-12-24T12:00:00');
    expect(window.end.getTime() - window.start.getTime()).toBe(12 * 3600000);
  });

  it('models afternoon PTO as hours-only', () => {
    const window = resolvePartialDayCoverageWindow(
      { startDate: '2026-12-24', partialDay: 'afternoon', partialDayRule: 'hours_only' },
      'America/Denver',
    );
    expect(window.coverage).toBe('hours');
    expect(window.localStart).toBe('2026-12-24T12:00:00');
    expect(window.localEnd).toBe('2026-12-24T23:59:59.999');
  });

  it('expands morning PTO to a full day when the seat rule is full_day', () => {
    const window = resolvePartialDayCoverageWindow(
      { startDate: '2026-12-24', partialDay: 'morning', partialDayRule: 'full_day' },
      'America/Denver',
    );
    expect(window.coverage).toBe('full_day');
    expect(window.localStart).toBe('2026-12-24T00:00:00');
    expect(window.localEnd).toBe('2026-12-24T23:59:59.999');
  });
});

describe('seat validation and risky-write lock', () => {
  it('defaults partialDayRule to hours_only and confirmRiskyWrites to true', () => {
    expect(DEFAULT_STAFF_ASSISTANT_SEAT.handoffDefaults.partialDayRule).toBe('hours_only');
    expect(DEFAULT_STAFF_ASSISTANT_SEAT.confirmRiskyWrites).toBe(true);
  });

  it('rejects names outside 1..40 characters', () => {
    expect(() => parseBody(staffAssistantSeatPatchSchema, { name: '' })).toThrow(ApiError);
    expect(() => parseBody(staffAssistantSeatPatchSchema, { name: 'x'.repeat(41) })).toThrow(ApiError);
    expect(parseBody(staffAssistantSeatPatchSchema, { name: '  Nova  ' }).name).toBe('Nova');
  });

  it('always locks confirmRiskyWrites on, even if the client sends false', () => {
    expect(lockedConfirmRiskyWrites(false)).toBe(true);
    expect(lockedConfirmRiskyWrites(true)).toBe(true);
  });
});

describe('RBAC in staff assistant context fetchers', () => {
  beforeEach(() => {
    leadFind.mockReset();
    appointmentFind.mockReset();
    leadAggregate.mockReset();
    inboxScopeCondition.mockReset();
    appointmentListFilter.mockReset();
    leadFind.mockReturnValue(chain([]));
    appointmentFind.mockReturnValue(chain([]));
    leadAggregate.mockResolvedValue([]);
    appointmentListFilter.mockResolvedValue({ status: { $ne: 'cancelled' } });
  });

  it('does not give a non-manager org-wide leads or email/phone fields', async () => {
    inboxScopeCondition.mockResolvedValue({ $or: [{ assignedTo: USER }] });
    const employee = actor({ role: 'employee' });
    const filter = await leadFilterForViewer(employee, ORG);
    expect(filter).toMatchObject({ organizationId: ORG, $or: [{ assignedTo: USER }] });
    expect(leadSelectForViewer(employee)).not.toMatch(/email|phone/);
    expect(stripLeadPiiForViewer({ firstName: 'Pat', email: 'pat@example.com', phone: '555' }, employee)).toEqual({
      firstName: 'Pat',
    });

    await fetchStaffAssistantModuleContext('appointments', employee, ORG);
    expect(appointmentListFilter).toHaveBeenCalledWith(employee, ORG, { staff: 'me' });
    const leadQuery = leadFind.mock.calls[0][0];
    expect(leadQuery.$or).toEqual([{ assignedTo: USER }]);
    expect(leadSelectForViewer(employee)).not.toMatch(/email|phone/);
  });

  it('lets managers load organization leads including contact fields', async () => {
    inboxScopeCondition.mockResolvedValue(null);
    const manager = actor({ role: 'manager' });
    const filter = await leadFilterForViewer(manager, ORG);
    expect(filter.$or).toBeUndefined();
    expect(leadSelectForViewer(manager)).toMatch(/email phone/);
    await fetchStaffAssistantModuleContext('appointments', manager, ORG);
    expect(appointmentListFilter).toHaveBeenCalledWith(manager, ORG, { staff: 'all' });
  });
});

describe('admin takeover guards and conflicts', () => {
  beforeEach(() => {
    process.env.STAFF_ASSISTANT_ENABLED = 'true';
    seatFindOne.mockReset();
    seatFind.mockReset();
    seatCreate.mockReset();
    memoryFind.mockReset();
    auditCreate.mockReset();
    (CrmUser.findOne as jest.Mock).mockReset();
    auditCreate.mockResolvedValue({});
    memoryFind.mockReturnValue({ lean: async () => [] });
  });

  afterEach(() => {
    delete process.env.STAFF_ASSISTANT_ENABLED;
  });

  it('returns 403 when a non-admin hits a takeover route', () => {
    expect(() => requireStaffAssistantAdmin({ crmUser: actor({ role: 'manager' }) } as any)).toThrow(
      expect.objectContaining({ statusCode: 403 }),
    );
    expect(() => requireStaffAssistantAdmin({ crmUser: actor({ role: 'employee' }) } as any)).toThrow(
      expect.objectContaining({ statusCode: 403 }),
    );
  });

  it('returns 409 on transfer when the target already has an active seat', async () => {
    const admin = actor({ role: 'admin', _id: '64b000000000000000000099' });
    seatFindOne
      .mockResolvedValueOnce({
        _id: SEAT,
        organizationId: ORG,
        crmUserId: USER,
        status: 'active',
        name: 'Nova',
        save: jest.fn(),
      })
      .mockResolvedValueOnce({ _id: OTHER_SEAT, crmUserId: TARGET, status: 'active' });
    (CrmUser.findOne as jest.Mock).mockResolvedValue({
      _id: TARGET,
      organizationId: ORG,
      fullName: 'Replacement Hire',
      isActive: true,
      role: 'employee',
    });

    await expect(
      adminTransferSeat(admin, SEAT, { targetCrmUserId: TARGET }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('returns 409 on clone when the target already has an active seat', async () => {
    const admin = actor({ role: 'admin', _id: '64b000000000000000000099' });
    seatFindOne
      .mockResolvedValueOnce({
        _id: SEAT,
        organizationId: ORG,
        crmUserId: USER,
        status: 'archived',
        name: 'Nova',
      })
      .mockResolvedValueOnce({ _id: OTHER_SEAT, crmUserId: TARGET, status: 'active' });
    (CrmUser.findOne as jest.Mock).mockResolvedValue({
      _id: TARGET,
      organizationId: ORG,
      fullName: 'Replacement Hire',
      isActive: true,
      role: 'employee',
    });

    await expect(
      adminCloneSeat(admin, SEAT, { targetCrmUserId: TARGET }),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(seatCreate).not.toHaveBeenCalled();
  });
});

describe('memory archive without employee hard delete', () => {
  it('archives a memory in place and never deletes the document', async () => {
    process.env.STAFF_ASSISTANT_ENABLED = 'true';
    const memory = {
      _id: 'mem1',
      archived: false,
      kind: 'note',
      title: 'Desk process',
      content: 'Call back within an hour',
      save: jest.fn().mockResolvedValue(undefined),
    };
    seatFindOne.mockResolvedValue({ _id: SEAT, organizationId: ORG, crmUserId: USER, status: 'active' });
    memoryFindOne.mockResolvedValue(memory);
    auditCreate.mockResolvedValue({});

    const updated = await updateMyMemory(actor(), '64b0000000000000000000aa', { archived: true });
    expect(updated.archived).toBe(true);
    expect(memory.save).toHaveBeenCalled();
    expect((memoryFindOne as any).mock.calls.length).toBeGreaterThan(0);
    delete process.env.STAFF_ASSISTANT_ENABLED;
  });

  it('creates org-owned memories on the employee seat', async () => {
    seatFindOne.mockResolvedValue({ _id: SEAT });
    memoryCreate.mockResolvedValue({ _id: 'mem2', kind: 'process' });
    auditCreate.mockResolvedValue({});
    await createMyMemory(actor(), { kind: 'process', title: 'Open', content: 'Greet then qualify' });
    expect(memoryCreate).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: ORG,
      seatId: SEAT,
      source: 'user',
      archived: false,
    }));
  });
});

describe('offboard and delete hooks preserve memories', () => {
  beforeEach(() => {
    seatFindOne.mockReset();
    seatFind.mockReset();
    memoryUpdateMany.mockReset();
    auditCreate.mockReset();
    auditCreate.mockResolvedValue({});
    memoryUpdateMany.mockResolvedValue({ modifiedCount: 1 });
  });

  it('archives the active seat on offboard and does not delete memories', async () => {
    const seat = {
      _id: SEAT,
      status: 'active',
      ownerDisplayNameSnapshot: 'Jordan Lee',
      save: jest.fn().mockResolvedValue(undefined),
    };
    seatFindOne.mockResolvedValue(seat);
    await archiveStaffAssistantSeatOnOffboard({
      organizationId: ORG,
      crmUserId: USER,
      ownerDisplayName: 'Jordan Lee',
      actorCrmUserId: TARGET,
      actorDisplayName: 'Admin',
    });
    expect(seat.status).toBe('archived');
    expect(seat.save).toHaveBeenCalled();
    expect(memoryUpdateMany).not.toHaveBeenCalled();
  });

  it('does not throw when the offboarded user has no seat', async () => {
    seatFindOne.mockResolvedValue(null);
    await expect(archiveStaffAssistantSeatOnOffboard({
      organizationId: ORG,
      crmUserId: USER,
      ownerDisplayName: 'Jordan Lee',
      actorDisplayName: 'Admin',
    })).resolves.toBeUndefined();
  });

  it('detaches crmUserId and snapshots display names on hard delete', async () => {
    const seat = {
      _id: SEAT,
      status: 'archived',
      crmUserId: USER,
      ownerDisplayNameSnapshot: '',
      save: jest.fn().mockResolvedValue(undefined),
    };
    seatFind.mockResolvedValue([seat]);
    await detachStaffAssistantSeatOnUserDelete({
      organizationId: ORG,
      crmUserId: USER,
      ownerDisplayName: 'Jordan Lee',
      actorCrmUserId: TARGET,
      actorDisplayName: 'Admin',
    });
    expect(seat.crmUserId).toBeNull();
    expect(seat.ownerDisplayNameSnapshot).toBe('Jordan Lee');
    expect(seat.save).toHaveBeenCalled();
    expect(memoryUpdateMany).toHaveBeenCalled();
  });
});

describe('dashboard reminders plan exemption', () => {
  it('does not plan-lock /crm/dashboard reminders', () => {
    expect(PLAN_GATED_ROUTES.some((route) => route.prefix === '/crm/dashboard')).toBe(false);
  });

  it('keeps Autrix reminders open and staff-assistant status readable', () => {
    const autrix = PLAN_GATED_ROUTES.find((route) => route.prefix === '/supraleo')!;
    expect(routeMatches(autrix, 'GET', '/reminders/appointments')).toBe(false);
    const staff = PLAN_GATED_ROUTES.find((route) => route.prefix === '/crm/staff-assistant')!;
    expect(staff.feature).toBe('autrix_ai');
    expect(routeMatches(staff, 'GET', '/status')).toBe(false);
    expect(routeMatches(staff, 'POST', '/chat')).toBe(true);
  });
});

describe('saveMySeat forces confirmRiskyWrites', () => {
  it('persists confirmRiskyWrites true even when the patch asks for false', async () => {
    seatFindOne.mockResolvedValue(null);
    auditCreate.mockResolvedValue({});
    const saved = await saveMySeat(actor(), { name: 'Nova', confirmRiskyWrites: false });
    expect(saved.confirmRiskyWrites).toBe(true);
    expect(saved.name).toBe('Nova');
  });
});
