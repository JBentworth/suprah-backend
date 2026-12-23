/**
 * DealersCloud Contracted alert matching. Pure — no Mongo, no DealersCloud calls.
 */
import { toDealDetail, toDealSummary } from '../../src/services/dealDesk/serialize';
import {
  dealQualifiesForDcContractedAlert,
  matchDcContractedAlert,
  type DcContractedSnapshot,
} from '../../src/services/dealDesk/dcContractedAlert';

const contracted: DcContractedSnapshot = {
  dcDealNumber: 919438,
  status: 'Contracted',
  lender: 'MACU',
  vin: '1HGCM82633A004352',
  customerFirstName: 'Alex',
  customerLastName: 'Zickella',
  customerPhone: '8015550191',
  customerEmail: 'alex.z@example.com',
  contractedAt: '2026-12-21T18:00:00.000Z',
};

const draft = {
  _id: 'deal-381',
  dealNumber: 381,
  stage: 'structured',
  customer: { firstName: 'Alex', lastName: 'Zickella', phone: '+18015550191', email: 'alex.z@example.com' },
  vehicle: { vin: '1HGCM82633A004352', stockNumber: 'H1', year: 2020, make: 'Honda', model: 'Civic' },
  fourSquare: { purchaseType: 'cash', salePrice: 18000 },
  documents: [],
};

describe('DealersCloud contracted matching', () => {
  test('flags a draft or open deal when the VIN is contracted in DC', () => {
    const alert = matchDcContractedAlert(draft, [contracted]);
    expect(alert).toMatchObject({
      contracted: true,
      dcDealNumber: 919438,
      lender: 'MACU',
      matchedBy: 'vin',
      status: 'Contracted',
    });
    expect(alert?.message).toMatch(/DealersCloud #919438 is Contracted with MACU/);
  });

  test('flags on customer name plus phone when the VIN is missing', () => {
    const noVin = { ...draft, vehicle: { stockNumber: 'H1' } };
    const alert = matchDcContractedAlert(noVin, [{ ...contracted, vin: null }]);
    expect(alert?.matchedBy).toBe('customer');
    expect(alert?.dcDealNumber).toBe(919438);
    expect(alert?.lender).toBe('MACU');
  });

  test('flags on customer name plus email when the phone does not match', () => {
    const emailOnly = {
      ...draft,
      vehicle: {},
      customer: { firstName: 'Alex', lastName: 'Zickella', email: 'Alex.Z@example.com' },
    };
    expect(matchDcContractedAlert(emailOnly, [{ ...contracted, vin: null, customerPhone: '8015550000' }])?.matchedBy).toBe('customer');
  });

  test('does not flag on name alone', () => {
    const nameOnly = {
      ...draft,
      vehicle: {},
      customer: { firstName: 'Alex', lastName: 'Zickella' },
    };
    expect(matchDcContractedAlert(nameOnly, [{ ...contracted, vin: null }])).toBeNull();
  });

  test('does not flag signed, funded, cancelled, or dead deals', () => {
    expect(matchDcContractedAlert({ ...draft, stage: 'signed' }, [contracted])).toBeNull();
    expect(matchDcContractedAlert({ ...draft, stage: 'funded' }, [contracted])).toBeNull();
    expect(matchDcContractedAlert({ ...draft, stage: 'cancelled' }, [contracted])).toBeNull();
    expect(matchDcContractedAlert({ ...draft, dead: { at: new Date() } }, [contracted])).toBeNull();
    expect(dealQualifiesForDcContractedAlert({ stage: 'draft' })).toBe(true);
    expect(dealQualifiesForDcContractedAlert({ stage: 'in_fi' })).toBe(true);
  });

  test('ignores snapshots that are not Contracted', () => {
    expect(matchDcContractedAlert(draft, [{ ...contracted, status: 'Working' }])).toBeNull();
  });

  test('an empty snapshot list leaves the alert unset so a later feed can fill it', () => {
    expect(matchDcContractedAlert(draft, [])).toBeNull();
  });
});

describe('contracted alert on deal payloads', () => {
  test('summary and detail expose the DC deal number and lender', () => {
    const deal = { ...draft, dcContractedAlert: matchDcContractedAlert(draft, [contracted]) };
    const summary = toDealSummary(deal);
    expect(summary.dcContractedAlert).toMatchObject({
      contracted: true,
      dcDealNumber: 919438,
      lender: 'MACU',
      matchedBy: 'vin',
    });
    expect(summary.stage).toBe('structured');
    const detail = toDealDetail(deal);
    expect(detail.dcContractedAlert?.dcDealNumber).toBe(919438);
    expect(detail.stage).toBe('structured');
  });

  test('summary sends null when no contracted snapshot matched', () => {
    expect(toDealSummary(draft).dcContractedAlert).toBeNull();
  });
});
