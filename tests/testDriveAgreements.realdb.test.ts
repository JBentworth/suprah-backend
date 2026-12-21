/**
 * Test drive agreements against Mongo. Storage is in-memory so license photos
 * never need R2 in this suite.
 */
const files = new Map<string, { buffer: Buffer; mime: string }>();

jest.mock('../src/utils/socketEmitter', () => ({
  emitToOrg: jest.fn(),
  emitToUser: jest.fn(),
  emitToCrmUser: jest.fn(),
  getSocketIO: () => null,
  streamLogToAdmins: jest.fn(),
}));
jest.mock('../src/services/unifiedPush.service', () => ({ __esModule: true, default: { sendToUser: jest.fn().mockResolvedValue({}) } }));
jest.mock('../src/services/testDriveAgreement/storage', () => ({
  putAgreementFile: async (_org: string, agreementId: string, file: { buffer: Buffer; originalname: string; mimetype: string }) => {
    const key = `test-drive-agreements/${agreementId}/${file.originalname}-${files.size}`;
    files.set(key, { buffer: file.buffer, mime: file.mimetype });
    return key;
  },
  getAgreementFileStream: async (key: string) => {
    const hit = files.get(key);
    if (!hit) return null;
    const { Readable } = require('stream');
    return { stream: Readable.from(hit.buffer), contentType: hit.mime };
  },
  getAgreementFileBuffer: async (key: string) => {
    const hit = files.get(key);
    if (!hit) throw new Error('missing');
    return hit.buffer;
  },
  deleteAgreementFile: async (key: string) => {
    files.delete(key);
  },
}));
jest.mock('../src/services/testDriveAgreement/pdf', () => ({
  TEST_DRIVE_AGREEMENT_TEXT: 'test',
  buildAgreementPdf: async () => Buffer.from('%PDF-1.4 test-drive'),
}));
jest.mock('../src/services/dealDesk/storage', () => ({
  putDealFile: async (_org: string, dealId: string, file: { buffer: Buffer; originalname: string; mimetype: string }) => {
    const key = `deal-desk/${dealId}/${file.originalname}-${files.size}`;
    files.set(key, { buffer: file.buffer, mime: file.mimetype });
    return key;
  },
  getDealFileStream: async (key: string) => {
    const hit = files.get(key);
    if (!hit) return null;
    const { Readable } = require('stream');
    return { stream: Readable.from(hit.buffer), contentType: hit.mime };
  },
  deleteDealFile: async (key: string) => {
    files.delete(key);
  },
}));

import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import Lead from '../src/models/lead.model';
import Vehicle from '../src/models/Vehicle.model';
import DealDeskDeal from '../src/models/DealDeskDeal.model';
import TestDriveAgreement from '../src/models/TestDriveAgreement.model';
import * as staff from '../src/controllers/testDriveAgreement.controller';
import * as pub from '../src/controllers/testDriveAgreementPublic.controller';
import { DealDeskSettings } from '../src/models/DealDeskSupport.model';
import { invalidateSettings } from '../src/services/dealDesk/access';
import { linkSignedAgreementsToDeal } from '../src/services/testDriveAgreement/dealDeskLink';

const orgId = new mongoose.Types.ObjectId();
const ORG = String(orgId);
const rep = { _id: new mongoose.Types.ObjectId(), fullName: 'Sam Sales', role: 'employee', email: 'sam@example.com' };

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use((req: any, _res, next) => {
  req.crmUser = rep;
  req.orgId = ORG;
  next();
});
app.post('/from-lead/:leadId', staff.startFromLead);
app.post('/from-deal/:dealId', staff.startFromDeal);
app.get('/agreements', staff.listAgreements);
app.get('/agreements/:id', staff.getAgreement);
app.post('/agreements/:id/vehicles', staff.addVehicle);
app.get('/agreements/:id/license', staff.getLicense);
app.get('/agreements/:id/pdf', staff.getPdf);
app.get('/deals/:id/test-drive-agreements', staff.listForDeal);
app.post('/deals/:id/test-drive-agreements/pull', staff.pullAgreementsOntoDeal);
app.get('/public/:token', pub.getPublicAgreement);
app.post('/public/:token/sign', pub.postPublicSign);
app.use((error: any, _req: any, res: any, _next: any) =>
  res.status(error.statusCode || 500).json({ message: error.message }));

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wAAAAD/2wBD/9k=', 'base64');

beforeAll(async () => {
  await DealDeskSettings.create({ organizationId: orgId });
  invalidateSettings(ORG);
  await Vehicle.deleteMany({ organizationId: ORG });
});

afterAll(async () => {
  if (mongoose.connection.readyState === 0) return;
  await Promise.all([
    Lead.deleteMany({ organizationId: orgId }),
    Vehicle.deleteMany({ organizationId: ORG }),
    DealDeskDeal.deleteMany({ organizationId: orgId }),
    TestDriveAgreement.deleteMany({ organizationId: orgId }),
    DealDeskSettings.deleteMany({ organizationId: orgId }),
  ]);
});

async function makeLead(extra: Record<string, unknown> = {}) {
  return Lead.create({
    organizationId: orgId,
    createdBy: new mongoose.Types.ObjectId(),
    firstName: 'Dana',
    lastName: 'Cole',
    email: 'dana.cole@example.com',
    phone: '+18015550142',
    source: 'Cars.com',
    channel: 'web',
    status: 'New',
    ...extra,
  });
}

function uniqueVin() {
  const n = `${Date.now()}${Math.floor(Math.random() * 1e6)}`.replace(/\D/g, '').slice(-8);
  return `1HGCM8263${n}`.slice(0, 17);
}

async function makeVehicle(extra: Record<string, unknown> = {}) {
  return Vehicle.create({
    vin: uniqueVin(),
    year: 2021,
    make: 'Toyota',
    modelName: 'Camry',
    stockNumber: `S${Date.now()}${Math.floor(Math.random() * 1000)}`,
    organizationId: ORG,
    ...extra,
  });
}

describe('test drive agreements', () => {
  test('starting from a lead attaches the inventory car from lead.vehicleId and prefills the customer', async () => {
    const vehicle = await makeVehicle({ stockNumber: 'CAM21' });
    const lead = await makeLead({
      vehicleId: vehicle._id,
      vehicle: { year: '2021', make: 'Toyota', model: 'Camry', vin: vehicle.vin, stock: 'CAM21' },
    });
    const created = await request(app).post(`/from-lead/${lead._id}`).send({});
    expect(created.status).toBe(201);
    expect(created.body.data.reused).toBe(false);
    expect(created.body.data.url).toMatch(/\/test-drive\//);
    expect(created.body.data.agreement.customer).toMatchObject({ firstName: 'Dana', lastName: 'Cole', phone: '+18015550142' });
    expect(created.body.data.agreement.vehicles[0]).toMatchObject({ stockNumber: 'CAM21', source: 'lead', vehicleId: String(vehicle._id) });
    expect(JSON.stringify(created.body)).not.toMatch(/license\.key|signatureDataUrl/);

    const again = await request(app).post(`/from-lead/${lead._id}`).send({});
    expect(again.status).toBe(200);
    expect(again.body.data.reused).toBe(true);
    expect(again.body.data.agreement.id).toBe(created.body.data.agreement.id);
  });

  test('the lead vehicle snapshot is used when inventory has no match', async () => {
    const lead = await makeLead({ vehicle: { year: '2018', make: 'Ford', model: 'Escape', stock: 'NOPE' } });
    const created = await request(app).post(`/from-lead/${lead._id}`).send({});
    expect(created.status).toBe(201);
    expect(created.body.data.agreement.vehicles[0]).toMatchObject({ year: '2018', make: 'Ford', model: 'Escape', stockNumber: 'NOPE', source: 'lead' });
  });

  test('a lead with no vehicle cannot start an agreement', async () => {
    const lead = await makeLead();
    const created = await request(app).post(`/from-lead/${lead._id}`).send({});
    expect(created.status).toBe(409);
  });

  test('customer uploads a license, signs, staff add a car without a new signature, and Deal Desk can pull the files', async () => {
    const vehicle = await makeVehicle({ stockNumber: 'TD100' });
    const extra = await makeVehicle({ stockNumber: 'TD200', modelName: 'Corolla' });
    const lead = await makeLead({
      vehicleId: vehicle._id,
      vehicle: { year: '2021', make: 'Toyota', model: 'Camry', vin: vehicle.vin, stock: 'TD100' },
    });
    const created = await request(app).post(`/from-lead/${lead._id}`).send({});
    const token = String(created.body.data.url).split('/test-drive/')[1];
    const id = created.body.data.agreement.id;

    const opened = await request(app).get(`/public/${token}`);
    expect(opened.status).toBe(200);
    expect(opened.body.data.needsLicense).toBe(true);
    expect(opened.body.data.customerFirstName).toBe('Dana');
    expect(opened.body.data.vehicles[0].stockNumber).toBe('TD100');

    const signTooSoon = await request(app).post(`/public/${token}/sign`).send({ signatureDataUrl: png });
    expect(signTooSoon.status).toBe(409);

    const stored = await TestDriveAgreement.findById(id);
    const { publicUploadLicense } = await import('../src/services/testDriveAgreement/service');
    await publicUploadLicense(token, { buffer: jpeg, originalname: 'license.jpg', mimetype: 'image/jpeg', size: jpeg.length });

    const signed = await request(app).post(`/public/${token}/sign`).send({ signatureDataUrl: png });
    expect(signed.status).toBe(200);
    expect(signed.body.data.signed).toBe(true);
    expect(signed.body.data.licenseReceived).toBe(true);

    const license = await request(app).get(`/agreements/${id}/license`);
    expect(license.status).toBe(200);
    expect(license.headers['cache-control']).toMatch(/no-store/);

    const pdf = await request(app).get(`/agreements/${id}/pdf`);
    expect(pdf.status).toBe(200);

    const added = await request(app).post(`/agreements/${id}/vehicles`).send({ vehicleId: extra._id });
    expect(added.status).toBe(200);
    expect(added.body.data.agreement.vehicles).toHaveLength(2);
    expect(added.body.data.agreement.vehicles[1]).toMatchObject({ stockNumber: 'TD200', source: 'added' });
    expect(added.body.data.agreement.vehicles[1].addedAt).toBeTruthy();
    expect(added.body.data.licenseCheck.required).toBe(false);
    expect(added.body.data.agreement.status).toBe('signed');

    const deal = await DealDeskDeal.create({
      organizationId: orgId,
      dealNumber: 9001,
      source: 'crm',
      stage: 'draft',
      salesperson: { id: rep._id, name: rep.fullName },
      createdBy: { id: rep._id, name: rep.fullName },
      customer: { firstName: 'Dana', lastName: 'Cole', leadId: lead._id, phone: '+18015550142' },
      vehicle: { year: 2021, make: 'Toyota', model: 'Camry', stockNumber: 'TD100' },
    });
    await linkSignedAgreementsToDeal(deal, { id: String(rep._id), name: rep.fullName });
    const dealId = String(deal._id);
    const listed = await request(app).get(`/deals/${dealId}/test-drive-agreements`);
    expect(listed.status).toBe(200);
    expect(listed.body.data.agreements[0].id).toBe(id);

    const pulled = await request(app).post(`/deals/${dealId}/test-drive-agreements/pull`);
    expect(pulled.status).toBe(200);
    const savedDeal: any = await DealDeskDeal.findById(dealId);
    const kinds = (savedDeal.documents || []).map((doc: any) => doc.kind);
    expect(kinds).toEqual(expect.arrayContaining(['drivers_license', 'other']));
    expect(stored).toBeTruthy();
  });
});
