import mongoose from 'mongoose';
import StaffAssistantAuditLog, {
  type StaffAssistantAuditAction,
} from '../../models/StaffAssistantAuditLog.model';

export async function writeStaffAssistantAudit(entry: {
  organizationId: unknown;
  seatId: unknown;
  action: StaffAssistantAuditAction;
  actorCrmUserId?: unknown;
  actorDisplayName: string;
  targetCrmUserId?: unknown;
  details?: Record<string, unknown>;
}): Promise<void> {
  await StaffAssistantAuditLog.create({
    organizationId: entry.organizationId,
    seatId: entry.seatId,
    action: entry.action,
    actorCrmUserId: entry.actorCrmUserId || null,
    actorDisplayName: entry.actorDisplayName,
    targetCrmUserId: entry.targetCrmUserId || null,
    details: entry.details || {},
  });
}

export function asObjectId(value: unknown): mongoose.Types.ObjectId | null {
  const id = String(value ?? '');
  return mongoose.isValidObjectId(id) ? new mongoose.Types.ObjectId(id) : null;
}
