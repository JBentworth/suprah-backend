/**
 * DealersCloud deal push — shared types.
 *
 * Match decisions use the words the desk sees:
 *   created | linked_existing | needs_review
 * A needs_review decision never creates a customer or a deal.
 */

export type PushStatus = 'pending' | 'dry_run' | 'pushed' | 'failed' | 'conflict' | 'needs_review';

export type MatchAction = 'created' | 'linked_existing' | 'needs_review';

export type PushReason = 'submit' | 'update' | 'handoff' | 'retry';

export type PushStep = 'customer' | 'coBuyer' | 'credit' | 'appraisal' | 'deal' | 'note';

export interface Candidate {
  id?: number | string | null;
  name?: string;
  phone?: string;
  email?: string;
  vin?: string;
  stock?: string;
  source: string;
}

export interface MatchDecision {
  action: MatchAction;
  id: number | null;
  reason: string;
  candidates: Candidate[];
  /** False when this decision was computed but no write was sent. */
  executed: boolean;
}

export interface StepState {
  phase: 'sent' | 'confirmed';
  key: string;
  id?: number | null;
  decision?: MatchAction;
  at: string;
}

export interface Conflict {
  path: string;
  dcValue: unknown;
  suprahValue: unknown;
}

export interface NamedId {
  id: number;
  name: string;
}

export interface DcLookups {
  employees: NamedId[];
  leadSources: NamedId[];
  dealStatuses: NamedId[];
  customerStatuses: NamedId[];
  lienHolders: NamedId[];
  feeCategories: NamedId[];
  taxCategories: NamedId[];
  afterMarketTypes: NamedId[];
  housingStatuses: NamedId[];
}

export interface EmployeeOverride {
  suprahUserId: string;
  dcEmployeeId: number;
  name?: string;
}

export interface LienHolderOverride {
  lenderName: string;
  lienHolderId: number;
}

export interface SourceOverride {
  source: string;
  leadSourceId: number;
}

export interface StageOverride {
  stage: string;
  dealStatusId: number;
}

export interface FeeOverride {
  key: string;
  feeCategoryId: number;
  description?: string;
}

export interface DcMappingOverrides {
  employees?: EmployeeOverride[];
  lienHolders?: LienHolderOverride[];
  leadSources?: SourceOverride[];
  stages?: StageOverride[];
  prospectStatusId?: number;
  housing?: Partial<Record<'own' | 'rent' | 'family' | 'other', number>>;
  typeOfDeal?: Partial<Record<'cash' | 'finance' | 'purchase_contract', number>>;
  feeCategories?: FeeOverride[];
  taxCategoryId?: number;
  afterMarketTypeId?: number;
  noteObjectTypeId?: number;
  customerTypeId?: number;
  financeFrequencyMonthly?: number;
  paymentMode?: Partial<Record<string, number>>;
  /** Employee-type query values for GetDealEmployeesByTypeMasterList. */
  employeeTypes?: number[];
}

export interface PushContext {
  dryRun: boolean;
  sensitive: boolean;
  /** null means every deal number may be written. */
  allowlist: number[] | null;
  configured: boolean;
  dealershipId: number;
  userId: number;
  frontendUrl: string;
  overrides: DcMappingOverrides;
  lookups: DcLookups;
}

export interface DealersCloudClient {
  searchLeads(filter: Record<string, unknown>): Promise<unknown>;
  getDeals(filter: Record<string, unknown>): Promise<unknown>;
  getDeal(dealId: number): Promise<unknown>;
  getLead(customerId: number): Promise<unknown>;
  getVehicles(query: { vin?: string; stockNumber?: string }): Promise<unknown>;
  getCreditApplication(customerId: number, coBuyerId: number): Promise<unknown>;
  getAppraisalRequests(applicantId: number): Promise<unknown>;
  saveCustomer(body: unknown): Promise<unknown>;
  saveCreditApplication(body: unknown): Promise<unknown>;
  saveAppraisalRequest(body: unknown): Promise<unknown>;
  saveDeal(body: unknown): Promise<unknown>;
  saveNote(body: unknown): Promise<unknown>;
  fetchLookups(): Promise<DcLookups>;
}

export interface LedgerSnapshot {
  customerId: number | null;
  coBuyerId: number | null;
  dealId: number | null;
  creditApplicationId: number | null;
  steps: Partial<Record<PushStep, StepState>>;
  sentKeys: string[];
}

/**
 * Per-deal step ledger. markCreateSent is the idempotency claim for one
 * create. It must commit before the HTTP create and must not be called again
 * for that step. A false return means a create was already sent: the caller
 * re-searches and does not post.
 */
export interface StepLedger {
  snapshot(): LedgerSnapshot;
  /** True when this step, or this exact create key, was already sent. */
  wasSent(step: PushStep, key: string): boolean;
  markCreateSent(step: PushStep, key: string): Promise<boolean> | boolean;
  markConfirmed(step: PushStep, id: number | null, decision: MatchAction): Promise<void> | void;
}

export interface DealLock {
  claim(token: string, ttlMs: number): Promise<boolean> | boolean;
  release(token: string): Promise<void> | void;
}

export interface PushOutcome {
  status: PushStatus | 'skipped';
  matchDecision: MatchAction;
  customer: MatchDecision;
  coBuyer: MatchDecision | null;
  dealMatch: MatchDecision;
  conflicts: Conflict[];
  /** Always redacted. Safe to store and show to admins. */
  payloads: Record<string, unknown>;
  unmapped: string[];
  dcCustomerId: number | null;
  dcCoBuyerId: number | null;
  dcDealId: number | null;
  dcVehicleId: number | null;
  dcCreditApplicationId: number | null;
  lastError?: string;
  heldByAllowlist: boolean;
  blockedByLock: boolean;
  retryable: boolean;
  writes: string[];
  steps: Partial<Record<PushStep, StepState>>;
  dryRun: boolean;
}
