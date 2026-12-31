/**
 * Offboarding and hard-delete hooks for staff-assistant seats.
 * Knowledge stays with the organization. Missing seats never block HR actions.
 *
 * Undo-offboard leaves the seat archived so an admin can inspect or transfer
 * it before the returning employee starts a new seat.
 */
import StaffAssistantSeat from '../../models/StaffAssistantSeat.model';
import StaffAssistantMemory from '../../models/StaffAssistantMemory.model';
import { staffAssistantDisplayName } from './displayName';
import { writeStaffAssistantAudit } from './audit';

export async function archiveStaffAssistantSeatOnOffboard(options: {
  organizationId: unknown;
  crmUserId: unknown;
  ownerDisplayName: string;
  actorCrmUserId?: unknown;
  actorDisplayName: string;
}): Promise<void> {
  try {
    const seat = await StaffAssistantSeat.findOne({
      organizationId: options.organizationId,
      crmUserId: options.crmUserId,
      status: 'active',
    });
    if (!seat) return;

    seat.status = 'archived';
    seat.offboardedAt = new Date();
    seat.archivedAt = seat.offboardedAt;
    seat.archivedBy = options.actorCrmUserId as any;
    seat.ownerDisplayNameSnapshot = options.ownerDisplayName || seat.ownerDisplayNameSnapshot;
    if (options.actorCrmUserId) seat.updatedBy = options.actorCrmUserId as any;
    await seat.save();

    await writeStaffAssistantAudit({
      organizationId: options.organizationId,
      seatId: seat._id,
      action: 'offboard_archived',
      actorCrmUserId: options.actorCrmUserId,
      actorDisplayName: options.actorDisplayName,
      targetCrmUserId: options.crmUserId,
    });
  } catch (error) {
    console.error('[StaffAssistant] Offboard archive skipped:', (error as Error)?.message);
  }
}

export async function detachStaffAssistantSeatOnUserDelete(options: {
  organizationId: unknown;
  crmUserId: unknown;
  ownerDisplayName: string;
  actorCrmUserId?: unknown;
  actorDisplayName: string;
}): Promise<void> {
  try {
    const seats = await StaffAssistantSeat.find({
      organizationId: options.organizationId,
      crmUserId: options.crmUserId,
    });
    if (!seats.length) {
      await StaffAssistantMemory.updateMany(
        { organizationId: options.organizationId, createdBy: options.crmUserId },
        {
          $set: {
            createdBy: null,
            createdByDisplayName: options.ownerDisplayName,
          },
        },
      );
      return;
    }

    for (const seat of seats) {
      const snapshot = options.ownerDisplayName || seat.ownerDisplayNameSnapshot || 'Unknown staff';
      seat.status = seat.status === 'playbook' ? 'playbook' : 'archived';
      seat.crmUserId = null;
      seat.archivedAt = seat.archivedAt || new Date();
      seat.ownerDisplayNameSnapshot = snapshot;
      if (options.actorCrmUserId) seat.updatedBy = options.actorCrmUserId as any;
      await seat.save();

      await StaffAssistantMemory.updateMany(
        { organizationId: options.organizationId, seatId: seat._id },
        [
          {
            $set: {
              createdByDisplayName: {
                $cond: [
                  { $or: [{ $eq: ['$createdByDisplayName', null] }, { $eq: ['$createdByDisplayName', ''] }] },
                  snapshot,
                  '$createdByDisplayName',
                ],
              },
              updatedByDisplayName: {
                $cond: [
                  { $or: [{ $eq: ['$updatedByDisplayName', null] }, { $eq: ['$updatedByDisplayName', ''] }] },
                  snapshot,
                  '$updatedByDisplayName',
                ],
              },
            },
          },
        ],
      );

      await StaffAssistantMemory.updateMany(
        { organizationId: options.organizationId, seatId: seat._id, createdBy: options.crmUserId },
        { $set: { createdBy: null, createdByDisplayName: snapshot } },
      );
      await StaffAssistantMemory.updateMany(
        { organizationId: options.organizationId, seatId: seat._id, updatedBy: options.crmUserId },
        { $set: { updatedBy: null } },
      );

      await writeStaffAssistantAudit({
        organizationId: options.organizationId,
        seatId: seat._id,
        action: 'user_delete_detached',
        actorCrmUserId: options.actorCrmUserId,
        actorDisplayName: options.actorDisplayName,
        targetCrmUserId: options.crmUserId,
        details: { ownerDisplayNameSnapshot: snapshot },
      });
    }
  } catch (error) {
    console.error('[StaffAssistant] User-delete detach skipped:', (error as Error)?.message);
  }
}

export function ownerNameForStaffAssistant(user: {
  fullName?: string | null;
  username?: string | null;
  email?: string | null;
}): string {
  return staffAssistantDisplayName(user);
}
