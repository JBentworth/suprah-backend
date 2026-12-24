import mongoose, { Document, Schema } from 'mongoose';
import { makeAppendOnly } from '../utils/appendOnlySchema';

export const STAFF_ASSISTANT_AUDIT_ACTIONS = [
  'seat_created',
  'seat_updated',
  'memory_created',
  'memory_updated',
  'memory_archived',
  'admin_archived',
  'admin_transferred',
  'admin_cloned',
  'offboard_archived',
  'user_delete_detached',
] as const;

export type StaffAssistantAuditAction = (typeof STAFF_ASSISTANT_AUDIT_ACTIONS)[number];

export interface IStaffAssistantAuditLog extends Document {
  organizationId: mongoose.Types.ObjectId;
  seatId: mongoose.Types.ObjectId;
  action: StaffAssistantAuditAction;
  actorCrmUserId?: mongoose.Types.ObjectId | null;
  actorDisplayName: string;
  targetCrmUserId?: mongoose.Types.ObjectId | null;
  details?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const StaffAssistantAuditLogSchema = new Schema<IStaffAssistantAuditLog>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    seatId: {
      type: Schema.Types.ObjectId,
      ref: 'StaffAssistantSeat',
      required: true,
      index: true,
    },
    action: {
      type: String,
      enum: STAFF_ASSISTANT_AUDIT_ACTIONS,
      required: true,
    },
    actorCrmUserId: { type: Schema.Types.ObjectId, ref: 'CrmUser', default: null },
    actorDisplayName: { type: String, required: true, trim: true, maxlength: 160 },
    targetCrmUserId: { type: Schema.Types.ObjectId, ref: 'CrmUser', default: null },
    details: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true },
);

StaffAssistantAuditLogSchema.index({ organizationId: 1, seatId: 1, createdAt: -1 });
StaffAssistantAuditLogSchema.index({ organizationId: 1, createdAt: -1 });
makeAppendOnly(StaffAssistantAuditLogSchema, 'StaffAssistantAuditLog');

const StaffAssistantAuditLog = mongoose.model<IStaffAssistantAuditLog>(
  'StaffAssistantAuditLog',
  StaffAssistantAuditLogSchema,
);

export default StaffAssistantAuditLog;
