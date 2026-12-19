/**
 * Suprah Deal Desk → DealersCloud payloads.
 *
 * Field map (Suprah → DC). Items marked ID need a DC list or an admin override.
 *
 * customer.firstName / lastName → person.FirstName / LastName
 * customer.phone → businessPartyDTO.Cell
 * customer.email → businessPartyDTO.Email
 * customer.address → Address.Street / StreetNo / City / State / ZIPCode
 * customer.dob → person.DOB                         sensitive, off by default
 * creditApp.ssnEncrypted → person.SSN               sensitive, DEAL_PII_KEY
 * driver license number / state → person.DriverLicNo / DLState   sensitive
 * creditApp.housingStatus → creditApplicant.LivingStatusID       ID map
 * creditApp.housingPayment → creditApplicant.RentOrMortgage
 * creditApp.residenceMonths → TimeatAddressYears / Months
 * creditApp.employer / jobTitle → CurrentEmployment.EmploymentName / JobTitle
 * creditApp.grossMonthlyIncome → CurrentEmployment.GrossIncome (monthly)
 * creditApp.otherMonthlyIncome → AdditionalAnnualAmount (×12) + AdditionalSource
 * creditApp.employmentMonths → EmploymentInYears / Months
 * coBuyer.* → _CreditCoApplicant, same shape, plus customer.CoBusinessID
 * vehicle.vin / stockNumber → VehicleID via GetAllVehicles          ID lookup
 * vehicle.price or fourSquare.salePrice → DealInfo.SalePrice
 * trades[] → DealInfo is not used; TradeIns[] (VIN, year, make, model,
 *   mileage, ACV, TradeAmount, Payoff, NetTrade, ExistingLienHolder)
 *   and SaveAppraisalRequest per trade
 * fourSquare.downPayment → DownPayments[]._DownPayment.Amount
 * fourSquare.docFee → DealershipFees "Doc Fee"                      fee category ID
 * fourSquare.otherFees → DealershipFees "Other Fees"                fee category ID
 * fourSquare.taxRate + computed tax → Taxes "Sales Tax"             tax category ID
 * fourSquare.backendProducts → AfterMarketProducts "Backend products"  type ID
 * rate / term / monthly payment → FinanceDetail.APR / NoOfPayments / PaymentAmount
 * analysis.amountFinanced → FinanceDetail.AmountFinanced
 * selectedLender.name → DealInfo.LienHolderID                       ID map
 * salesperson → DealInfo.SellerID                                   employee ID map
 * financeManager → DealInfo.SecondSellerID                          employee ID map
 * worksheet.leadSource → DealInfo.LeadSourceID and customer.LeadSourceID  ID map
 * purchase type → DealInfo.TypeOfDeal                               ID map
 * stage on create → DealInfo.DealStatusID Prospect                  ID map
 * note → SaveNote.Description and DealInfo.AlertMemo when DC's is empty
 *   "Pushed from Suprah Deal #N" plus FRONTEND_URL/crm/deal-desk/<dealId>
 */
import { computeStructure } from '../../dealDesk/calc';
import { resolveTrades, tradeCredit } from '../../dealDesk/trades';
import { compact } from './normalize';
import type { DcLookups, DcMappingOverrides, NamedId } from './types';

export interface MappedPayloads {
  customer: Record<string, unknown>;
  coBuyer: Record<string, unknown> | null;
  creditApplication: Record<string, unknown>;
  appraisals: Record<string, unknown>[];
  deal: Record<string, unknown>;
  note: Record<string, unknown>;
  noteText: string;
  unmapped: string[];
  sensitiveIncluded: boolean;
}

export interface MapInput {
  deal: any;
  dealershipId: number;
  userId: number;
  frontendUrl: string;
  lookups: DcLookups;
  overrides: DcMappingOverrides;
  sensitive: {
    ssn?: string | null;
    dob?: string | null;
    driverLicense?: string | null;
    dlState?: string | null;
    coSsn?: string | null;
    coDob?: string | null;
  } | null;
  vehicleId?: number | null;
  customerId?: number | null;
  coBuyerId?: number | null;
  /** True only when DC does not already have a deal. Create stays in Prospect. */
  creatingDeal: boolean;
}

function norm(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function matchNamed(list: NamedId[] | undefined, wanted: string | undefined): number | undefined {
  const name = norm(wanted || '');
  if (!name || !list?.length) return undefined;
  const exact = list.filter((item) => norm(item.name) === name);
  if (exact.length === 1) return exact[0].id;
  const partial = list.filter((item) => {
    const itemName = norm(item.name);
    return itemName.includes(name) || name.includes(itemName);
  });
  return partial.length === 1 ? partial[0].id : undefined;
}

function splitYears(months: unknown): { years?: number; months?: number } {
  const n = typeof months === 'number' ? months : Number(months);
  if (!Number.isFinite(n) || n < 0) return {};
  const whole = Math.round(n);
  return { years: Math.floor(whole / 12), months: whole % 12 };
}

function splitStreet(street?: string): { Street?: string; StreetNo?: string } {
  const value = String(street || '').trim();
  if (!value) return {};
  const match = value.match(/^(\d+[A-Za-z-]*)\s+(.+)$/);
  if (!match) return { Street: value };
  return { StreetNo: match[1], Street: match[2] };
}

function personName(person: any): string {
  return [person?.firstName, person?.lastName].filter(Boolean).join(' ').trim();
}

function licenseFrom(deal: any): { number?: string; state?: string } {
  const credit = deal?.creditApp || {};
  const customer = deal?.customer || {};
  let number = credit.driverLicense || credit.driverLicNo || credit.dlNumber || customer.driverLicense || customer.dlNumber;
  let state = credit.dlState || customer.dlState || customer.driverLicenseState;
  for (const doc of deal?.documents || []) {
    if (doc?.kind !== 'drivers_license') continue;
    const extracted = doc.extracted || {};
    number = number || extracted.driverLicense || extracted.licenseNumber || extracted.dlNumber || extracted.number;
    state = state || extracted.dlState || extracted.state;
  }
  const num = String(number || '').trim();
  const st = String(state || '').trim();
  return { number: num || undefined, state: st || undefined };
}

function housingId(status: unknown, lookups: DcLookups, overrides: DcMappingOverrides, unmapped: string[], label: string): number | undefined {
  const key = String(status || '') as 'own' | 'rent' | 'family' | 'other';
  if (!key) return undefined;
  const override = overrides.housing?.[key];
  if (override) return override;
  const fromList = matchNamed(lookups.housingStatuses, key);
  if (fromList) return fromList;
  unmapped.push(label);
  return undefined;
}

function employeeId(userId: unknown, name: unknown, lookups: DcLookups, overrides: DcMappingOverrides): number | undefined {
  const id = String(userId || '');
  const override = overrides.employees?.find((row) => row.suprahUserId && row.suprahUserId === id);
  if (override) return override.dcEmployeeId;
  return matchNamed(lookups.employees, typeof name === 'string' ? name : undefined);
}

export function noteFor(deal: any, frontendUrl: string): string {
  const dealId = String(deal?._id || deal?.id || '');
  const base = String(frontendUrl || '').replace(/\/+$/, '');
  const link = `${base}/crm/deal-desk/${dealId}`;
  return `Pushed from Suprah Deal #${deal?.dealNumber}\n${link}`;
}

function party(input: {
  person: any;
  address?: any;
  businessId: number;
  dealershipId: number;
  userId: number;
  leadSourceId?: number;
  sellerId?: number;
  vehicleId?: number | null;
  sensitive: MapInput['sensitive'];
  whose: 'applicant' | 'co';
  customerTypeId?: number;
}): Record<string, unknown> {
  const address = splitStreet(input.address?.street);
  const sensitive = input.sensitive;
  const dob = input.whose === 'applicant' ? sensitive?.dob : sensitive?.coDob;
  const ssn = input.whose === 'applicant' ? sensitive?.ssn : sensitive?.coSsn;
  const license = input.whose === 'applicant' ? sensitive?.driverLicense : undefined;
  const dlState = input.whose === 'applicant' ? sensitive?.dlState : undefined;
  return compact({
    businessPartyDTO: compact({
      person: compact({
        BusinessID: input.businessId,
        FirstName: input.person?.firstName,
        LastName: input.person?.lastName,
        DOB: dob || undefined,
        SSN: ssn || undefined,
        DriverLicNo: license || undefined,
        DLState: dlState || undefined,
        Occupation: input.person?.jobTitle,
      }),
      Address: compact({
        ...address,
        City: input.address?.city,
        State: input.address?.state,
        ZIPCode: input.address?.zip,
      }),
      Cell: input.person?.phone,
      Email: input.person?.email,
      BusinessID: input.businessId,
      BusinessName: personName(input.person),
      DealershipID: input.dealershipId,
    }),
    customer: compact({
      BusinessID: input.businessId,
      AssignedToID: input.sellerId,
      LeadSourceID: input.leadSourceId,
      VehicleID: input.vehicleId || undefined,
      TypeID: input.customerTypeId,
    }),
  });
}

function employment(person: any): Record<string, unknown> | undefined {
  if (!person?.employer && !person?.jobTitle && !(Number(person?.grossMonthlyIncome) > 0)) return undefined;
  const time = splitYears(person.employmentMonths);
  return compact({
    EmploymentName: person.employer,
    JobTitle: person.jobTitle,
    GrossIncome: Number(person.grossMonthlyIncome) > 0 ? String(person.grossMonthlyIncome) : undefined,
    IsMonthly: true,
    EmploymentInYears: time.years,
    EmploymentInMonths: time.months,
  });
}

function applicantBlock(person: any, housing: number | undefined, businessId: number): Record<string, unknown> {
  const time = splitYears(person?.residenceMonths);
  const other = Number(person?.otherMonthlyIncome);
  return compact({
    customerDTO: undefined,
    creditApplicant: compact({
      ApplicantID: businessId || undefined,
      LivingStatusID: housing,
      RentOrMortgage: Number(person?.housingPayment) > 0 ? person.housingPayment : undefined,
      TimeatAddressYears: time.years,
      TimeatAddressMonths: time.months,
      AdditionalAnnualAmount: other > 0 ? String(Math.round(other * 12)) : undefined,
      AdditionalSource: other > 0 ? 'Other' : undefined,
    }),
    CurrentEmployment: employment(person),
  });
}

function tradeRows(deal: any): Record<string, unknown>[] {
  return resolveTrades(deal).map((trade) => {
    const allowance = tradeCredit(trade);
    const payoff = Number(trade.payoff) || 0;
    return compact({
      DealTradeInID: 0,
      VIN: trade.vin,
      TradeInModelYear: trade.year,
      TradeInMake: trade.make,
      TradeInModel: trade.model,
      TradeInTrim: trade.trim,
      TradeInColor: trade.color,
      Mileage: trade.mileage,
      TradeInOdometer: trade.mileage,
      ACV: trade.acv,
      TradeAmount: allowance || undefined,
      Payoff: payoff || undefined,
      NetTrade: Math.round((allowance - payoff) * 100) / 100,
      ExistingLienHolder: trade.lienholder,
      HasTradeInVehicle: true,
    });
  });
}

export function mapDealToDc(input: MapInput): MappedPayloads {
  const { deal, lookups, overrides } = input;
  const unmapped: string[] = [];
  const customer = deal.customer || {};
  const credit = deal.creditApp || {};
  const co = deal.coBuyer?.present || deal.coBuyer?.firstName || deal.coBuyer?.lastName ? deal.coBuyer : null;
  const fs = deal.fourSquare || {};
  const worksheet = deal.worksheet || {};
  const leadName = worksheet.leadSource || deal.source;
  const leadOverride = overrides.leadSources?.find((row) => norm(row.source) === norm(String(leadName || '')));
  const leadSourceId = leadOverride?.leadSourceId || matchNamed(lookups.leadSources, leadName);
  if (leadName && !leadSourceId) unmapped.push('LeadSourceID');

  const sellerId = employeeId(deal.salesperson?.id, deal.salesperson?.name || worksheet.salesRepName, lookups, overrides);
  if ((deal.salesperson?.id || deal.salesperson?.name) && !sellerId) unmapped.push('SellerID');
  const fmId = employeeId(deal.financeManager?.id, deal.financeManager?.name, lookups, overrides);
  if (deal.financeManager?.id && !fmId) unmapped.push('SecondSellerID');

  const lenderName = deal.selectedLender?.name || fs.preApproval?.where;
  const lenderOverride = overrides.lienHolders?.find((row) => norm(row.lenderName) === norm(String(lenderName || '')));
  const lienHolderId = lenderOverride?.lienHolderId || matchNamed(lookups.lienHolders, lenderName);
  if (lenderName && !lienHolderId) unmapped.push('LienHolderID');

  const purchaseType = String(fs.purchaseType || 'finance') as 'cash' | 'finance' | 'purchase_contract';
  const resolvedType = overrides.typeOfDeal?.[purchaseType];
  if (!resolvedType) unmapped.push('TypeOfDeal');

  const prospect = input.creatingDeal
    ? overrides.prospectStatusId || matchNamed(lookups.dealStatuses, 'Prospect')
    : undefined;
  if (input.creatingDeal && !prospect) unmapped.push('DealStatusID:Prospect');

  const stageOverride = overrides.stages?.find((row) => row.stage === deal.stage);
  const stageStatus = stageOverride?.dealStatusId || matchNamed(lookups.dealStatuses, deal.stage);
  const dealStatusId = input.creatingDeal ? prospect : stageStatus;
  if (!input.creatingDeal && deal.stage && !dealStatusId) unmapped.push('DealStatusID');

  const housing = housingId(credit.housingStatus, lookups, overrides, unmapped, 'LivingStatusID');
  const coHousing = co ? housingId(co.housingStatus, lookups, overrides, unmapped, 'CoBuyer.LivingStatusID') : undefined;

  const docFeeId = overrides.feeCategories?.find((row) => row.key === 'doc')?.feeCategoryId || matchNamed(lookups.feeCategories, 'Doc Fee');
  const otherFeeId = overrides.feeCategories?.find((row) => row.key === 'other')?.feeCategoryId || matchNamed(lookups.feeCategories, 'Other Fees');
  if (Number(fs.docFee) > 0 && !docFeeId) unmapped.push('FeeCategoryID:doc');
  if (Number(fs.otherFees) > 0 && !otherFeeId) unmapped.push('FeeCategoryID:other');
  const taxCategoryId = overrides.taxCategoryId || matchNamed(lookups.taxCategories, 'Sales Tax');
  if (Number(fs.taxRate) > 0 && !taxCategoryId) unmapped.push('TaxCategoryID');
  const afterMarketTypeId = overrides.afterMarketTypeId || matchNamed(lookups.afterMarketTypes, 'Backend products');
  if (Number(fs.backendProducts) > 0 && !afterMarketTypeId) unmapped.push('AfterMarketProductTypeID');
  if (!overrides.noteObjectTypeId) unmapped.push('Note.ObjectTypeID');
  if (Number(fs.downPayment) > 0 && !overrides.paymentMode?.[String(fs.downPaymentMethod || 'cash')]) unmapped.push('PaymentModeID');
  if ((fs.term || fs.desiredTerm || deal.analysis?.estTerm) && !overrides.financeFrequencyMonthly) unmapped.push('FinanceDetail.Frequency');

  const totals = (() => {
    const trades = resolveTrades(deal);
    const allowance = trades.reduce((sum, trade) => sum + tradeCredit(trade), 0);
    const payoff = trades.reduce((sum, trade) => sum + (Number(trade.payoff) || 0), 0);
    return computeStructure({
      salePrice: fs.salePrice ?? deal.vehicle?.price,
      docFee: fs.docFee,
      otherFees: fs.otherFees,
      taxRate: fs.taxRate,
      downPayment: fs.downPayment,
      backendProducts: fs.backendProducts,
      tradeAllowance: allowance,
      tradePayoff: payoff,
    });
  })();

  const salePrice = Number(fs.salePrice ?? deal.vehicle?.price) || undefined;
  const rate = fs.rate ?? deal.selectedLender?.rate ?? deal.analysis?.estRate;
  const term = fs.term ?? fs.desiredTerm ?? deal.selectedLender?.term ?? deal.analysis?.estTerm;
  const payment = fs.monthlyPayment ?? deal.selectedLender?.payment ?? deal.analysis?.estPayment;
  const customerId = input.customerId || 0;
  const coBuyerId = input.coBuyerId || 0;
  const sensitive = input.sensitive;

  const applicantPerson = {
    ...customer,
    jobTitle: credit.jobTitle || customer.jobTitle,
    employer: credit.employer,
    grossMonthlyIncome: credit.grossMonthlyIncome,
    otherMonthlyIncome: credit.otherMonthlyIncome,
    employmentMonths: credit.employmentMonths,
    residenceMonths: credit.residenceMonths,
    housingPayment: credit.housingPayment,
    housingStatus: credit.housingStatus,
  };

  const customerPayload = party({
    person: applicantPerson,
    address: customer.address,
    businessId: customerId,
    dealershipId: input.dealershipId,
    userId: input.userId,
    leadSourceId,
    sellerId,
    vehicleId: input.vehicleId,
    sensitive,
    whose: 'applicant',
    customerTypeId: overrides.customerTypeId,
  });

  const coPayload = co
    ? party({
      person: co,
      address: co.address || customer.address,
      businessId: coBuyerId,
      dealershipId: input.dealershipId,
      userId: input.userId,
      leadSourceId,
      sellerId,
      sensitive,
      whose: 'co',
      customerTypeId: overrides.customerTypeId,
    })
    : null;

  const applicant = applicantBlock(applicantPerson, housing, customerId);
  (applicant as any).customerDTO = customerPayload;
  const coApplicant = co
    ? applicantBlock(
      {
        ...co,
        residenceMonths: co.residenceMonths,
        housingPayment: co.housingPayment,
        housingStatus: co.housingStatus,
      },
      coHousing,
      coBuyerId,
    )
    : null;
  if (coApplicant && coPayload) (coApplicant as any).customerDTO = coPayload;

  const creditApplication = compact({
    _CreditApplication: compact({
      CreditApplicationID: 0,
      ApplicantID: customerId || undefined,
      CoApplicantID: co ? coBuyerId || undefined : undefined,
      DownPayment: fs.downPayment != null ? String(fs.downPayment) : undefined,
      VehicleID: input.vehicleId || undefined,
      LeadSourceID: leadSourceId,
      ApplicantDOB: sensitive?.dob || undefined,
      CoApplicantDOB: sensitive?.coDob || undefined,
      Comments: `Suprah Deal #${deal.dealNumber}`,
    }),
    _CreditApplicant: applicant,
    _CreditCoApplicant: coApplicant || undefined,
    HasCoApplicant: !!co,
  });

  const appraisals = resolveTrades(deal)
    .filter((trade) => trade.vin || trade.year || trade.make || trade.model)
    .map((trade) => compact({
      ApplicantID: customerId || undefined,
      VIN: trade.vin,
      Year: trade.year,
      Make: trade.make,
      Model: trade.model,
      Mileage: trade.mileage,
      TradeAllowance: tradeCredit(trade) || undefined,
      Payoff: trade.payoff,
      VehicleAmount: trade.acv,
    }));

  const fees = [
    Number(fs.docFee) > 0 ? compact({ Description: 'Doc Fee', Amount: fs.docFee, FeeCategoryID: docFeeId, Included: true }) : null,
    Number(fs.otherFees) > 0 ? compact({ Description: 'Other Fees', Amount: fs.otherFees, FeeCategoryID: otherFeeId, Included: true }) : null,
  ].filter(Boolean);

  const noteText = noteFor(deal, input.frontendUrl);
  const down = Number(fs.downPayment) > 0 ? Number(fs.downPayment) : 0;
  const paymentMode = overrides.paymentMode?.[String(fs.downPaymentMethod || 'cash')];

  const dealPayload = compact({
    DealInfo: compact({
      DealID: 0,
      BuyerID: customerId || undefined,
      CoBuyerID: co ? coBuyerId || undefined : undefined,
      DealDate: worksheet.dealDate || deal.timestamps?.submittedAt || deal.createdAt,
      SalePrice: salePrice,
      LienHolderID: lienHolderId,
      VehicleID: input.vehicleId || undefined,
      DealStatusID: dealStatusId,
      TypeOfDeal: resolvedType,
      DealershipID: input.dealershipId,
      LeadSourceID: leadSourceId,
      SellerID: sellerId,
      SecondSellerID: fmId,
      UserID: input.userId || undefined,
      OperatorID: input.userId || undefined,
      AlertMemo: noteText,
    }),
    HasCobuyer: !!co,
    StockNumber: deal.vehicle?.stockNumber,
    DealershipFees: fees,
    Taxes: Number(fs.taxRate) > 0 || totals.taxAmount > 0
      ? [compact({ Description: 'Sales Tax', Rate: fs.taxRate, Amount: totals.taxAmount, TaxCategoryID: taxCategoryId })]
      : undefined,
    AfterMarketProducts: Number(fs.backendProducts) > 0
      ? [compact({ Description: 'Backend products', Price: fs.backendProducts, AfterMarketProductTypeID: afterMarketTypeId })]
      : undefined,
    TradeIns: tradeRows(deal),
    FinanceDetail: compact({
      APR: rate,
      NoOfPayments: term,
      Frequency: overrides.financeFrequencyMonthly,
      PaymentAmount: payment,
      AmountFinanced: deal.analysis?.amountFinanced ?? totals.amountFinanced,
      DesiredPayment: fs.desiredPayment,
      IsLeased: false,
    }),
    DownPayments: down
      ? [{
        _FinancialTransactionDTO: compact({
          _FinancialTransaction: compact({
            Amount: down,
            Description: 'Down Payment',
            Memo: fs.downPaymentMethod,
            PaymentModeID: paymentMode,
            DealershipID: input.dealershipId,
            OperatorID: input.userId || undefined,
          }),
          IsRemoved: false,
        }),
        _DownPayment: { Amount: down, IsRemoved: false, IsVoid: false },
      }]
      : undefined,
  });

  const note = compact({
    CommentID: 0,
    Description: noteText,
    UserId: input.userId || undefined,
    ObjectTypeID: overrides.noteObjectTypeId,
  });

  return {
    customer: customerPayload,
    coBuyer: coPayload,
    creditApplication,
    appraisals,
    deal: dealPayload,
    note,
    noteText,
    unmapped,
    sensitiveIncluded: !!(sensitive && (sensitive.ssn || sensitive.dob || sensitive.driverLicense || sensitive.coDob || sensitive.coSsn)),
  };
}

export { licenseFrom };
