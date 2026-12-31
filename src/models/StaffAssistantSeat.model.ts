import mongoose, { Document, Schema } from 'mongoose';

export type StaffAssistantSeatStatus = 'active' | 'archived' | 'playbook';
export type StaffAssistantStyle = 'concise' | 'warm' | 'direct';
export type StaffAssistantInteractionMode = 'push_to_talk' | 'hands_free_opt_in' | 'text_only';
export type StaffAssistantPartialDayRule = 'hours_only' | 'full_day';

export interface IStaffAssistantVoice {
  provider: 'browser';
  voiceURI?: string;
  voiceName?: string;
  lang?: string;
  rate: number;
  pitch: number;
}

export interface IStaffAssistantHandoffDefaults {
  defaultCoverageUserId?: mongoose.Types.ObjectId;
  partialDayRule: StaffAssistantPartialDayRule;
}

export interface IStaffAssistantSeat extends Document {
  organizationId: mongoose.Types.ObjectId;
  crmUserId?: mongoose.Types.ObjectId | null;
  status: StaffAssistantSeatStatus;
  name: string;
  voice: IStaffAssistantVoice;
  style: StaffAssistantStyle;
  interactionMode: StaffAssistantInteractionMode;
  confirmRiskyWrites: true;
  handoffDefaults: IStaffAssistantHandoffDefaults;
  roleLabel?: string;
  department?: string;
  offboardedAt?: Date;
  archivedAt?: Date;
  archivedBy?: mongoose.Types.ObjectId;
  ownerDisplayNameSnapshot?: string;
  createdBy: mongoose.Types.ObjectId;
  updatedBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const VoiceSchema = new Schema<IStaffAssistantVoice>(
  {
    provider: { type: String, enum: ['browser'], default: 'browser', required: true },
    voiceURI: { type: String, trim: true, maxlength: 300 },
    voiceName: { type: String, trim: true, maxlength: 120 },
    lang: { type: String, trim: true, maxlength: 32 },
    rate: { type: Number, default: 1, min: 0.5, max: 2 },
    pitch: { type: Number, default: 1, min: 0, max: 2 },
  },
  { _id: false },
);

const HandoffDefaultsSchema = new Schema<IStaffAssistantHandoffDefaults>(
  {
    defaultCoverageUserId: { type: Schema.Types.ObjectId, ref: 'CrmUser' },
    partialDayRule: {
      type: String,
      enum: ['hours_only', 'full_day'],
      default: 'hours_only',
      required: true,
    },
  },
  { _id: false },
);

const StaffAssistantSeatSchema = new Schema<IStaffAssistantSeat>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    crmUserId: {
      type: Schema.Types.ObjectId,
      ref: 'CrmUser',
      default: null,
    },
    status: {
      type: String,
      enum: ['active', 'archived', 'playbook'],
      default: 'active',
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 40,
    },
    voice: { type: VoiceSchema, default: () => ({ provider: 'browser', rate: 1, pitch: 1 }) },
    style: {
      type: String,
      enum: ['concise', 'warm', 'direct'],
      default: 'warm',
      required: true,
    },
    interactionMode: {
      type: String,
      enum: ['push_to_talk', 'hands_free_opt_in', 'text_only'],
      default: 'push_to_talk',
      required: true,
    },
    confirmRiskyWrites: {
      type: Boolean,
      default: true,
      required: true,
    },
    handoffDefaults: {
      type: HandoffDefaultsSchema,
      default: () => ({ partialDayRule: 'hours_only' }),
    },
    roleLabel: { type: String, trim: true, maxlength: 80 },
    department: { type: String, trim: true, maxlength: 80, index: true },
    offboardedAt: { type: Date },
    archivedAt: { type: Date },
    archivedBy: { type: Schema.Types.ObjectId, ref: 'CrmUser' },
    ownerDisplayNameSnapshot: { type: String, trim: true, maxlength: 160 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'CrmUser', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'CrmUser', required: true },
  },
  { timestamps: true },
);

StaffAssistantSeatSchema.index({ organizationId: 1, status: 1, department: 1 });
StaffAssistantSeatSchema.index({ organizationId: 1, crmUserId: 1, status: 1 });
StaffAssistantSeatSchema.index(
  { organizationId: 1, crmUserId: 1 },
  {
    unique: true,
    name: 'staff_assistant_seat_active_owner',
    partialFilterExpression: {
      status: 'active',
      crmUserId: { $exists: true, $type: 'objectId' },
    },
  },
);

StaffAssistantSeatSchema.pre('validate', function lockRiskyWrites(next) {
  this.confirmRiskyWrites = true;
  next();
});

StaffAssistantSeatSchema.pre('save', function lockRiskyWritesOnSave(next) {
  this.confirmRiskyWrites = true;
  next();
});

const StaffAssistantSeat = mongoose.model<IStaffAssistantSeat>(
  'StaffAssistantSeat',
  StaffAssistantSeatSchema,
);

export default StaffAssistantSeat;
