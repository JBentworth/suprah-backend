import mongoose from 'mongoose';
import StaffAssistantSeat, {
  type IStaffAssistantSeat,
  type StaffAssistantSeatStatus,
} from '../../models/StaffAssistantSeat.model';
import StaffAssistantMemory from '../../models/StaffAssistantMemory.model';
import StaffAssistantAuditLog from '../../models/StaffAssistantAuditLog.model';
import CrmUser from '../../models/CrmUser.model';
import { ApiError } from '../../utils/ApiError';
import { isEligibleForStaffAssistant } from './eligibility';
import { staffAssistantDisplayName } from './displayName';
import { writeStaffAssistantAudit } from './audit';
import {
  DEFAULT_STAFF_ASSISTANT_SEAT,
  lockedConfirmRiskyWrites,
} from './validation';

export interface StaffAssistantActor {
  _id: unknown;
  organizationId?: unknown;
  fullName?: string | null;
  username?: string | null;
  email?: string | null;
  role?: string | null;
  department?: string | null;
  isBot?: boolean | null;
  isSystem?: boolean | null;
  isAssistant?: boolean | null;
  isActive?: boolean | null;
  isOffboarded?: boolean | null;
}

function orgIdOf(actor: StaffAssistantActor): string {
  const id = String(actor.organizationId ?? '');
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, 'Organization is required');
  return id;
}

function actorIdOf(actor: StaffAssistantActor): mongoose.Types.ObjectId {
  const id = String(actor._id ?? '');
  if (!mongoose.isValidObjectId(id)) throw new ApiError(401, 'CRM authentication required');
  return new mongoose.Types.ObjectId(id);
}

export function serializeSeat(seat: IStaffAssistantSeat | Record<string, any> | null) {
  if (!seat) return null;
  const raw = typeof (seat as any).toObject === 'function' ? (seat as any).toObject() : seat;
  return {
    id: String(raw._id),
    organizationId: String(raw.organizationId),
    crmUserId: raw.crmUserId ? String(raw.crmUserId) : null,
    status: raw.status,
    name: raw.name,
    voice: {
      provider: 'browser' as const,
      voiceURI: raw.voice?.voiceURI,
      voiceName: raw.voice?.voiceName,
      lang: raw.voice?.lang,
      rate: raw.voice?.rate ?? 1,
      pitch: raw.voice?.pitch ?? 1,
    },
    style: raw.style,
    interactionMode: raw.interactionMode,
    confirmRiskyWrites: true as const,
    handoffDefaults: {
      defaultCoverageUserId: raw.handoffDefaults?.defaultCoverageUserId
        ? String(raw.handoffDefaults.defaultCoverageUserId)
        : undefined,
      partialDayRule: raw.handoffDefaults?.partialDayRule || 'hours_only',
    },
    roleLabel: raw.roleLabel,
    department: raw.department,
    offboardedAt: raw.offboardedAt || null,
    archivedAt: raw.archivedAt || null,
    ownerDisplayNameSnapshot: raw.ownerDisplayNameSnapshot || null,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

export function defaultSeatPayload(actor: StaffAssistantActor) {
  return {
    id: null,
    organizationId: String(actor.organizationId ?? ''),
    crmUserId: String(actor._id ?? ''),
    status: 'active' as const,
    ...DEFAULT_STAFF_ASSISTANT_SEAT,
    department: actor.department || undefined,
    persisted: false,
  };
}

export async function findActiveSeat(organizationId: unknown, crmUserId: unknown) {
  return StaffAssistantSeat.findOne({
    organizationId,
    crmUserId,
    status: 'active',
  });
}

export async function getMySeat(actor: StaffAssistantActor) {
  const seat = await findActiveSeat(actor.organizationId, actor._id);
  if (!seat) return defaultSeatPayload(actor);
  return { ...serializeSeat(seat), persisted: true };
}

export async function saveMySeat(
  actor: StaffAssistantActor,
  patch: Record<string, any>,
) {
  if (!isEligibleForStaffAssistant(actor)) {
    throw new ApiError(403, 'This account cannot use the staff assistant');
  }

  const organizationId = orgIdOf(actor);
  const actorId = actorIdOf(actor);
  let seat = await findActiveSeat(organizationId, actorId);
  const created = !seat;

  if (!seat) {
    seat = new StaffAssistantSeat({
      organizationId,
      crmUserId: actorId,
      status: 'active',
      name: DEFAULT_STAFF_ASSISTANT_SEAT.name,
      voice: { ...DEFAULT_STAFF_ASSISTANT_SEAT.voice },
      style: DEFAULT_STAFF_ASSISTANT_SEAT.style,
      interactionMode: DEFAULT_STAFF_ASSISTANT_SEAT.interactionMode,
      confirmRiskyWrites: true,
      handoffDefaults: { ...DEFAULT_STAFF_ASSISTANT_SEAT.handoffDefaults },
      department: actor.department,
      createdBy: actorId,
      updatedBy: actorId,
      ownerDisplayNameSnapshot: staffAssistantDisplayName(actor),
    });
  }

  if (patch.name !== undefined) seat.name = String(patch.name).trim();
  if (patch.style !== undefined) seat.style = patch.style;
  if (patch.interactionMode !== undefined) seat.interactionMode = patch.interactionMode;
  if (patch.roleLabel !== undefined) seat.roleLabel = patch.roleLabel || undefined;
  if (patch.department !== undefined) seat.department = patch.department || undefined;
  if (patch.voice) {
    seat.voice = {
      provider: 'browser',
      voiceURI: patch.voice.voiceURI ?? seat.voice?.voiceURI,
      voiceName: patch.voice.voiceName ?? seat.voice?.voiceName,
      lang: patch.voice.lang ?? seat.voice?.lang,
      rate: patch.voice.rate ?? seat.voice?.rate ?? 1,
      pitch: patch.voice.pitch ?? seat.voice?.pitch ?? 1,
    };
  }
  if (patch.handoffDefaults) {
    const nextCoverage = patch.handoffDefaults.defaultCoverageUserId;
    seat.handoffDefaults = {
      defaultCoverageUserId:
        nextCoverage === null
          ? undefined
          : nextCoverage
            ? new mongoose.Types.ObjectId(nextCoverage)
            : seat.handoffDefaults?.defaultCoverageUserId,
      partialDayRule:
        patch.handoffDefaults.partialDayRule
        || seat.handoffDefaults?.partialDayRule
        || 'hours_only',
    };
  }

  seat.confirmRiskyWrites = lockedConfirmRiskyWrites(patch.confirmRiskyWrites);
  seat.updatedBy = actorId;
  seat.ownerDisplayNameSnapshot = staffAssistantDisplayName(actor);
  await seat.save();

  await writeStaffAssistantAudit({
    organizationId,
    seatId: seat._id,
    action: created ? 'seat_created' : 'seat_updated',
    actorCrmUserId: actorId,
    actorDisplayName: staffAssistantDisplayName(actor),
    details: { fields: Object.keys(patch) },
  });

  return { ...serializeSeat(seat), persisted: true };
}

export async function requireActiveSeat(actor: StaffAssistantActor) {
  const seat = await findActiveSeat(actor.organizationId, actor._id);
  if (!seat) throw new ApiError(404, 'Save your assistant profile before using memories');
  return seat;
}

export async function listMyMemories(actor: StaffAssistantActor, includeArchived = false) {
  const seat = await findActiveSeat(actor.organizationId, actor._id);
  if (!seat) return [];
  const filter: Record<string, unknown> = {
    organizationId: actor.organizationId,
    seatId: seat._id,
  };
  if (!includeArchived) filter.archived = false;
  return StaffAssistantMemory.find(filter).sort({ updatedAt: -1 }).lean();
}

export async function createMyMemory(
  actor: StaffAssistantActor,
  input: { kind: string; title: string; content: string; tags?: string[] },
) {
  const seat = await requireActiveSeat(actor);
  const displayName = staffAssistantDisplayName(actor);
  const memory = await StaffAssistantMemory.create({
    organizationId: actor.organizationId,
    seatId: seat._id,
    kind: input.kind,
    title: input.title,
    content: input.content,
    tags: input.tags || [],
    archived: false,
    source: 'user',
    createdBy: actor._id,
    createdByDisplayName: displayName,
    updatedBy: actor._id,
    updatedByDisplayName: displayName,
  });
  await writeStaffAssistantAudit({
    organizationId: actor.organizationId,
    seatId: seat._id,
    action: 'memory_created',
    actorCrmUserId: actor._id,
    actorDisplayName: displayName,
    details: { memoryId: String(memory._id), kind: memory.kind },
  });
  return memory;
}

export async function updateMyMemory(
  actor: StaffAssistantActor,
  memoryId: string,
  patch: Record<string, any>,
) {
  if (!mongoose.isValidObjectId(memoryId)) throw new ApiError(404, 'Memory not found');
  const seat = await requireActiveSeat(actor);
  const memory = await StaffAssistantMemory.findOne({
    _id: memoryId,
    organizationId: actor.organizationId,
    seatId: seat._id,
  });
  if (!memory) throw new ApiError(404, 'Memory not found');

  if (patch.kind !== undefined) memory.kind = patch.kind;
  if (patch.title !== undefined) memory.title = patch.title;
  if (patch.content !== undefined) memory.content = patch.content;
  if (patch.tags !== undefined) memory.tags = patch.tags;
  const archivedChanged = patch.archived !== undefined && memory.archived !== patch.archived;
  if (patch.archived !== undefined) memory.archived = patch.archived;
  memory.updatedBy = actorIdOf(actor);
  memory.updatedByDisplayName = staffAssistantDisplayName(actor);
  await memory.save();

  await writeStaffAssistantAudit({
    organizationId: actor.organizationId,
    seatId: seat._id,
    action: archivedChanged && memory.archived ? 'memory_archived' : 'memory_updated',
    actorCrmUserId: actor._id,
    actorDisplayName: staffAssistantDisplayName(actor),
    details: { memoryId: String(memory._id), archived: memory.archived },
  });
  return memory;
}

export async function listActiveMemoriesForPrompt(organizationId: unknown, seatId: unknown) {
  return StaffAssistantMemory.find({
    organizationId,
    seatId,
    archived: false,
  })
    .sort({ updatedAt: -1 })
    .limit(40)
    .select('kind title content tags')
    .lean();
}

function assertAdmin(actor: StaffAssistantActor) {
  if (actor.role !== 'admin') throw new ApiError(403, 'Only admins can manage staff assistant seats');
}

export async function adminListSeats(
  actor: StaffAssistantActor,
  filters: { status?: string; department?: string },
) {
  assertAdmin(actor);
  const match: Record<string, unknown> = { organizationId: actor.organizationId };
  if (filters.status) match.status = filters.status;
  if (filters.department) match.department = filters.department;

  const seats = await StaffAssistantSeat.find(match).sort({ updatedAt: -1 }).lean();
  const seatIds = seats.map((seat) => seat._id);
  const counts = seatIds.length
    ? await StaffAssistantMemory.aggregate([
        { $match: { organizationId: new mongoose.Types.ObjectId(String(actor.organizationId)), seatId: { $in: seatIds } } },
        {
          $group: {
            _id: '$seatId',
            total: { $sum: 1 },
            active: { $sum: { $cond: ['$archived', 0, 1] } },
            archived: { $sum: { $cond: ['$archived', 1, 0] } },
          },
        },
      ])
    : [];
  const countBySeat = new Map(counts.map((row: any) => [String(row._id), row]));

  return seats.map((seat) => ({
    ...serializeSeat(seat),
    memoryCounts: countBySeat.get(String(seat._id)) || { total: 0, active: 0, archived: 0 },
  }));
}

export async function adminGetSeat(actor: StaffAssistantActor, seatId: string) {
  assertAdmin(actor);
  if (!mongoose.isValidObjectId(seatId)) throw new ApiError(404, 'Seat not found');
  const seat = await StaffAssistantSeat.findOne({
    _id: seatId,
    organizationId: actor.organizationId,
  });
  if (!seat) throw new ApiError(404, 'Seat not found');

  const [memories, auditLogs] = await Promise.all([
    StaffAssistantMemory.find({ organizationId: actor.organizationId, seatId: seat._id })
      .sort({ updatedAt: -1 })
      .lean(),
    StaffAssistantAuditLog.find({ organizationId: actor.organizationId, seatId: seat._id })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean(),
  ]);

  return {
    seat: serializeSeat(seat),
    memories,
    auditLogs,
  };
}

async function loadOrgSeat(actor: StaffAssistantActor, seatId: string) {
  if (!mongoose.isValidObjectId(seatId)) throw new ApiError(404, 'Seat not found');
  const seat = await StaffAssistantSeat.findOne({
    _id: seatId,
    organizationId: actor.organizationId,
  });
  if (!seat) throw new ApiError(404, 'Seat not found');
  return seat;
}

export async function adminArchiveSeat(actor: StaffAssistantActor, seatId: string) {
  assertAdmin(actor);
  const seat = await loadOrgSeat(actor, seatId);
  if (seat.status === 'archived') return serializeSeat(seat);

  seat.status = 'archived';
  seat.archivedAt = new Date();
  seat.archivedBy = actorIdOf(actor);
  seat.updatedBy = actorIdOf(actor);
  await seat.save();

  await writeStaffAssistantAudit({
    organizationId: actor.organizationId,
    seatId: seat._id,
    action: 'admin_archived',
    actorCrmUserId: actor._id,
    actorDisplayName: staffAssistantDisplayName(actor),
    targetCrmUserId: seat.crmUserId,
  });
  return serializeSeat(seat);
}

async function loadEligibleTarget(actor: StaffAssistantActor, targetCrmUserId: string) {
  const target = await CrmUser.findOne({
    _id: targetCrmUserId,
    organizationId: actor.organizationId,
  });
  if (!target) throw new ApiError(404, 'Target user not found');
  if (!isEligibleForStaffAssistant(target)) {
    throw new ApiError(403, 'Target user cannot own a staff assistant seat');
  }
  return target;
}

async function copyMemoriesToSeat(options: {
  organizationId: unknown;
  fromSeatId: unknown;
  toSeatId: unknown;
  actor: StaffAssistantActor;
}) {
  const memories = await StaffAssistantMemory.find({
    organizationId: options.organizationId,
    seatId: options.fromSeatId,
    archived: false,
  }).lean();

  if (!memories.length) return [];
  const displayName = staffAssistantDisplayName(options.actor);
  const docs = memories.map((memory) => ({
    organizationId: options.organizationId,
    seatId: options.toSeatId,
    kind: memory.kind,
    title: memory.title,
    content: memory.content,
    tags: memory.tags || [],
    archived: false,
    source: 'cloned' as const,
    clonedFromMemoryId: memory._id,
    createdBy: options.actor._id,
    createdByDisplayName: memory.createdByDisplayName || displayName,
    updatedBy: options.actor._id,
    updatedByDisplayName: displayName,
  }));
  return StaffAssistantMemory.insertMany(docs);
}

async function cloneSeatRecord(options: {
  source: IStaffAssistantSeat;
  actor: StaffAssistantActor;
  targetCrmUserId?: mongoose.Types.ObjectId | null;
  status: StaffAssistantSeatStatus;
  name?: string;
}) {
  const actorId = actorIdOf(options.actor);
  const clone = await StaffAssistantSeat.create({
    organizationId: options.source.organizationId,
    crmUserId: options.targetCrmUserId ?? null,
    status: options.status,
    name: options.name || options.source.name,
    voice: options.source.voice,
    style: options.source.style,
    interactionMode: options.source.interactionMode,
    confirmRiskyWrites: true,
    handoffDefaults: options.source.handoffDefaults,
    roleLabel: options.source.roleLabel,
    department: options.source.department,
    ownerDisplayNameSnapshot: options.source.ownerDisplayNameSnapshot,
    createdBy: actorId,
    updatedBy: actorId,
  });
  await copyMemoriesToSeat({
    organizationId: options.source.organizationId,
    fromSeatId: options.source._id,
    toSeatId: clone._id,
    actor: options.actor,
  });
  return clone;
}

export async function adminTransferSeat(
  actor: StaffAssistantActor,
  seatId: string,
  input: { targetCrmUserId: string; keepSourceAsPlaybook?: boolean },
) {
  assertAdmin(actor);
  const seat = await loadOrgSeat(actor, seatId);
  const target = await loadEligibleTarget(actor, input.targetCrmUserId);

  if (seat.crmUserId && String(seat.crmUserId) === String(target._id) && seat.status === 'active') {
    throw new ApiError(409, 'That seat already belongs to the target user');
  }

  const conflict = await findActiveSeat(actor.organizationId, target._id);
  if (conflict && String(conflict._id) !== String(seat._id)) {
    throw new ApiError(
      409,
      'The target user already has an active staff assistant seat. Archive or transfer that seat first; existing target data is left unchanged.',
    );
  }

  if (input.keepSourceAsPlaybook) {
    await cloneSeatRecord({
      source: seat,
      actor,
      targetCrmUserId: null,
      status: 'playbook',
      name: `${seat.name} playbook`.slice(0, 40),
    });
  }

  seat.crmUserId = target._id as mongoose.Types.ObjectId;
  seat.status = 'active';
  seat.archivedAt = undefined;
  seat.archivedBy = undefined;
  seat.offboardedAt = undefined;
  seat.ownerDisplayNameSnapshot = staffAssistantDisplayName(target);
  seat.department = target.department || seat.department;
  seat.updatedBy = actorIdOf(actor);
  await seat.save();

  await writeStaffAssistantAudit({
    organizationId: actor.organizationId,
    seatId: seat._id,
    action: 'admin_transferred',
    actorCrmUserId: actor._id,
    actorDisplayName: staffAssistantDisplayName(actor),
    targetCrmUserId: target._id,
    details: { keepSourceAsPlaybook: Boolean(input.keepSourceAsPlaybook) },
  });

  return serializeSeat(seat);
}

export async function adminCloneSeat(
  actor: StaffAssistantActor,
  seatId: string,
  input: { targetCrmUserId?: string; asPlaybook?: boolean; name?: string },
) {
  assertAdmin(actor);
  const seat = await loadOrgSeat(actor, seatId);
  const asPlaybook = Boolean(input.asPlaybook) || !input.targetCrmUserId;

  if (!asPlaybook && input.targetCrmUserId) {
    const target = await loadEligibleTarget(actor, input.targetCrmUserId);
    const conflict = await findActiveSeat(actor.organizationId, target._id);
    if (conflict) {
      throw new ApiError(
        409,
        'The target user already has an active staff assistant seat. Archive or transfer that seat first; existing target data is left unchanged.',
      );
    }
    const clone = await cloneSeatRecord({
      source: seat,
      actor,
      targetCrmUserId: target._id as mongoose.Types.ObjectId,
      status: 'active',
      name: input.name,
    });
    await writeStaffAssistantAudit({
      organizationId: actor.organizationId,
      seatId: clone._id,
      action: 'admin_cloned',
      actorCrmUserId: actor._id,
      actorDisplayName: staffAssistantDisplayName(actor),
      targetCrmUserId: target._id,
      details: { sourceSeatId: String(seat._id), asPlaybook: false },
    });
    return serializeSeat(clone);
  }

  const clone = await cloneSeatRecord({
    source: seat,
    actor,
    targetCrmUserId: null,
    status: 'playbook',
    name: input.name,
  });
  await writeStaffAssistantAudit({
    organizationId: actor.organizationId,
    seatId: clone._id,
    action: 'admin_cloned',
    actorCrmUserId: actor._id,
    actorDisplayName: staffAssistantDisplayName(actor),
    details: { sourceSeatId: String(seat._id), asPlaybook: true },
  });
  return serializeSeat(clone);
}
