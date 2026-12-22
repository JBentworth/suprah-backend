import {
  hasVehicleIdentity,
  leadSnapshotAgreesWithInventory,
  sameAgreementVehicle,
  snapshotFromDealVehicle,
  snapshotFromInventory,
  snapshotFromLeadVehicle,
  vehicleLabel,
  vinOf,
} from '../../src/services/testDriveAgreement/vehicle';
import { parseSignatureDataUrl } from '../../src/services/testDriveAgreement/signature';
import { publicAgreementDto, staffAgreementDto } from '../../src/services/testDriveAgreement/serialize';

describe('test drive vehicle snapshots', () => {
  test('reads the lead vehicle snapshot the way leads store it', () => {
    expect(snapshotFromLeadVehicle({ year: '2021', make: 'Toyota', model: 'Camry', stock: 'A100', vin: '1HGCM82633A004352', odometer: '32,100' })).toEqual({
      year: '2021',
      make: 'Toyota',
      model: 'Camry',
      vin: '1HGCM82633A004352',
      stockNumber: 'A100',
      mileage: 32100,
    });
  });

  test('inventory uses modelName and stockNumber', () => {
    expect(snapshotFromInventory({ _id: 'veh1', year: 2022, make: 'Honda', modelName: 'Civic', stockNumber: 'H22', vin: '2HGFC2F59KH000001', exteriorColor: 'Blue', mileage: 12 })).toMatchObject({
      vehicleId: 'veh1',
      model: 'Civic',
      stockNumber: 'H22',
      color: 'Blue',
    });
  });

  test('a lead VIN that disagrees with the linked inventory unit is not treated as the same car', () => {
    expect(leadSnapshotAgreesWithInventory({ vin: '1HGCM82633A004352' }, { vin: '2HGFC2F59KH000001' })).toBe(false);
    expect(leadSnapshotAgreesWithInventory({ stock: 'A100' }, { stockNumber: 'a100' })).toBe(true);
    expect(leadSnapshotAgreesWithInventory({}, { vin: '2HGFC2F59KH000001' })).toBe(true);
  });

  test('duplicate added cars match on VIN or stock', () => {
    expect(sameAgreementVehicle({ vin: '1HGCM82633A004352' }, { vin: '1HGCM82633A004352', stockNumber: 'X' })).toBe(true);
    expect(sameAgreementVehicle({ stockNumber: 'A100' }, { stockNumber: 'a100' })).toBe(true);
    expect(sameAgreementVehicle({ stockNumber: 'A100' }, { stockNumber: 'B200' })).toBe(false);
  });

  test('year/make/model is enough identity when inventory has no match', () => {
    expect(hasVehicleIdentity(snapshotFromLeadVehicle({ year: '2019', make: 'Ford', model: 'F-150' }))).toBe(true);
    expect(hasVehicleIdentity(snapshotFromLeadVehicle({}))).toBe(false);
    expect(hasVehicleIdentity(snapshotFromDealVehicle({ stockNumber: 'Z9' }))).toBe(true);
  });

  test('VIN helper requires 17 characters', () => {
    expect(vinOf('1HGCM82633A004352')).toBe('1HGCM82633A004352');
    expect(vinOf('SHORT')).toBeUndefined();
  });

  test('vehicle label includes stock', () => {
    expect(vehicleLabel({ year: '2021', make: 'Toyota', model: 'Camry', stockNumber: 'A100' })).toBe('2021 Toyota Camry #A100');
  });
});

describe('test drive signature and payloads', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  test('accepts a PNG signature and rejects empty or non-image data', () => {
    expect(parseSignatureDataUrl(png)).toBe(png);
    expect(() => parseSignatureDataUrl('')).toThrow(/signature/i);
    expect(() => parseSignatureDataUrl('not-a-signature')).toThrow(/couldn't be read|signature/i);
  });

  test('staff payload never includes the license storage key or signature image', () => {
    const dto = staffAgreementDto({
      _id: 'a1',
      status: 'signed',
      customer: { firstName: 'Dana', lastName: 'Cole' },
      vehicles: [{ year: '2021', make: 'Toyota', model: 'Camry', stockNumber: 'A100', source: 'lead', addedAt: new Date() }],
      license: { key: 'secret-key', name: 'id.jpg', mime: 'image/jpeg', size: 10, uploadedAt: new Date() },
      signatureDataUrl: png,
      pdfKey: 'pdf-key',
      link: { expiresAt: new Date(Date.now() + 10000) },
    });
    expect(JSON.stringify(dto)).not.toContain('secret-key');
    expect(JSON.stringify(dto)).not.toContain('pdf-key');
    expect(JSON.stringify(dto)).not.toContain(png);
    expect(dto.license?.attached).toBe(true);
    expect(dto.license?.url).toContain('/license');
    expect(dto.signature?.url).toContain('/signature');
    expect(dto.status).toBe('signed');
  });

  test('unsigned agreements report awaiting_signature, and an expired link reports expired', () => {
    expect(staffAgreementDto({ _id: 'a2', status: 'awaiting_signature', customer: {}, vehicles: [], link: { expiresAt: new Date(Date.now() + 60_000) } }).status).toBe('awaiting_signature');
    expect(staffAgreementDto({ _id: 'a3', status: 'awaiting_signature', customer: {}, vehicles: [], link: { expiresAt: new Date(Date.now() - 1000) } }).status).toBe('expired');
  });

  test('public payload uses dealershipName and licenseAttached', () => {
    const dto = publicAgreementDto({
      status: 'awaiting_signature',
      customer: { firstName: 'Dana', lastName: 'Cole', phone: '8015550142' },
      vehicles: [{ _id: 'v1', year: '2021', make: 'Toyota', model: 'Camry', stockNumber: 'A100', addedAt: new Date() }],
      license: { uploadedAt: new Date() },
    }, 'Action Auto');
    expect(dto.dealershipName).toBe('Action Auto');
    expect(dto.licenseAttached).toBe(true);
    expect(dto.status).toBe('awaiting_signature');
    expect(dto).not.toHaveProperty('customerPhone');
    expect(JSON.stringify(dto)).not.toContain('8015550142');
    expect(JSON.stringify(dto)).not.toContain('signingToken');
  });
});
