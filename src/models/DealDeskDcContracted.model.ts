/**
 * Local snapshots of DealersCloud deals that already show as Contracted.
 *
 * Suprah does not call DealersCloud. A later read-only import can write rows
 * here; the Deal Desk then flags matching Draft and open deals. Nothing in
 * this collection changes a deal's stage.
 */
import mongoose, { Schema, Document, Types } from 'mongoose';

export interface IDealDeskDcContracted extends Document {
  organizationId: Types.ObjectId;
  dcDealNumber: number;
  status: 'Contracted';
  lender?: string | null;
  vin?: string | null;
  customerFirstName?: string | null;
  customerLastName?: string | null;
  customerPhone?: string | null;
  customerEmail?: string | null;
  contractedAt?: Date | null;
  source?: string | null;
  updatedAt: Date;
  createdAt: Date;
}

const DealDeskDcContractedSchema = new Schema<IDealDeskDcContracted>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true, index: true },
    dcDealNumber: { type: Number, required: true },
    status: { type: String, enum: ['Contracted'], default: 'Contracted' },
    lender: { type: String, trim: true, maxlength: 120, default: null },
    vin: { type: String, trim: true, uppercase: true, maxlength: 32, default: null },
    customerFirstName: { type: String, trim: true, maxlength: 80, default: null },
    customerLastName: { type: String, trim: true, maxlength: 80, default: null },
    customerPhone: { type: String, trim: true, maxlength: 32, default: null },
    customerEmail: { type: String, trim: true, lowercase: true, maxlength: 160, default: null },
    contractedAt: { type: Date, default: null },
    source: { type: String, trim: true, maxlength: 40, default: 'import' },
  },
  { timestamps: true, collection: 'dealdesk_dc_contracted' },
);

DealDeskDcContractedSchema.index({ organizationId: 1, dcDealNumber: 1 }, { unique: true, name: 'org_dc_deal_number' });
DealDeskDcContractedSchema.index({ organizationId: 1, vin: 1 }, { name: 'org_dc_contracted_vin' });
DealDeskDcContractedSchema.index(
  { organizationId: 1, customerLastName: 1, customerPhone: 1 },
  { name: 'org_dc_contracted_customer_phone' },
);

export default (mongoose.models.DealDeskDcContracted as mongoose.Model<IDealDeskDcContracted>) ||
  mongoose.model<IDealDeskDcContracted>('DealDeskDcContracted', DealDeskDcContractedSchema);
