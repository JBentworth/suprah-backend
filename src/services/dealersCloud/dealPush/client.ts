/**
 * DealersCloud HTTP client.
 *
 * The token call is an OAuth2 password grant. DC does not document the grant,
 * so the grant function is replaceable without touching the rest of the push.
 * Tokens and passwords are never written to the log.
 */
import { apiBaseUrl, dealershipIdFromEnv, apiUserIdFromEnv } from './config';
import { namedIds } from './lookups';
import { emptyLookups } from './config';
import type { DealersCloudClient, DcLookups } from './types';

export interface TokenGrantInput {
  tokenUrl: string;
  username: string;
  password: string;
  fetchImpl: typeof fetch;
}

export type TokenGrant = (input: TokenGrantInput) => Promise<{ accessToken: string; expiresInSec: number }>;

export function passwordGrantForm(username: string, password: string): URLSearchParams {
  return new URLSearchParams({ grant_type: 'password', username, password });
}

export function readAccessToken(body: unknown): { accessToken: string; expiresInSec: number } | null {
  if (!body || typeof body !== 'object') return null;
  const rec = body as Record<string, unknown>;
  const accessToken = String(rec.access_token || rec.token || '').trim();
  if (!accessToken) return null;
  const expires = Number(rec.expires_in);
  return { accessToken, expiresInSec: Number.isFinite(expires) && expires > 0 ? expires : 3600 };
}

export const oauth2PasswordGrant: TokenGrant = async ({ tokenUrl, username, password, fetchImpl }) => {
  const response = await fetchImpl(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: passwordGrantForm(username, password),
  });
  if (!response.ok) throw new Error(`DealersCloud token request failed (${response.status})`);
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new Error('DealersCloud token response was not JSON');
  }
  const token = readAccessToken(parsed);
  if (!token) throw new Error('DealersCloud token response had no access_token');
  return token;
};

export interface HttpClientOptions {
  grant?: TokenGrant;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  username?: string;
  password?: string;
  dealershipId?: number;
  userId?: number;
  employeeTypes?: number[];
}

export function createHttpDealersCloudClient(options: HttpClientOptions = {}): DealersCloudClient {
  const grant = options.grant || oauth2PasswordGrant;
  const fetchImpl = options.fetchImpl || fetch;
  const baseUrl = (options.baseUrl || apiBaseUrl()).replace(/\/+$/, '');
  const username = options.username ?? String(process.env.DEALERSCLOUD_API_USERNAME || '');
  const password = options.password ?? String(process.env.DEALERSCLOUD_API_PASSWORD || '');
  const dealershipId = options.dealershipId ?? dealershipIdFromEnv();
  const userId = options.userId ?? apiUserIdFromEnv();
  let cached: { token: string; until: number } | null = null;

  async function token(): Promise<string> {
    if (cached && cached.until > Date.now()) return cached.token;
    const issued = await grant({
      tokenUrl: `${baseUrl}/token`,
      username,
      password,
      fetchImpl,
    });
    cached = { token: issued.accessToken, until: Date.now() + Math.max(30, issued.expiresInSec - 60) * 1000 };
    return issued.accessToken;
  }

  async function request(method: string, path: string, query: Record<string, unknown>, body?: unknown): Promise<unknown> {
    const url = new URL(`${baseUrl}/${path.replace(/^\/+/, '')}`);
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.set(key, String(value));
    }
    const accessToken = await token();
    const response = await fetchImpl(url.toString(), {
      method,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`DealersCloud ${method} ${path} failed (${response.status})`);
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  const q = (extra: Record<string, unknown> = {}) => ({ DealershipID: dealershipId, ...extra });

  return {
    searchLeads(filter) {
      return request('POST', 'api/CRM/SearchCRMLeads', q({ PageSize: 25, StartIndex: 0 }), { ...filter, DealershipID: dealershipId, UserID: userId });
    },
    getDeals(filter) {
      return request('POST', 'api/Deal/GetDeals', q(), { ...filter, DealershipID: dealershipId });
    },
    getDeal(dealId) {
      return request('GET', 'api/Deal/GetDeal', q({ DealID: dealId }));
    },
    getLead(customerId) {
      return request('GET', 'api/CRM/GetLeadDTO', q({ CustomerID: customerId, UserID: userId }));
    },
    getVehicles(query) {
      return request('GET', 'api/Vehicle/GetAllVehicles', q({ VIN: query.vin, StockNumber: query.stockNumber }));
    },
    getCreditApplication(customerId, coBuyerId) {
      return request('GET', 'api/CRM/GetCreditApplication', q({ CustomerID: customerId, CoBuyerID: coBuyerId || 0 }));
    },
    getAppraisalRequests(applicantId) {
      return request('GET', 'api/CRM/GetAppraisalRequest', q({ ApplicantID: applicantId }));
    },
    saveCustomer(body) {
      return request('POST', 'api/CRM/SaveCustomer', q(), body);
    },
    saveCreditApplication(body) {
      return request('POST', 'api/CRM/SaveCreditApplication', q(), body);
    },
    saveAppraisalRequest(body) {
      return request('POST', 'api/CRM/SaveAppraisalRequest', q(), body);
    },
    saveDeal(body) {
      return request('POST', 'api/Deal/SaveDeal', q(), body);
    },
    saveNote(body) {
      return request('POST', 'api/CRM/SaveNote', {}, body);
    },
    async fetchLookups() {
      const lists = emptyLookups();
      const take = async (path: string, query: Record<string, unknown>, assign: (rows: NamedSafe) => void) => {
        try {
          assign(namedIds(await request('GET', path, query)));
        } catch {
          /* one list failing leaves that map empty; the push will not guess an id */
        }
      };
      await take('api/CRM/GetLeadStatus', {}, (rows) => { lists.customerStatuses = rows; });
      await take('api/Deal/GetDealershipFee', q(), (rows) => { lists.feeCategories = rows; });
      await take('api/Deal/GetDealAfterMarketProductTypeList', q(), (rows) => { lists.afterMarketTypes = rows; });
      await take('api/Deal/GetDealBusinessNameListByMultipleTypes', q(), (rows) => { lists.lienHolders = rows; });
      const types = options.employeeTypes?.length ? options.employeeTypes : [1, 2, 3];
      const employees: NamedSafe = [];
      for (const type of types) {
        try {
          employees.push(...namedIds(await request('GET', 'api/Deal/GetDealEmployeesByTypeMasterList', q({ _enumEmployeeType: type }))));
        } catch {
          /* try the next employee type */
        }
      }
      lists.employees = dedupe(employees);
      try {
        const statuses = namedIds(await request('GET', 'api/Deal/GetDealDealershipListTypeMasterList', q({ _DealershipListType: 1 })));
        lists.dealStatuses = statuses;
      } catch {
        /* Prospect stays unmapped until an admin sets it */
      }
      try {
        lists.leadSources = namedIds(await request('GET', 'api/CRM/GetCRMFilterList', q({ _CRMFilterType: 1 })));
      } catch {
        /* lead source stays unmapped */
      }
      return lists;
    },
  };
}

type NamedSafe = { id: number; name: string }[];

function dedupe(rows: NamedSafe): NamedSafe {
  const seen = new Set<number>();
  return rows.filter((row) => (seen.has(row.id) ? false : (seen.add(row.id), true)));
}
