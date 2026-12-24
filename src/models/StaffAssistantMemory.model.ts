import mongoose, { Document, Schema } from 'mongoose';

export type StaffAssistantMemoryKind =
  | 'process'
  | 'workflow'
  | 'preference'
  | 'note'
  | 'playbook_rule';

export type StaffAssistantMemorySource = 'user' | 'admin' | 'cloned' | 'imported';

export interface IStaffAssistantMemory extends Document {
  organizationId: mongoose.Types.ObjectId;
  seatId: mongoose.Types.ObjectId;
  kind: StaffAssistantMemoryKind;
  title: string;
  content: string;
  tags: string[];
  archived: boolean;
  source: StaffAssistantMemorySource;
  clonedFromMemoryId?: mongoose.Types.ObjectId;
  createdBy?: mongoose.Types.ObjectId | null;
  createdByDisplayName: string;
  updatedBy?: mongoose.Types.ObjectId | null;
  updatedByDisplayName: string;
  createdAt: Date;
  updatedAt: Date;
}

const StaffAssistantMemorySchema = new Schema<IStaffAssistantMemory>(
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
    kind: {
      type: String,
      enum: ['process', 'workflow', 'preference', 'note', 'playbook_rule'],
      required: true,
    },
    title: { type: String, required: true, trim: true, minlength: 1, maxlength: 120 },
    content: { type: String, required: true, trim: true, minlength: 1, maxlength: 4000 },
    tags: {
      type: [{ type: String, trim: true, maxlength: 40 }],
      default: [],
    },
    archived: { type: Boolean, default: false, index: true },
    source: {
      type: String,
      enum: ['user', 'admin', 'cloned', 'imported'],
      default: 'user',
      required: true,
    },
    clonedFromMemoryId: { type: Schema.Types.ObjectId, ref: 'StaffAssistantMemory' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'CrmUser', default: null },
    createdByDisplayName: { type: String, required: true, trim: true, maxlength: 160 },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'CrmUser', default: null },
    updatedByDisplayName: { type: String, required: true, trim: true, maxlength: 160 },
  },
  { timestamps: true },
);

StaffAssistantMemorySchema.index({ organizationId: 1, seatId: 1, archived: 1, updatedAt: -1 });
StaffAssistantMemorySchema.index({ organizationId: 1, createdBy: 1 });

const StaffAssistantMemory = mongoose.model<IStaffAssistantMemory>(
  'StaffAssistantMemory',
  StaffAssistantMemorySchema,
);

export default StaffAssistantMemory;
