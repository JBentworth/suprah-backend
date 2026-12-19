/**
 * Admin overrides for DealersCloud ids that Suprah cannot know on its own.
 * Suprah user → DC employee, lender name → LienHolderID, and the other lists.
 */
import mongoose, { Schema, Document, Types } from 'mongoose';

export interface IDealersCloudPushMap extends Document {
  organizationId: Types.ObjectId;
  employees: { suprahUserId: string; dcEmployeeId: number; name?: string }[];
  lienHolders: { lenderName: string; lienHolderId: number }[];
  leadSources: { source: string; leadSourceId: number }[];
  stages: { stage: string; dealStatusId: number }[];
  prospectStatusId?: number;
  housing?: { own?: number; rent?: number; family?: number; other?: number };
  typeOfDeal?: { cash?: number; finance?: number; purchase_contract?: number };
  feeCategories?: { key: string; feeCategoryId: number; description?: string }[];
  taxCategoryId?: number;
  afterMarketTypeId?: number;
  noteObjectTypeId?: number;
  customerTypeId?: number;
  financeFrequencyMonthly?: number;
  paymentMode?: Record<string, number>;
  employeeTypes?: number[];
}

const DealersCloudPushMapSchema = new Schema<IDealersCloudPushMap>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true, unique: true, index: true },
    employees: { type: [{ suprahUserId: String, dcEmployeeId: Number, name: String, _id: false }], default: [] },
    lienHolders: { type: [{ lenderName: String, lienHolderId: Number, _id: false }], default: [] },
    leadSources: { type: [{ source: String, leadSourceId: Number, _id: false }], default: [] },
    stages: { type: [{ stage: String, dealStatusId: Number, _id: false }], default: [] },
    prospectStatusId: Number,
    housing: { type: new Schema({ own: Number, rent: Number, family: Number, other: Number }, { _id: false }), default: undefined },
    typeOfDeal: { type: new Schema({ cash: Number, finance: Number, purchase_contract: Number }, { _id: false }), default: undefined },
    feeCategories: { type: [{ key: String, feeCategoryId: Number, description: String, _id: false }], default: undefined },
    taxCategoryId: Number,
    afterMarketTypeId: Number,
    noteObjectTypeId: Number,
    customerTypeId: Number,
    financeFrequencyMonthly: Number,
    paymentMode: Schema.Types.Mixed,
    employeeTypes: { type: [Number], default: undefined },
  },
  { timestamps: true, collection: 'dealerscloud_push_maps' },
);

export const DealersCloudPushMap =
  (mongoose.models.DealersCloudPushMap as mongoose.Model<IDealersCloudPushMap>) ||
  mongoose.model<IDealersCloudPushMap>('DealersCloudPushMap', DealersCloudPushMapSchema);
