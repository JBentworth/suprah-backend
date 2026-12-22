import mongoose, { Document, Schema, Types } from 'mongoose';

export const TEST_DRIVE_AGREEMENT_STATUSES = ['awaiting_signature', 'signed', 'cancelled'] as const;
export type TestDriveAgreementStatus = (typeof TEST_DRIVE_AGREEMENT_STATUSES)[number];

export const TEST_DRIVE_VEHICLE_SOURCES = ['lead', 'deal', 'staff', 'added'] as const;
export type TestDriveVehicleSource = (typeof TEST_DRIVE_VEHICLE_SOURCES)[number];

export interface ITestDrivePersonRef {
  id?: Types.ObjectId;
  name?: string;
}

export interface ITestDriveVehicle {
  _id: Types.ObjectId;
  vehicleId?: Types.ObjectId;
  year?: string;
  make?: string;
  model?: string;
  trim?: string;
  vin?: string;
  stockNumber?: string;
  color?: string;
  mileage?: number;
  photoUrl?: string;
  source: TestDriveVehicleSource;
  addedAt: Date;
  addedBy?: ITestDrivePersonRef;
}

export interface ITestDriveLicense {
  key: string;
  name: string;
  mime: string;
  size: number;
  uploadedAt: Date;
}

export interface ITestDriveLink {
  tokenHash?: string;
  tokenEncrypted?: string;
  expiresAt?: Date;
  revokedAt?: Date | null;
  createdAt?: Date;
  lastTextedAt?: Date;
}

export interface ITestDriveDealAttachments {
  licenseDocId?: Types.ObjectId;
  agreementDocId?: Types.ObjectId;
  attachedAt?: Date;
}

export interface ITestDriveAgreement extends Document {
  organizationId: Types.ObjectId;
  leadId?: Types.ObjectId;
  dealId?: Types.ObjectId;
  status: TestDriveAgreementStatus;
  customer: {
    firstName?: string;
    lastName?: string;
    email?: string;
    phone?: string;
  };
  vehicles: Types.DocumentArray<ITestDriveVehicle>;
  license?: ITestDriveLicense;
  signatureDataUrl?: string;
  signerName?: string;
  signedAt?: Date;
  pdfKey?: string;
  link?: ITestDriveLink;
  dealAttachments?: ITestDriveDealAttachments;
  createdBy?: ITestDrivePersonRef;
  cancelledAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const PersonRef = new Schema<ITestDrivePersonRef>(
  { id: Schema.Types.ObjectId, name: String },
  { _id: false },
);

const VehicleSchema = new Schema<ITestDriveVehicle>(
  {
    vehicleId: Schema.Types.ObjectId,
    year: { type: String, trim: true },
    make: { type: String, trim: true },
    model: { type: String, trim: true },
    trim: { type: String, trim: true },
    vin: { type: String, trim: true },
    stockNumber: { type: String, trim: true },
    color: { type: String, trim: true },
    mileage: Number,
    photoUrl: { type: String, trim: true },
    source: { type: String, enum: TEST_DRIVE_VEHICLE_SOURCES, required: true },
    addedAt: { type: Date, default: Date.now },
    addedBy: PersonRef,
  },
  { _id: true },
);

const TestDriveAgreementSchema = new Schema<ITestDriveAgreement>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true, index: true },
    leadId: { type: Schema.Types.ObjectId, index: true },
    dealId: { type: Schema.Types.ObjectId, index: true },
    status: { type: String, enum: TEST_DRIVE_AGREEMENT_STATUSES, default: 'awaiting_signature', index: true },
    customer: {
      firstName: { type: String, trim: true },
      lastName: { type: String, trim: true },
      email: { type: String, trim: true },
      phone: { type: String, trim: true },
    },
    vehicles: { type: [VehicleSchema], default: [] },
    license: {
      key: { type: String, select: false },
      name: String,
      mime: String,
      size: Number,
      uploadedAt: Date,
    },
    signatureDataUrl: { type: String, maxlength: 200_000, select: false },
    signerName: { type: String, trim: true },
    signedAt: Date,
    pdfKey: { type: String, select: false },
    link: {
      tokenHash: { type: String, select: false },
      tokenEncrypted: { type: String, select: false },
      expiresAt: Date,
      revokedAt: Date,
      createdAt: Date,
      lastTextedAt: Date,
    },
    dealAttachments: {
      licenseDocId: Schema.Types.ObjectId,
      agreementDocId: Schema.Types.ObjectId,
      attachedAt: Date,
    },
    createdBy: PersonRef,
    cancelledAt: Date,
  },
  { timestamps: true, collection: 'test_drive_agreements' },
);

TestDriveAgreementSchema.index({ organizationId: 1, leadId: 1, createdAt: -1 });
TestDriveAgreementSchema.index({ organizationId: 1, dealId: 1, createdAt: -1 });
TestDriveAgreementSchema.index({ 'link.tokenHash': 1 }, { sparse: true, name: 'test_drive_link_token' });

export default mongoose.model<ITestDriveAgreement>('TestDriveAgreement', TestDriveAgreementSchema);
