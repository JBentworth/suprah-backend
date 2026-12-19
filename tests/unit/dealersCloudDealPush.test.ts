import { passwordGrantForm, readAccessToken } from '../../src/services/dealersCloud/dealPush/client';
import { emptyLookups } from '../../src/services/dealersCloud/dealPush/config';
import { createMemoryLedger, createMemoryLock, createOpenLock } from '../../src/services/dealersCloud/dealPush/lock';
import { mapDealToDc } from '../../src/services/dealersCloud/dealPush/mapDeal';
import { decideCustomerMatch, decideDealMatch, parseCustomerHits, parseDealHits } from '../../src/services/dealersCloud/dealPush/match';
import { mergeDcWins } from '../../src/services/dealersCloud/dealPush/merge';
import { runDealPush } from '../../src/services/dealersCloud/dealPush/pushDeal';
import type { DealersCloudClient, PushContext } from '../../src/services/dealersCloud/dealPush/types';

const DEAL_ID = '507f1f77bcf86cd799439011';

function deal(extra: Record<string, unknown> = {}) {
  return {
    _id: DEAL_ID,
    dealNumber: 42,
    stage: 'submitted',
    customer: {
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '(801) 555-1212',
      email: 'Ada@Example.com',
      address: { street: '123 Main St', city: 'Salt Lake City', state: 'UT', zip: '84101' },
      dob: '1990-01-02T00:00:00.000Z',
    },
    coBuyer: { present: true, firstName: 'Charles', lastName: 'Babbage', phone: '8015559999', email: 'charles@example.com', grossMonthlyIncome: 4000, employer: 'Works', jobTitle: 'Inventor' },
    vehicle: { vin: '1HGCM82633A004352', stockNumber: 'A123', year: 2020, make: 'Honda', model: 'Accord', price: 20000 },
    trades: [
      { vin: 'TRADE11111111111', year: 2014, make: 'Ford', model: 'Focus', mileage: 80000, allowance: 5000, acv: 4500, payoff: 2000, lienholder: 'Credit Union' },
      { vin: 'TRADE22222222222', year: 2012, make: 'Toyota', model: 'Camry', mileage: 90000, allowance: 3000, payoff: 0 },
    ],
    fourSquare: {
      salePrice: 20000, docFee: 399, otherFees: 150, taxRate: 7.25, downPayment: 2000,
      backendProducts: 1500, purchaseType: 'finance', rate: 8.9, term: 72, monthlyPayment: 350,
    },
    creditApp: {
      employer: 'Analytical Engines', jobTitle: 'Engineer', employmentMonths: 26,
      grossMonthlyIncome: 6000, otherMonthlyIncome: 200, housingStatus: 'rent',
      housingPayment: 1200, residenceMonths: 18, ssnEncrypted: 'v1:cipher',
      driverLicense: 'D1234567', dlState: 'UT',
    },
    worksheet: { leadSource: 'Website' },
    salesperson: { id: 'user1', name: 'Sam Seller' },
    financeManager: { id: 'user2', name: 'Fran Manager' },
    selectedLender: { name: 'Example Credit' },
    analysis: { amountFinanced: 18000 },
    timestamps: { submittedAt: '2026-01-01T00:00:00.000Z' },
    ...extra,
  };
}

function ctx(extra: Partial<PushContext> = {}): PushContext {
  return {
    dryRun: false,
    sensitive: false,
    allowlist: null,
    configured: true,
    dealershipId: 9,
    userId: 4,
    frontendUrl: 'https://app.example.test',
    overrides: {
      prospectStatusId: 3,
      typeOfDeal: { finance: 2 },
      housing: { rent: 5 },
      employees: [{ suprahUserId: 'user1', dcEmployeeId: 11 }],
      lienHolders: [{ lenderName: 'Example Credit', lienHolderId: 22 }],
      leadSources: [{ source: 'Website', leadSourceId: 8 }],
      noteObjectTypeId: 6,
      financeFrequencyMonthly: 12,
    },
    lookups: emptyLookups(),
    ...extra,
  };
}

function adaHit(id = 77) {
  return { CustomerID: id, FirstName: 'Ada', LastName: 'Lovelace', Phone: '8015551212', EmailAddress: 'ada@example.com' };
}

class FakeDc implements DealersCloudClient {
  calls: { method: string; body?: unknown; filter?: unknown }[] = [];
  customers: any[] = [];
  deals: any[] = [];
  vehicles: any[] = [{ VehicleID: 55, VIN: '1HGCM82633A004352', StockNumber: 'A123' }];
  lead: any = null;
  existingDeal: any = null;
  credit: any = null;
  appraisals: any[] = [];
  saveCustomerImpl: (body: any) => Promise<unknown> = async () => ({ BusinessID: 501 });
  saveDealImpl: (body: any) => Promise<unknown> = async () => ({ DealID: 901 });
  failWrites = false;

  async searchLeads(filter: any) {
    this.calls.push({ method: 'searchLeads', filter });
    return this.customers;
  }
  async getDeals(filter: any) {
    this.calls.push({ method: 'getDeals', filter });
    return this.deals;
  }
  async getDeal(dealId: number) {
    this.calls.push({ method: 'getDeal', filter: { dealId } });
    return this.existingDeal;
  }
  async getLead(customerId: number) {
    this.calls.push({ method: 'getLead', filter: { customerId } });
    return this.lead;
  }
  async getVehicles() {
    this.calls.push({ method: 'getVehicles' });
    return this.vehicles;
  }
  async getCreditApplication() {
    this.calls.push({ method: 'getCreditApplication' });
    return this.credit;
  }
  async getAppraisalRequests() {
    this.calls.push({ method: 'getAppraisalRequests' });
    return this.appraisals;
  }
  async saveCustomer(body: any) {
    this.calls.push({ method: 'saveCustomer', body });
    if (this.failWrites) throw new Error('write blocked');
    return this.saveCustomerImpl(body);
  }
  async saveCreditApplication(body: any) {
    this.calls.push({ method: 'saveCreditApplication', body });
    if (this.failWrites) throw new Error('write blocked');
    return { CreditApplicationID: 70 };
  }
  async saveAppraisalRequest(body: any) {
    this.calls.push({ method: 'saveAppraisalRequest', body });
    if (this.failWrites) throw new Error('write blocked');
    return { AppraisalRequestID: 1 };
  }
  async saveDeal(body: any) {
    this.calls.push({ method: 'saveDeal', body });
    if (this.failWrites) throw new Error('write blocked');
    return this.saveDealImpl(body);
  }
  async saveNote(body: any) {
    this.calls.push({ method: 'saveNote', body });
    if (this.failWrites) throw new Error('write blocked');
    return { CommentID: 1 };
  }
  async fetchLookups() {
    return emptyLookups();
  }
  writes(method: string) {
    return this.calls.filter((call) => call.method === method);
  }
}

function solo(extra: Record<string, unknown> = {}) {
  return deal({ coBuyer: null, ...extra });
}

function push(dealDoc: any, context: PushContext, client: FakeDc, lock = createOpenLock(), ledger = createMemoryLedger()) {
  return runDealPush({ deal: dealDoc, ctx: context, client, lock, ledger, decrypt: (payload) => (payload === 'v1:cipher' ? '123456789' : null) });
}

describe('DealersCloud field mapping', () => {
  it('maps the desk deal onto customer, credit, both trades, structure, and the Suprah note', () => {
    const mapped = mapDealToDc({
      deal: deal(),
      dealershipId: 9,
      userId: 4,
      frontendUrl: 'https://app.example.test',
      lookups: emptyLookups(),
      overrides: ctx().overrides,
      sensitive: { ssn: '123456789', dob: '1990-01-02T00:00:00.000Z', driverLicense: 'D1234567', dlState: 'UT' },
      vehicleId: 55,
      customerId: 77,
      coBuyerId: 88,
      creatingDeal: true,
    });
    const person = (mapped.customer.businessPartyDTO as any).person;
    expect(person.FirstName).toBe('Ada');
    expect(person.LastName).toBe('Lovelace');
    expect(person.SSN).toBe('123456789');
    expect(person.DOB).toBe('1990-01-02T00:00:00.000Z');
    expect(person.DriverLicNo).toBe('D1234567');
    expect((mapped.customer.businessPartyDTO as any).Cell).toBe('(801) 555-1212');
    expect((mapped.customer.businessPartyDTO as any).Address.StreetNo).toBe('123');
    expect((mapped.creditApplication._CreditApplicant as any).creditApplicant.LivingStatusID).toBe(5);
    expect((mapped.creditApplication._CreditApplicant as any).creditApplicant.RentOrMortgage).toBe(1200);
    expect((mapped.creditApplication._CreditApplicant as any).CurrentEmployment.EmploymentName).toBe('Analytical Engines');
    expect((mapped.creditApplication._CreditApplicant as any).CurrentEmployment.GrossIncome).toBe('6000');
    expect((mapped.creditApplication._CreditApplicant as any).CurrentEmployment.EmploymentInYears).toBe(2);
    expect(mapped.creditApplication.HasCoApplicant).toBe(true);
    expect((mapped.creditApplication._CreditCoApplicant as any).customerDTO.businessPartyDTO.person.FirstName).toBe('Charles');
    expect(mapped.appraisals).toHaveLength(2);
    expect((mapped.deal.TradeIns as any[])).toHaveLength(2);
    expect((mapped.deal.TradeIns as any[])[0].Payoff).toBe(2000);
    expect((mapped.deal.DealInfo as any).SalePrice).toBe(20000);
    expect((mapped.deal.DealInfo as any).DealStatusID).toBe(3);
    expect((mapped.deal.DealInfo as any).SellerID).toBe(11);
    expect((mapped.deal.DealInfo as any).LienHolderID).toBe(22);
    expect((mapped.deal.DealInfo as any).LeadSourceID).toBe(8);
    expect((mapped.deal.DealInfo as any).VehicleID).toBe(55);
    expect((mapped.deal.FinanceDetail as any).APR).toBe(8.9);
    expect((mapped.deal.FinanceDetail as any).NoOfPayments).toBe(72);
    expect((mapped.deal.DealershipFees as any[])[0].Description).toBe('Doc Fee');
    expect(mapped.noteText).toBe(`Pushed from Suprah Deal #42\nhttps://app.example.test/crm/deal-desk/${DEAL_ID}`);
    expect(mapped.unmapped).toEqual(expect.arrayContaining(['SecondSellerID', 'FeeCategoryID:doc', 'TaxCategoryID', 'AfterMarketProductTypeID']));
  });

  it('leaves SSN, DOB, and the driver license out unless the sensitive flag is on', () => {
    const hidden = mapDealToDc({
      deal: deal(),
      dealershipId: 9,
      userId: 4,
      frontendUrl: 'https://app.example.test',
      lookups: emptyLookups(),
      overrides: {},
      sensitive: null,
      creatingDeal: true,
    });
    const person = (hidden.customer.businessPartyDTO as any).person;
    expect(person.SSN).toBeUndefined();
    expect(person.DOB).toBeUndefined();
    expect(person.DriverLicNo).toBeUndefined();
    expect(hidden.sensitiveIncluded).toBe(false);
  });
});

describe('DealersCloud match decisions', () => {
  const keys = { phone: '8015551212', email: 'ada@example.com', name: 'ada lovelace', storedId: null, unresolvedStoredId: null };

  it('links one phone or email hit and refuses name-only or several hits', () => {
    expect(decideCustomerMatch(keys, parseCustomerHits([adaHit()], 'phone')).action).toBe('linked_existing');
    expect(decideCustomerMatch({ ...keys, phone: '' }, parseCustomerHits([adaHit()], 'email')).reason).toBe('email');
    const nameOnly = decideCustomerMatch(keys, parseCustomerHits([{ CustomerID: 5, FirstName: 'Ada', LastName: 'Lovelace' }], 'name'));
    expect(nameOnly.action).toBe('needs_review');
    expect(nameOnly.reason).toBe('weak_name_only');
    const many = decideCustomerMatch(keys, parseCustomerHits([adaHit(1), adaHit(2)], 'phone'));
    expect(many.action).toBe('needs_review');
    expect(many.candidates.map((row) => row.id)).toEqual([1, 2]);
    expect(decideCustomerMatch({ ...keys, storedId: 445 }, []).id).toBe(445);
    expect(decideCustomerMatch({ ...keys, unresolvedStoredId: 'DC-9', storedId: null }, []).reason).toBe('unresolved_credit_app_id');
  });

  it('links a deal only when the vehicle and the buyer are the same one record', () => {
    const dealKeys = { vin: '1HGCM82633A004352', stock: 'A123', buyerId: 77, phone: '8015551212', email: 'ada@example.com', storedId: null, unresolvedStoredId: null };
    const one = decideDealMatch(dealKeys, parseDealHits([{ DealID: 15, BuyerID: 77, VIN: '1HGCM82633A004352', StockNumber: 'A123' }], 'vin'));
    expect(one).toMatchObject({ action: 'linked_existing', id: 15 });
    const otherBuyer = decideDealMatch(dealKeys, parseDealHits([{ DealID: 15, BuyerID: 99, VIN: '1HGCM82633A004352' }], 'vin'));
    expect(otherBuyer.reason).toBe('vehicle_without_buyer');
    expect(decideDealMatch({ ...dealKeys, vin: '', stock: '' }, []).reason).toBe('missing_vehicle');
  });
});

describe('DealersCloud wins conflicts', () => {
  it('keeps a DC value that differs and fills a field DC left empty', () => {
    const { merged, conflicts } = mergeDcWins(
      {
        DealInfo: { DealID: 15, SalePrice: 10000, BuyerID: 0, AlertMemo: '' },
        TradeIns: [{ VIN: 'TRADE11111111111', Payoff: 100, TradeInMake: 'Ford' }],
        DealershipFees: [{ Description: 'Doc Fee', Amount: 50 }, { Description: 'DC only', Amount: 9 }],
      },
      {
        DealInfo: { DealID: 15, SalePrice: 20000, BuyerID: 77, AlertMemo: 'Pushed from Suprah Deal #42' },
        TradeIns: [{ VIN: 'trade11111111111', Payoff: 200, TradeInModel: 'Focus' }, { VIN: 'TRADE22222222222', Payoff: 0 }],
        DealershipFees: [{ Description: 'Doc Fee', Amount: 399 }],
      },
    );
    const info = (merged as any).DealInfo;
    expect(info.SalePrice).toBe(10000);
    expect(info.BuyerID).toBe(77);
    expect(info.AlertMemo).toBe('Pushed from Suprah Deal #42');
    expect(conflicts.map((row) => row.path)).toEqual(expect.arrayContaining(['DealInfo.SalePrice', 'TradeIns[TRADE11111111111].Payoff']));
    const trades = (merged as any).TradeIns;
    expect(trades).toHaveLength(2);
    expect(trades[0].Payoff).toBe(100);
    expect(trades[0].TradeInModel).toBe('Focus');
    expect((merged as any).DealershipFees.map((row: any) => row.Description)).toEqual(['Doc Fee', 'DC only']);
    expect((merged as any).DealershipFees[0].Amount).toBe(50);
  });
});

describe('DealersCloud push orchestration', () => {
  it('dry run stores the would-create decision and does not write', async () => {
    const client = new FakeDc();
    client.failWrites = true;
    const outcome = await push(solo(), ctx({ dryRun: true }), client);
    expect(outcome.status).toBe('dry_run');
    expect(outcome.matchDecision).toBe('created');
    expect(outcome.customer.action).toBe('created');
    expect(outcome.dealMatch.action).toBe('created');
    expect((outcome.payloads.match as any).overall).toBe('created');
    expect(outcome.writes).toEqual([]);
    expect(client.writes('saveCustomer')).toHaveLength(0);
    expect(client.writes('saveDeal')).toHaveLength(0);
    expect(client.writes('searchLeads').length).toBeGreaterThan(0);
  });

  it('links one existing customer and deal instead of creating either', async () => {
    const client = new FakeDc();
    client.customers = [adaHit(77)];
    client.deals = [{ DealID: 15, BuyerID: 77, VIN: '1HGCM82633A004352', StockNumber: 'A123' }];
    client.existingDeal = { DealInfo: { DealID: 15, SalePrice: 20000, BuyerID: 77, VehicleID: 55 } };
    const outcome = await push(solo(), ctx(), client);
    expect(outcome.customer).toMatchObject({ action: 'linked_existing', id: 77 });
    expect(outcome.dealMatch).toMatchObject({ action: 'linked_existing', id: 15 });
    expect(outcome.matchDecision).toBe('linked_existing');
    expect(client.writes('saveCustomer').every((call) => (call.body as any).customer.BusinessID !== 0)).toBe(true);
    expect(client.writes('saveDeal')).toHaveLength(1);
    expect((client.writes('saveDeal')[0].body as any).DealInfo.DealID).toBe(15);
  });

  it('does not create when the credit-app feed already stored a DealersCloud id', async () => {
    const client = new FakeDc();
    const numeric = await push(solo({ externalRefs: { dealersCloud: { id: '445' } } }), ctx(), client);
    expect(numeric.dcCustomerId).toBe(445);
    expect(numeric.customer.reason).toBe('stored_id');
    expect(client.writes('saveCustomer')).toHaveLength(0);

    const raw = new FakeDc();
    const unresolved = await push(solo({ externalRefs: { dealersCloud: { id: 'DC-9' } } }), ctx(), raw);
    expect(unresolved.status).toBe('needs_review');
    expect(unresolved.customer.reason).toBe('unresolved_credit_app_id');
    expect(unresolved.customer.candidates).toEqual([{ id: 'DC-9', source: 'credit_app_feed' }]);
    expect(raw.writes('saveCustomer')).toHaveLength(0);
    expect(raw.writes('saveDeal')).toHaveLength(0);
  });

  it('stops on a weak or ambiguous match and lists the candidates', async () => {
    const weak = new FakeDc();
    weak.customers = [{ CustomerID: 5, FirstName: 'Ada', LastName: 'Lovelace' }];
    const weakOutcome = await push(solo(), ctx(), weak);
    expect(weakOutcome.status).toBe('needs_review');
    expect(weakOutcome.customer.reason).toBe('weak_name_only');
    expect(weakOutcome.customer.candidates).toHaveLength(1);
    expect(weak.writes('saveCustomer')).toHaveLength(0);
    expect(weak.writes('saveDeal')).toHaveLength(0);

    const ambiguous = new FakeDc();
    ambiguous.customers = [adaHit(1), { CustomerID: 2, Phone: '8015551212', FirstName: 'Other', LastName: 'Person' }];
    const ambiguousOutcome = await push(solo(), ctx(), ambiguous);
    expect(ambiguousOutcome.status).toBe('needs_review');
    expect(ambiguousOutcome.customer.candidates.map((row) => row.id).sort()).toEqual([1, 2]);
    expect(ambiguous.writes('saveCustomer')).toHaveLength(0);
  });

  it('refuses a second deal when the VIN belongs to someone else', async () => {
    const client = new FakeDc();
    client.deals = [{ DealID: 15, BuyerID: 99, VIN: '1HGCM82633A004352' }];
    const outcome = await push(solo({ dcPush: { dcCustomerId: 77 } }), ctx(), client);
    expect(outcome.dealMatch.reason).toBe('vehicle_without_buyer');
    expect(outcome.status).toBe('needs_review');
    expect(client.writes('saveDeal')).toHaveLength(0);
  });

  it('redacts sensitive fields in the stored payload and only decrypts when the flag is on', async () => {
    const decrypt = jest.fn(() => '123456789');
    const off = new FakeDc();
    const hidden = await runDealPush({
      deal: solo(),
      ctx: ctx({ dryRun: true, sensitive: false }),
      client: off,
      lock: createOpenLock(),
      ledger: createMemoryLedger(),
      decrypt,
    });
    expect(decrypt).not.toHaveBeenCalled();
    expect(JSON.stringify(hidden.payloads)).not.toContain('123456789');
    expect(JSON.stringify(hidden.payloads)).not.toContain('D1234567');

    const on = new FakeDc();
    const shown = await runDealPush({
      deal: solo(),
      ctx: ctx({ sensitive: true }),
      client: on,
      lock: createOpenLock(),
      ledger: createMemoryLedger(),
      decrypt,
    });
    expect(decrypt).toHaveBeenCalledWith('v1:cipher');
    const sent = on.writes('saveCustomer')[0].body as any;
    expect(sent.businessPartyDTO.person.SSN).toBe('123456789');
    expect(sent.businessPartyDTO.person.DOB).toContain('1990-01-02');
    expect(sent.businessPartyDTO.person.DriverLicNo).toBe('D1234567');
    expect(JSON.stringify(shown.payloads)).toContain('[redacted]');
    expect(JSON.stringify(shown.payloads)).not.toContain('123456789');
    expect(JSON.stringify(shown.payloads)).not.toContain('D1234567');
  });

  it('holds a live write that is not on the allowlist', async () => {
    const blocked = new FakeDc();
    blocked.failWrites = true;
    const held = await push(solo({ dealNumber: 7 }), ctx({ allowlist: [42] }), blocked);
    expect(held.status).toBe('pending');
    expect(held.heldByAllowlist).toBe(true);
    expect(held.matchDecision).toBe('created');
    expect(blocked.writes('saveDeal')).toHaveLength(0);

    const allowed = new FakeDc();
    const sent = await push(solo({ dealNumber: 42 }), ctx({ allowlist: [42] }), allowed);
    expect(sent.status).toBe('pushed');
    expect(allowed.writes('saveCustomer').length).toBeGreaterThan(0);
    expect(allowed.writes('saveDeal').length).toBeGreaterThan(0);
  });

  it('keeps DC sale price when the stored deal already has one', async () => {
    const client = new FakeDc();
    client.lead = { businessPartyDTO: { BusinessID: 77, person: { FirstName: 'Ada', LastName: 'Lovelace' }, Cell: '8015551212' }, customer: { BusinessID: 77 } };
    client.existingDeal = { DealInfo: { DealID: 15, SalePrice: 10000, BuyerID: 77, DealStatusID: 3, VehicleID: 55 }, FinanceDetail: { DealID: 15, APR: 8.9 } };
    const outcome = await push(solo({ dcPush: { dcCustomerId: 77, dcDealId: 15 } }), ctx(), client);
    expect(outcome.status).toBe('conflict');
    expect(outcome.conflicts.some((row) => row.path === 'DealInfo.SalePrice' && row.dcValue === 10000)).toBe(true);
    expect((client.writes('saveDeal')[0].body as any).DealInfo.SalePrice).toBe(10000);
    expect((client.writes('saveDeal')[0].body as any).DealInfo.DealID).toBe(15);
  });

  it('uses stored ids on a second push and never posts a create', async () => {
    const client = new FakeDc();
    client.existingDeal = { DealInfo: { DealID: 15, BuyerID: 77, SalePrice: 20000, VehicleID: 55 } };
    const outcome = await push(solo({ dcPush: { dcCustomerId: 77, dcDealId: 15 } }), ctx(), client);
    expect(outcome.customer.reason).toBe('stored_id');
    expect(outcome.dealMatch.reason).toBe('stored_id');
    expect(client.writes('saveCustomer').every((call) => (call.body as any).businessPartyDTO.BusinessID !== 0)).toBe(true);
    expect(client.writes('saveDeal').every((call) => (call.body as any).DealInfo.DealID !== 0)).toBe(true);
    expect(client.writes('searchLeads')).toHaveLength(0);
  });

  it('re-searches when a create response has no id and does not post a second create', async () => {
    const client = new FakeDc();
    client.saveCustomerImpl = async () => {
      client.customers = [adaHit(77)];
      return {};
    };
    const ledger = createMemoryLedger();
    const first = await push(solo(), ctx(), client, createOpenLock(), ledger);
    expect(first.dcCustomerId).toBe(77);
    expect(first.customer.reason).toBe('research_after_create');
    expect(client.writes('saveCustomer')).toHaveLength(1);

    client.customers = [adaHit(77)];
    client.deals = [{ DealID: 901, BuyerID: 77, VIN: '1HGCM82633A004352', StockNumber: 'A123' }];
    client.existingDeal = { DealInfo: { DealID: 901, BuyerID: 77, SalePrice: 20000 } };
    const second = await push(solo({ dcPush: { dcCustomerId: 77 } }), ctx(), client, createOpenLock(), ledger);
    expect(second.customer.reason).toBe('stored_id');
    expect(client.writes('saveCustomer')).toHaveLength(1);
  });

  it('does not retry a create after a timeout; the next attempt re-searches and links', async () => {
    const client = new FakeDc();
    let visible = false;
    client.saveCustomerImpl = async () => {
      throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
    };
    client.searchLeads = async (filter) => {
      client.calls.push({ method: 'searchLeads', filter });
      return visible ? [adaHit(77)] : [];
    };
    const ledger = createMemoryLedger();
    const first = await push(solo(), ctx(), client, createOpenLock(), ledger);
    expect(first.status).toBe('needs_review');
    expect(first.customer.reason).toBe('create_timeout');
    expect(first.retryable).toBe(true);
    expect(client.writes('saveCustomer')).toHaveLength(1);
    expect(ledger.wasSent('customer', '8015551212|ada@example.com|ada lovelace')).toBe(true);

    visible = true;
    client.deals = [];
    const second = await push(solo(), ctx(), client, createOpenLock(), ledger);
    expect(second.customer.action).toBe('linked_existing');
    expect(second.dcCustomerId).toBe(77);
    expect(client.writes('saveCustomer')).toHaveLength(1);
  });

  it('lets only one of two concurrent submits create the customer', async () => {
    const client = new FakeDc();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    client.saveCustomerImpl = async () => {
      await gate;
      client.customers = [adaHit(77)];
      return { BusinessID: 77 };
    };
    const ledger = createMemoryLedger();
    const lock = createOpenLock();
    const first = push(solo(), ctx(), client, lock, ledger);
    const second = push(solo(), ctx(), client, lock, ledger);
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(client.writes('saveCustomer')).toHaveLength(1);
    expect([a, b].filter((row) => row.customer.action === 'created')).toHaveLength(1);
    expect([a, b].every((row) => row.customer.action === 'created' || row.customer.action === 'linked_existing' || row.customer.action === 'needs_review')).toBe(true);
    expect(client.writes('saveDeal').filter((call) => (call.body as any).DealInfo.DealID === 0)).toHaveLength(1);
  });

  it('a per-deal lock makes the overlapping submit leave without writing', async () => {
    const client = new FakeDc();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    client.saveCustomerImpl = async () => {
      await gate;
      return { BusinessID: 77 };
    };
    const ledger = createMemoryLedger();
    const lock = createMemoryLock();
    const first = push(solo(), ctx(), client, lock, ledger);
    await new Promise((resolve) => setImmediate(resolve));
    const second = await push(solo(), ctx(), client, lock, ledger);
    expect(second.blockedByLock).toBe(true);
    expect(second.writes).toEqual([]);
    release();
    const winner = await first;
    expect(winner.blockedByLock).toBe(false);
    expect(client.writes('saveCustomer')).toHaveLength(1);
  });

  it('does not retry a deal create after a timeout; the next attempt links the deal it finds', async () => {
    const client = new FakeDc();
    let visible = false;
    client.saveDealImpl = async () => {
      throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
    };
    client.getDeals = async (filter) => {
      client.calls.push({ method: 'getDeals', filter });
      return visible ? [{ DealID: 15, BuyerID: 77, VIN: '1HGCM82633A004352', StockNumber: 'A123' }] : [];
    };
    const ledger = createMemoryLedger();
    const first = await push(solo({ dcPush: { dcCustomerId: 77 } }), ctx(), client, createOpenLock(), ledger);
    expect(first.dealMatch.reason).toBe('create_timeout');
    expect(client.writes('saveDeal')).toHaveLength(1);
    visible = true;
    client.existingDeal = { DealInfo: { DealID: 15, BuyerID: 77, SalePrice: 20000, VehicleID: 55 } };
    const second = await push(solo({ dcPush: { dcCustomerId: 77 } }), ctx(), client, createOpenLock(), ledger);
    expect(second.dealMatch.action).toBe('linked_existing');
    expect(second.dcDealId).toBe(15);
    expect(client.writes('saveDeal').filter((call) => (call.body as any).DealInfo.DealID === 0)).toHaveLength(1);
  });

  it('a push error is returned as failed and does not throw', async () => {
    const client = new FakeDc();
    client.customers = [adaHit(77)];
    client.deals = [{ DealID: 15, BuyerID: 77, VIN: '1HGCM82633A004352' }];
    client.getDeal = async () => { throw new Error('DealersCloud GET api/Deal/GetDeal failed (500)'); };
    const outcome = await push(solo(), ctx(), client);
    expect(outcome.status).toBe('failed');
    expect(outcome.lastError).toContain('500');
    expect(outcome.retryable).toBe(true);
  });
});

describe('OAuth password grant', () => {
  it('builds a swappable password-grant form and reads the access token', () => {
    const form = passwordGrantForm('user', 'secret');
    expect(form.get('grant_type')).toBe('password');
    expect(form.get('username')).toBe('user');
    expect(readAccessToken({ access_token: 'tok', expires_in: 120 })).toEqual({ accessToken: 'tok', expiresInSec: 120 });
    expect(readAccessToken({ token: 'tok' })?.accessToken).toBe('tok');
    expect(readAccessToken({})).toBeNull();
  });
});
