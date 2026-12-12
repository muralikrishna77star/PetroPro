import { clearSession, getSession, saveSession } from "./auth";
import { API_URL } from "./config";
import type {
  AppUser,
  AuditLog,
  BackupFile,
  Bill,
  BillLine,
  CashierSalesRow,
  BillNumbering,
  CloseDaySales,
  CloseDaySettings,
  CloseDaySummary,
  CustomerItem,
  CommunicationChannel,
  CommunicationLogEntry,
  CommunicationSettings,
  CommunicationStatus,
  Customer,
  CustomerLoginResponse,
  CustomerStatement,
  CustomerStatementQuery,
  DailyCreditAccount,
  DailyCreditorSummary,
  DailyCreditStatus,
  SettlementPlan,
  FinYear,
  Granularity,
  Group,
  GroupItemSalesRow,
  GroupSalesRow,
  GstSummaryRow,
  TaxBillLineRow,
  TaxItemRow,
  TaxPeriodRow,
  SaleType,
  TaxRateFilter,
  HsnSalesRow,
  Item,
  ItemInput,
  ItemSalesRow,
  LedgerEntry,
  LoginResponse,
  MileageEntry,
  MileageReport,
  MileageReportRow,
  Order,
  OrderLine,
  PendingTransaction,
  Pump,
  PumpNozzle,
  PumpLayoutPump,
  PumpNozzleInput,
  PumpReading,
  PumpReadingContext,
  PumpReadingDay,
  PumpReadingInput,
  ReadingShift,
  Tank,
  TankInput,
  TankChartPoint,
  DipReading,
  DipReadingInput,
  DailyMis,
  AutoCashSaleBill,
  PumpReconciliationRow,
  PublicInvoice,
  Purchase,
  PurchaseGroupItemRow,
  RateChange,
  Receipt,
  Role,
  SettingKey,
  Settings,
  SettleResponse,
  ShareLinkResponse,
  Shift,
  StockRow,
  StockSummaryRow,
  Tenant,
  Vehicle,
  VehicleMergeResult,
  VehicleNearMatchGroup,
  VehicleSalesRow,
  TechDashboard,
  TechService,
  TechAlert,
  TechSubscriptionInput,
  TechSubscriptionRecord,
  TechProviderCheck,
  SubscriptionStatus,
  BillingStatus,
  BillingFrequency,
  AutoRenew,
  TechCategory,
  TechCostModel,
  LegacyImportReport,
  LegacyRefreshJob,
  VehicleNearMatchPage,
  PaperBytes,
  PrintJob,
  PrintJobStatus,
  PrintStation,
  StationTest,
  StationWork,
  PrintPayload,
  ReceiptSettings,
  TerminalPrinterSettings,
} from "@petropro/shared-types";

export type {
  TechDashboard,
  TechService,
  TechAlert,
  TechSubscriptionInput,
  TechSubscriptionRecord,
  TechProviderCheck,
  SubscriptionStatus,
  BillingStatus,
  BillingFrequency,
  AutoRenew,
  TechCategory,
  TechCostModel,
  AppUser,
  AuditLog,
  BackupFile,
  Bill,
  BillLine,
  CashierSalesRow,
  BillNumbering,
  CloseDaySales,
  CloseDaySettings,
  CloseDaySummary,
  CustomerItem,
  CommunicationChannel,
  CommunicationLogEntry,
  CommunicationSettings,
  CommunicationStatus,
  Customer,
  CustomerLoginResponse,
  CustomerStatement,
  CustomerStatementQuery,
  DailyCreditAccount,
  DailyCreditorSummary,
  DailyCreditStatus,
  SettlementPlan,
  FinYear,
  Granularity,
  Group,
  GroupItemSalesRow,
  GroupSalesRow,
  GstSummaryRow,
  TaxBillLineRow,
  TaxItemRow,
  TaxPeriodRow,
  SaleType,
  TaxRateFilter,
  HsnSalesRow,
  Item,
  ItemInput,
  ItemSalesRow,
  LedgerEntry,
  LoginResponse,
  MileageEntry,
  MileageReport,
  MileageReportRow,
  Order,
  OrderLine,
  PendingTransaction,
  Pump,
  PumpNozzle,
  PumpLayoutPump,
  PumpNozzleInput,
  PumpReading,
  PumpReadingContext,
  PumpReadingDay,
  PumpReadingInput,
  ReadingShift,
  Tank,
  TankInput,
  TankChartPoint,
  DipReading,
  DipReadingInput,
  DailyMis,
  AutoCashSaleBill,
  PumpReconciliationRow,
  PublicInvoice,
  Purchase,
  PurchaseGroupItemRow,
  RateChange,
  Receipt,
  Role,
  SettingKey,
  Settings,
  SettleResponse,
  ShareLinkResponse,
  Shift,
  StockRow,
  StockSummaryRow,
  Tenant,
  Vehicle,
  VehicleMergeResult,
  VehicleNearMatchGroup,
  VehicleSalesRow,
};

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

/** The API's session routes, through this site's own origin (next.config.ts). */
const SESSION_API = "/session-api";

let refreshInFlight: Promise<string | null> | null = null;

/** Sends the session's refresh cookie for a new access token. Null means the session has ended;
 *  anything transient (offline, the API restarting) rejects instead, so nobody gets signed out by it. */
async function requestNewAccessToken(staleToken: string): Promise<string | null> {
  const current = getSession();
  if (!current) return null;
  if (current.token !== staleToken) return current.token; // another tab already renewed it

  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${SESSION_API}/refresh`, { method: "POST" });
    if (res.ok) {
      const { token, user } = (await res.json()) as LoginResponse;
      saveSession({ token, userId: user.user_id, name: user.name, role: user.role, billingOnly: user.billing_only === true });
      return token;
    }
    if (res.status === 401) return null;
    if (res.status !== 409) throw new ApiError(res.statusText || "Could not renew the session", res.status);
    await new Promise((resolve) => setTimeout(resolve, 500)); // another tab is mid-renewal
  }
  throw new ApiError("Could not renew the session", 409);
}

/** One renewal at a time, across all of this browser's tabs where it supports locks. */
function renewAccessToken(staleToken: string): Promise<string | null> {
  const run = async () =>
    navigator.locks
      ? ((await navigator.locks.request("petropro.refresh", () => requestNewAccessToken(staleToken))) as string | null)
      : requestNewAccessToken(staleToken);
  const renewal: Promise<string | null> = refreshInFlight ?? run().finally(() => {
    refreshInFlight = null;
  });
  refreshInFlight = renewal;
  return renewal;
}

function sessionEnded(): void {
  clearSession();
  if (window.location.pathname !== "/login") window.location.assign("/login?error=session_expired");
}

/**
 * fetch with a staff access token. Always sends the newest token, not the one a page captured when
 * it opened, and on a 401 renews it once and retries, so the short token lifetime stays invisible.
 * Customer and QR-link tokens are other audiences with no session behind them: `/customer/` calls pass through.
 */
export async function authedFetch(url: string, token: string, init: RequestInit = {}): Promise<Response> {
  const isStaffCall = !url.startsWith(`${API_URL}/customer/`);
  const send = (bearer: string) =>
    fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${bearer}` } });

  const bearer = isStaffCall ? (getSession()?.token ?? token) : token;
  const res = await send(bearer);
  if (res.status !== 401 || !isStaffCall) return res;

  const renewed = await renewAccessToken(bearer);
  if (renewed) return send(renewed);
  sessionEnded();
  return res;
}

async function request<T>(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<T> {
  const init: RequestInit = {
    method: options.method ?? "GET",
    // Only with a body: Fastify answers 400 to a JSON content type on an empty DELETE.
    headers: options.body !== undefined ? { "Content-Type": "application/json" } : {},
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  };
  const url = `${API_URL}${path}`;
  const res = options.token ? await authedFetch(url, options.token, init) : await fetch(url, init);

  const data = await res.json().catch(() => undefined);
  if (!res.ok) {
    throw new ApiError((data as { error?: string })?.error ?? res.statusText, res.status);
  }
  return data as T;
}

/** A call that starts a session: same-origin, so the browser accepts the refresh cookie it sets. */
async function sessionRequest(path: string, body: unknown): Promise<LoginResponse> {
  const res = await fetch(`${SESSION_API}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => undefined);
  if (!res.ok) throw new ApiError((data as { error?: string })?.error ?? res.statusText, res.status);
  return data as LoginResponse;
}

/** The API expects the JWT in an Authorization header, so plain <a href> downloads won't
 *  authenticate — fetch as a blob and hand the browser an object URL instead. */
export async function downloadAuthed(
  url: string,
  token: string,
  filename: string,
  mode: "open" | "save" = "save",
): Promise<void> {
  const res = await authedFetch(url, token);
  if (!res.ok) throw new ApiError("Download failed", res.status);
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  if (mode === "open") {
    window.open(objectUrl, "_blank");
  } else {
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    link.click();
  }
  setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
}

/** The raw file is the request body, so a whole table isn't re-encoded on its way up. */
async function sendLegacyFile(path: string, token: string, file: File, params: Record<string, string> = {}): Promise<LegacyImportReport> {
  const query = new URLSearchParams({ filename: file.name, ...params });
  const res = await authedFetch(`${API_URL}/legacy-import/${path}?${query}`, token, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  });
  const data = await res.json().catch(() => undefined);
  if (!res.ok) throw new ApiError((data as { error?: string })?.error ?? res.statusText, res.status);
  return data as LegacyImportReport;
}

function statementParams(query: CustomerStatementQuery): URLSearchParams {
  const params = new URLSearchParams({ from: query.from, to: query.to });
  if (query.vehicleNo) params.set("vehicle_no", query.vehicleNo);
  if (query.groupByVehicle) params.set("group_by_vehicle", "1");
  if (query.withOpening) params.set("with_opening", "1");
  return params;
}

/** A report's query string, with `sale_type` only when one sale type is chosen. */
function reportParams(values: Record<string, string>, saleType?: SaleType | null): URLSearchParams {
  const params = new URLSearchParams(values);
  if (saleType) params.set("sale_type", saleType);
  return params;
}

export const api = {
  login: (user_id: string, password: string) => sessionRequest("/login", { user_id, password }),

  /** Finishes a Google sign-in for a user whose Google account is already linked. */
  googleExchange: (ticket: string) => sessionRequest("/google/exchange", { ticket }),

  /** First sign-in with a Google account: links it once the PetroPro password is confirmed. */
  googleLink: (ticket: string, password: string) => sessionRequest("/google/link", { ticket, password }),

  /** Ends this device's session on the server, so its cookie stops working even if copied. */
  logout: () => fetch(`${SESSION_API}/logout`, { method: "POST" }),

  listItems: (token: string) => request<Item[]>("/items", { token }),

  createItem: (token: string, body: ItemInput) => request<Item>("/items", { method: "POST", token, body }),

  updateItem: (token: string, code: string, body: Omit<ItemInput, "code">) =>
    request<Item>(`/items/${code}`, { method: "PUT", token, body }),

  listGroups: (token: string) => request<Group[]>("/groups", { token }),

  createGroup: (token: string, body: Group) => request<Group>("/groups", { method: "POST", token, body }),

  updateGroup: (token: string, code: string, name: string) =>
    request<Group>(`/groups/${code}`, { method: "PUT", token, body: { name } }),

  listPumps: (token: string) => request<Pump[]>("/pumps", { token }),

  createPump: (token: string, body: Pump) => request<Pump>("/pumps", { method: "POST", token, body }),

  updatePump: (token: string, code: string, changes: { name?: string; active?: boolean }) =>
    request<Pump>(`/pumps/${code}`, { method: "PUT", token, body: changes }),

  listNozzles: (token: string) => request<PumpNozzle[]>("/pumps/nozzles", { token }),

  /** A starter layout from the station's own fuel items, for the owner to edit before creating it. */
  getPumpTemplate: (token: string) => request<PumpLayoutPump[]>("/pumps/template", { token }),

  /** Creates pumps with their nozzles, all or none. */
  createPumpLayout: (token: string, pumps: PumpLayoutPump[]) =>
    request<Pump[]>("/pumps/setup", { method: "POST", token, body: { pumps } }),

  createNozzle: (token: string, pumpCode: string, body: PumpNozzleInput) =>
    request<PumpNozzle>(`/pumps/${encodeURIComponent(pumpCode)}/nozzles`, { method: "POST", token, body }),

  updateNozzle: (token: string, id: number, body: PumpNozzleInput) =>
    request<PumpNozzle>(`/pumps/nozzles/${id}`, { method: "PUT", token, body }),

  getPumpReadingContext: (token: string) => request<PumpReadingContext>("/pump-readings/context", { token }),

  recordPumpReading: (token: string, body: PumpReadingInput) =>
    request<PumpReading>("/pump-readings", { method: "POST", token, body }),

  /** One business date's readings, meter-vs-billed check and unread nozzles; today's by default. */
  getPumpReadingDay: (token: string, date?: string) =>
    request<PumpReadingDay>(`/pump-readings${date ? `?date=${date}` : ""}`, { token }),

  voidPumpReading: (token: string, id: number, reason: string) =>
    request<PumpReading>(`/pump-readings/${id}/void`, { method: "POST", token, body: { reason } }),

  /** Shift names in order, each with an optional start time ('HH:MM') that splits bills by shift. */
  updateReadingShifts: (token: string, shifts: ReadingShift[]) =>
    request<{ shifts: string[]; shift_times: ReadingShift[] }>("/pump-readings/shifts", { method: "PUT", token, body: { shifts } }),

  listTanks: (token: string) => request<Tank[]>("/tanks", { token }),

  createTank: (token: string, body: TankInput) => request<Tank>("/tanks", { method: "POST", token, body }),

  updateTank: (token: string, code: string, body: TankInput) =>
    request<Tank>(`/tanks/${encodeURIComponent(code)}`, { method: "PUT", token, body }),

  getTankChart: (token: string, code: string) => request<TankChartPoint[]>(`/tanks/${encodeURIComponent(code)}/chart`, { token }),

  /** Replaces the whole chart; an empty list removes it. */
  saveTankChart: (token: string, code: string, points: TankChartPoint[]) =>
    request<TankChartPoint[]>(`/tanks/${encodeURIComponent(code)}/chart`, { method: "PUT", token, body: { points } }),

  recordDipReading: (token: string, body: DipReadingInput) =>
    request<DipReading>("/dip-readings", { method: "POST", token, body }),

  voidDipReading: (token: string, id: number, reason: string) =>
    request<DipReading>(`/dip-readings/${id}/void`, { method: "POST", token, body: { reason } }),

  dipReadingPhoto: async (token: string, id: number): Promise<string> => {
    const res = await authedFetch(`${API_URL}/dip-readings/${id}/photo`, token);
    if (!res.ok) throw new ApiError("Could not load the photo", res.status);
    return URL.createObjectURL(await res.blob());
  },

  /** The Daily MIS for a date and a reading shift; an empty shift is the whole day. */
  getDailyMis: (token: string, date: string, shift: string) =>
    request<DailyMis>(`/daily-mis?${new URLSearchParams({ date, shift })}`, { token }),

  downloadDailyMis: (token: string, date: string, shift: string) =>
    downloadAuthed(
      `${API_URL}/daily-mis.xlsx?${new URLSearchParams({ date, shift })}`,
      token,
      `daily-mis-${date}${shift ? `-${shift.replace(/[^A-Za-z0-9]+/g, "-")}` : ""}.xlsx`,
    ),

  autoCashSale: (token: string, date: string, shift: string) =>
    request<{ bills: AutoCashSaleBill[] }>("/daily-mis/auto-cash-sale", { method: "POST", token, body: { date, shift } }),

  /** The meter photo, as an object URL the caller revokes. It needs the staff token, so an <img src>
   *  straight at the API wouldn't load. */
  pumpReadingPhoto: async (token: string, id: number): Promise<string> => {
    const res = await authedFetch(`${API_URL}/pump-readings/${id}/photo`, token);
    if (!res.ok) throw new ApiError("Could not load the photo", res.status);
    return URL.createObjectURL(await res.blob());
  },

  listUsers: (token: string) => request<AppUser[]>("/users", { token }),

  unlinkGoogle: (token: string, userId: string) =>
    request<{ ok: true }>(`/users/${userId}/google-link`, { method: "DELETE", token }),

  createUser: (token: string, body: { user_id: string; name: string; role: Role; email?: string | null; billing_only?: boolean }) =>
    request<AppUser & { temporaryPassword?: string }>("/users", { method: "POST", token, body }),

  updateUser: (token: string, userId: string, body: { name: string; role: Role; email?: string | null; billing_only?: boolean }) =>
    request<AppUser>(`/users/${userId}`, { method: "PUT", token, body }),

  deactivateUser: (token: string, userId: string) =>
    request<AppUser>(`/users/${userId}/deactivate`, { method: "POST", token, body: {} }),

  reactivateUser: (token: string, userId: string) =>
    request<AppUser>(`/users/${userId}/reactivate`, { method: "POST", token, body: {} }),

  /** Sets `password`, or makes one up when it's left out, and signs the user out everywhere. */
  resetUserPassword: (token: string, userId: string, password?: string) =>
    request<{ user_id: string; temporaryPassword: string; signedOut: number }>(`/users/${encodeURIComponent(userId)}/reset-password`, {
      method: "POST",
      token,
      body: password ? { password } : {},
    }),

  /** A cashier's or pump attendant's password, for the owner and Super Admin. Null when it was set
   *  before passwords were kept: resetting or changing it makes it viewable. */
  getUserPassword: (token: string, userId: string) =>
    request<{ user_id: string; password: string | null }>(`/users/${encodeURIComponent(userId)}/password`, { token }),

  listPendingTransactions: (token: string) =>
    request<PendingTransaction[]>("/pending-transactions", { token }),

  createPendingTransaction: (
    token: string,
    body: {
      vehicle_no: string;
      item_code: string;
      qty?: number;
      amount?: number;
      odometer?: number;
      client_ref?: string;
      pump_code?: string;
      payment_type?: "upi";
    },
  ) => request<PendingTransaction>("/pending-transactions", { method: "POST", token, body }),

  settleBill: (
    token: string,
    body: { pendingId: number; paymentType: string; extraLines?: { item_code: string; qty: number }[]; expectedTotal?: number },
  ) => request<SettleResponse>("/bills/settle", { method: "POST", token, body }),

  createWalkInBill: (
    token: string,
    body: {
      paymentType: string;
      customerCode?: string;
      vehicleNo?: string;
      orderNo?: string;
      fulfillOrderNo?: number;
      pumpCode?: string;
      clientRef?: string;
      /** The total on screen: refused if a price change means the bill would come to another amount. */
      expectedTotal?: number;
      lines: {
        item_code: string;
        qty: number;
        /** A sale made by rupees: billed at exactly this, with the quantity worked out from it. */
        amount?: number;
        /** The rate charged on a bill made offline. The server checks it was a real one. */
        rate?: number;
        odometer?: number;
        odometerOpening?: number;
        orderLineId?: number;
      }[];
    },
  ) => request<SettleResponse>("/bills", { method: "POST", token, body }),

  getBill: (token: string, billNo: number) => request<SettleResponse>(`/bills/${billNo}`, { token }),

  /** Bills printed with this number (Cash and Credit, and each financial year, count separately). */
  findBillsByNumber: (token: string, number: number) => request<Bill[]>(`/bills/find?number=${number}`, { token }),

  getBillNumbering: (token: string) => request<BillNumbering>("/bill-numbering", { token }),

  setBillNumbering: (token: string, mode: BillNumbering["mode"]) =>
    request<BillNumbering>("/bill-numbering", { method: "PUT", token, body: { mode } }),

  getRecentBills: (token: string, limit = 5) => request<Bill[]>(`/bills/recent?limit=${limit}`, { token }),

  getLastBill: (token: string, filter: { vehicleNo?: string; customerCode?: string }) => {
    const params = new URLSearchParams();
    if (filter.vehicleNo) params.set("vehicle_no", filter.vehicleNo);
    if (filter.customerCode) params.set("customer_code", filter.customerCode);
    return request<SettleResponse>(`/bills/last?${params}`, { token });
  },

  cancelBill: (token: string, billNo: number) => request<Bill>(`/bills/${billNo}/cancel`, { method: "POST", token }),

  /** Cash → Daily Credit under a Daily Creditor, or an unpaid Daily Credit bill back to Cash. */
  moveBillSaleType: (token: string, billNo: number, to: "daily_credit" | "cash", customerCode?: string) =>
    request<Bill>(`/bills/${billNo}/sale-type`, { method: "POST", token, body: { to, customerCode } }),

  invoicePdfUrl: (billNo: number) => `${API_URL}/bills/${billNo}/pdf`,

  getShareLink: (token: string, billNo: number) =>
    request<ShareLinkResponse>(`/bills/${billNo}/share-link`, { token }),

  listCustomers: (token: string) => request<Customer[]>("/customers", { token }),

  getCustomer: (token: string, code: string) => request<Customer>(`/customers/${code}`, { token }),

  createCustomer: (
    token: string,
    body: {
      code: string;
      name: string;
      credit_limit?: number;
      service_charge?: number;
      email?: string;
      phone?: string;
      customer_category?: "credit" | "daily";
    },
  ) => request<Customer>("/customers", { method: "POST", token, body }),

  updateCustomer: (
    token: string,
    code: string,
    body: {
      name: string;
      address?: string | null;
      print_name?: string | null;
      phone?: string | null;
      credit_limit?: number;
      service_charge?: number;
      tin_no?: string | null;
      gst_no?: string | null;
      email?: string | null;
      joined_on?: string | null;
      customer_category?: "credit" | "daily";
    },
  ) => request<Customer>(`/customers/${code}`, { method: "PUT", token, body }),

  setCustomerReportStyle: (token: string, code: string, report_style: "legacy" | "modern") =>
    request<Customer>(`/customers/${code}/report-style`, { method: "PUT", token, body: { report_style } }),

  /** Sets a customer's portal password: the one typed, or a generated one when left blank. */
  setCustomerPassword: (token: string, code: string, password?: string) =>
    request<{ code: string; password: string }>(`/customers/${code}/set-password`, {
      method: "POST",
      token,
      body: password ? { password } : {},
    }),

  /** The customer's portal password, for the owner or Super Admin to look up (each look is audited).
   *  `password` is null when none is set, or it was set before passwords were kept. */
  getCustomerPassword: (token: string, code: string) =>
    request<{ code: string; set: boolean; password: string | null }>(`/customers/${code}/password`, { token }),

  setOpeningBalance: (token: string, code: string, body: { op_date: string; op_balance: number }) =>
    request(`/customers/${code}/opening-balance`, { method: "POST", token, body }),

  /** A customer's pending orders (open/partially served) — used by the Billing page's Pending
   *  Order section when fulfilling a Credit sale. */
  listCustomerOrders: (token: string, customerCode: string) =>
    request<Order[]>(`/orders?customer_code=${customerCode}`, { token }),

  listPurchases: (token: string, itemCode?: string) =>
    request<Purchase[]>(`/purchases${itemCode ? `?item_code=${itemCode}` : ""}`, { token }),

  createPurchase: (
    token: string,
    body: { item_code: string; qty: number; value: number; invoice_no?: string },
  ) => request<Purchase>("/purchases", { method: "POST", token, body }),

  listRateChanges: (token: string, pendingOnly?: boolean) =>
    request<RateChange[]>(`/rate-changes${pendingOnly ? "?pending=true" : ""}`, { token }),

  createRateChange: (token: string, body: { item_code: string; rate: number; scheduled_on: string }) =>
    request<RateChange>("/rate-changes", { method: "POST", token, body }),

  applyDueRateChanges: (token: string) =>
    request<RateChange[]>("/rate-changes/apply-due", { method: "POST", token, body: {} }),

  deleteRateChange: (token: string, id: number) =>
    request<void>(`/rate-changes/${id}`, { method: "DELETE", token }),

  listReceipts: (token: string, customerCode: string) =>
    request<Receipt[]>(`/receipts?customer_code=${customerCode}`, { token }),

  createReceipt: (
    token: string,
    body: { customer_code: string; amount: number; mode: string; cheque_no?: string; bank_name?: string },
  ) => request<Receipt>("/receipts", { method: "POST", token, body }),

  receiptPdfUrl: (recNo: number) => `${API_URL}/receipts/${recNo}/pdf`,

  /** Daily Credit (Cash → Daily Credit): a Daily Creditor's position before a sale of `amount`. */
  getDailyCreditStatus: (token: string, code: string, amount: number) =>
    request<DailyCreditStatus>(`/customers/${encodeURIComponent(code)}/daily-credit?amount=${amount}`, { token }),

  listDailyCreditors: (token: string) => request<DailyCreditorSummary[]>("/daily-credit", { token }),

  getDailyCreditAccount: (token: string, code: string) =>
    request<DailyCreditAccount>(`/daily-credit/${encodeURIComponent(code)}`, { token }),

  /** What a payment would settle, oldest bills first (or `billNos` first), before it's saved. */
  planDailyCreditPayment: (token: string, code: string, amount: number, billNos: number[]) =>
    request<SettlementPlan>(
      `/daily-credit/${encodeURIComponent(code)}/plan?${new URLSearchParams({ amount: String(amount), bills: billNos.join(",") })}`,
      { token },
    ),

  recordDailyCreditPayment: (
    token: string,
    code: string,
    body: { amount: number; mode: string; cheque_no?: string; bank_name?: string; bill_nos: number[] },
  ) =>
    request<{ receipt: Receipt; settlement: SettlementPlan | null }>(`/daily-credit/${encodeURIComponent(code)}/payments`, {
      method: "POST",
      token,
      body,
    }),

  getCustomerLedger: (token: string, code: string, from?: string, to?: string) => {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    return request<LedgerEntry[]>(`/reports/customers/${code}/ledger?${params}`, { token });
  },

  getCustomerStatement: (token: string, code: string, query: CustomerStatementQuery) =>
    request<CustomerStatement>(`/reports/customers/${encodeURIComponent(code)}/statement?${statementParams(query)}`, {
      token,
    }),

  customerStatementPdfUrl: (code: string, query: CustomerStatementQuery) =>
    `${API_URL}/reports/customers/${encodeURIComponent(code)}/statement.pdf?${statementParams(query)}`,

  getStockReport: (token: string, from: string, to: string, itemCode?: string) => {
    const params = new URLSearchParams({ from, to });
    if (itemCode) params.set("item_code", itemCode);
    return request<StockRow[]>(`/reports/stock?${params}`, { token });
  },

  getStockSummary: (token: string, from: string, to: string, granularity: Granularity, itemCode?: string) => {
    const params = new URLSearchParams({ from, to, granularity });
    if (itemCode) params.set("item_code", itemCode);
    return request<StockSummaryRow[]>(`/reports/stock-summary?${params}`, { token });
  },

  getPurchaseReport: (token: string, from: string, to: string, itemCode?: string) => {
    const params = new URLSearchParams({ from, to });
    if (itemCode) params.set("item_code", itemCode);
    return request<Purchase[]>(`/reports/purchases?${params}`, { token });
  },

  getPurchasesByGroup: (token: string, from: string, to: string, granularity: Granularity) =>
    request<PurchaseGroupItemRow[]>(
      `/reports/purchases-by-group?from=${from}&to=${to}&granularity=${granularity}`,
      { token },
    ),

  getCustomerMileage: (token: string, code: string, query: CustomerStatementQuery) =>
    request<MileageReport>(`/reports/customers/${encodeURIComponent(code)}/mileage?${statementParams(query)}`, { token }),

  getMileageReport: (token: string, query: { vehicleNo: string; from: string; to: string; match: "exact" | "contains" }) =>
    request<MileageReport>(`/reports/mileage?${new URLSearchParams({ vehicle_no: query.vehicleNo, from: query.from, to: query.to, match: query.match })}`, { token }),

  getSalesReport: (
    token: string,
    groupBy: "item" | "cashier" | "group" | "group-items" | "hsn",
    from: string,
    to: string,
    granularity: Granularity,
    saleType?: SaleType | null,
  ) =>
    request<(ItemSalesRow | CashierSalesRow | GroupSalesRow | GroupItemSalesRow | HsnSalesRow)[]>(
      `/reports/sales?${reportParams({ groupBy, from, to, granularity }, saleType)}`,
      { token },
    ),

  getBillRegister: (token: string, from: string, to: string, status?: string, saleType?: SaleType | null) => {
    const params = reportParams({ from, to }, saleType);
    if (status) params.set("status", status);
    return request<Bill[]>(`/reports/bills?${params}`, { token });
  },

  getVehicleSales: (token: string, from: string, to: string, saleType?: SaleType | null) =>
    request<VehicleSalesRow[]>(`/reports/vehicles?${reportParams({ from, to }, saleType)}`, { token }),

  getGstSummary: (token: string, from: string, to: string, granularity: Granularity, saleType?: SaleType | null) =>
    request<GstSummaryRow[]>(`/reports/gst?${reportParams({ from, to, granularity }, saleType)}`, { token }),

  gstExcelUrl: (from: string, to: string, granularity: Granularity, saleType?: SaleType | null) =>
    `${API_URL}/reports/gst.xlsx?${reportParams({ from, to, granularity }, saleType)}`,

  /** Petbill's Tax Reports menu: `bills` Day Tax Report, `items` Item-wise, `daily` Periodic
   *  (day-wise) and `monthly` Yearly (month-wise) summaries. */
  getTaxReport: <K extends "bills" | "items" | "daily" | "monthly">(
    token: string,
    kind: K,
    from: string,
    to: string,
    rate: TaxRateFilter,
    saleType?: SaleType | null,
  ) =>
    request<K extends "bills" ? TaxBillLineRow[] : K extends "items" ? TaxItemRow[] : TaxPeriodRow[]>(
      `/reports/tax/${kind}?${reportParams({ from, to, rate: String(rate) }, saleType)}`,
      { token },
    ),

  taxExcelUrl: (
    kind: "bills" | "items" | "daily" | "monthly",
    from: string,
    to: string,
    rate: TaxRateFilter,
    saleType?: SaleType | null,
  ) => `${API_URL}/reports/tax/${kind}.xlsx?${reportParams({ from, to, rate: String(rate) }, saleType)}`,

  getTenant: (token: string) => request<Tenant>("/tenant", { token }),

  updateTenant: (token: string, body: Tenant) => request<Tenant>("/tenant", { method: "PUT", token, body }),

  getSettings: (token: string) => request<Settings>("/settings", { token }),

  updateSettings: (token: string, body: Partial<Settings>) =>
    request<Settings>("/settings", { method: "PUT", token, body }),

  listShifts: (token: string) => request<Shift[]>("/shifts", { token }),

  getCurrentShift: (token: string) => request<Shift | null>("/shifts/current", { token }),

  openShift: (token: string, opening_cash: number) =>
    request<Shift>("/shifts/open", { method: "POST", token, body: { opening_cash } }),

  closeShift: (token: string, shiftId: number, body: { closing_cash: number; notes?: string }) =>
    request<Shift>(`/shifts/${shiftId}/close`, { method: "POST", token, body }),

  listAuditLogs: (token: string, filter: { userId?: string; entityType?: string } = {}) => {
    const params = new URLSearchParams();
    if (filter.userId) params.set("user_id", filter.userId);
    if (filter.entityType) params.set("entity_type", filter.entityType);
    return request<AuditLog[]>(`/audit-logs?${params}`, { token });
  },

  getFinYear: (token: string) => request<FinYear>("/fin-year", { token }),

  setFinYear: (token: string, fin_year_start: string) =>
    request<FinYear>("/fin-year", { method: "PUT", token, body: { fin_year_start } }),

  bulkTaxChange: (token: string, body: { tax_percent: number; group_code?: string }) =>
    request<Item[]>("/items/bulk-tax-change", { method: "POST", token, body }),

  previewLegacyFile: (token: string, file: File) => sendLegacyFile("preview", token, file),

  /** Folder refresh: each file goes up on its own, then a preview or the real run starts in the
   *  background and getLegacyRefresh checks on it. */
  uploadRefreshFile: async (token: string, session: string, file: File) => {
    const res = await authedFetch(
      `${API_URL}/legacy-refresh/${session}/files?${new URLSearchParams({ filename: file.name })}`,
      token,
      { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file },
    );
    const data = await res.json().catch(() => undefined);
    if (!res.ok) throw new ApiError((data as { error?: string })?.error ?? res.statusText, res.status);
  },

  startLegacyRefresh: (token: string, session: string, kind: "preview" | "commit", from: string) =>
    request<{ state: "running" }>(`/legacy-refresh/${session}/${kind}`, { method: "POST", token, body: { from } }),

  getLegacyRefresh: (token: string, session: string) => request<LegacyRefreshJob>(`/legacy-refresh/${session}`, { token }),

  discardLegacyRefresh: (token: string, session: string) =>
    request<{ ok: true }>(`/legacy-refresh/${session}`, { method: "DELETE", token }),

  commitLegacyFile: (token: string, file: File, withBackup: boolean) =>
    sendLegacyFile("commit", token, file, withBackup ? { backup: "1" } : {}),

  getReceiptSettings: (token: string) => request<ReceiptSettings>("/print/settings", { token }),

  saveReceiptSettings: (token: string, body: ReceiptSettings) =>
    request<ReceiptSettings>("/print/settings", { method: "PUT", token, body }),

  getTerminalPrinter: (token: string, terminalId: string) =>
    request<TerminalPrinterSettings>(`/print/terminals/${terminalId}`, { token }),

  saveTerminalPrinter: (token: string, terminalId: string, body: TerminalPrinterSettings) =>
    request<TerminalPrinterSettings>(`/print/terminals/${terminalId}`, { method: "PUT", token, body }),

  listPrintTerminals: (token: string) =>
    request<{ terminal_id: string; settings: TerminalPrinterSettings; updated_at: string }[]>("/print/terminals", { token }),

  testPrint: (token: string, settings: TerminalPrinterSettings) =>
    request<PrintPayload>("/print/test", { method: "POST", token, body: { settings } }),

  previewReceipt: (token: string, billNo: number, terminalId: string) =>
    request<PrintPayload>(`/bills/${billNo}/receipt?terminal_id=${terminalId}`, { token }),

  billReceiptPdfUrl: (billNo: number, terminalId: string) => `${API_URL}/bills/${billNo}/receipt.pdf?terminal_id=${terminalId}`,

  listBillPrintJobs: (token: string, billNo: number) => request<PrintJob[]>(`/bills/${billNo}/print-jobs`, { token }),

  requestPrint: (token: string, billNo: number, body: { request_key: string; terminal_id: string }) =>
    request<PrintPayload>(`/bills/${billNo}/print-jobs`, { method: "POST", token, body }),

  /** `confirm_not_printed`: the cashier checked the printer after an uncertain outcome. */
  retryPrintJob: (token: string, jobId: number, body: { terminal_id: string; connection?: string; confirm_not_printed?: boolean }) =>
    request<PrintPayload>(`/print-jobs/${jobId}/retry`, { method: "POST", token, body }),

  reportPrintJob: (token: string, jobId: number, status: PrintJobStatus, error: string | null) =>
    request<PrintJob>(`/print-jobs/${jobId}`, { method: "PATCH", token, body: { status, error: error ?? undefined } }),

  /** The cashier saying a print dialog was cancelled, or nothing came out of it. */
  markNotPrinted: (token: string, jobId: number) =>
    request<PrintJob>(`/print-jobs/${jobId}`, { method: "PATCH", token, body: { status: "failed", not_printed: true } }),

  /** Heading, "Prepare paper" and ruler bytes for continuous dot-matrix paper. Creates nothing. */
  getPaperBytes: (token: string, body: { terminal_id: string } | { settings: TerminalPrinterSettings }) =>
    request<PaperBytes>("/print/paper", { method: "POST", token, body }),

  listPrintStations: (token: string) => request<PrintStation[]>("/print/stations", { token }),

  /** Held open by the server for up to 20 seconds until there's something to print. */
  takeStationWork: (token: string, stationId: string) =>
    request<StationWork>(`/print/stations/${stationId}/work?wait=1`, { method: "POST", token }),

  sendStationTest: (token: string, stationId: string) =>
    request<StationTest>(`/print/stations/${stationId}/test`, { method: "POST", token, body: {} }),

  getStationTest: (token: string, testId: number) => request<StationTest>(`/print/station-tests/${testId}`, { token }),

  reportStationTest: (token: string, testId: number, status: "sent" | "failed", error: string | null) =>
    request<StationTest>(`/print/station-tests/${testId}`, { method: "PATCH", token, body: { status, error: error ?? undefined } }),

  listBackups: (token: string) => request<BackupFile[]>("/backup", { token }),

  createBackup: (token: string) => request<BackupFile>("/backup", { method: "POST", token, body: {} }),

  restoreBackup: (token: string, filename: string) =>
    request<{ restored: string }>("/backup/restore", { method: "POST", token, body: { filename, confirm: true } }),

  backupDownloadUrl: (filename: string) => `${API_URL}/backup/${filename}/download`,

  resetTransactionalData: (token: string) =>
    request<{ backup: BackupFile; clearedTables: string[]; finYearStart: string }>("/data-reset", {
      method: "POST",
      token,
      body: { confirm: true },
    }),

  listVehicles: (token: string) => request<Vehicle[]>("/vehicles", { token }),

  /** Vehicles matching what's typed (spaces/hyphens ignored), optionally one customer's. */
  searchVehicles: (token: string, query: { q?: string; customerCode?: string; limit?: number }) => {
    const params = new URLSearchParams();
    if (query.q) params.set("q", query.q);
    if (query.customerCode) params.set("customer_code", query.customerCode);
    if (query.limit) params.set("limit", String(query.limit));
    return request<{ vehicles: Vehicle[]; total: number }>(`/vehicles/search?${params}`, { token });
  },

  /** The vehicle a typed number means, or up to three one character away ("Did you mean"). */
  lookupVehicle: (token: string, typed: string) =>
    request<{ match: Vehicle | null; similar: Vehicle[] }>(`/vehicles/lookup?q=${encodeURIComponent(typed)}`, { token }),

  createVehicle: (token: string, body: { vehicle_no: string; customer_code: string | null }) =>
    request<Vehicle>("/vehicles", { method: "POST", token, body }),

  setVehicleOwner: (token: string, vehicleNo: string, customerCode: string | null) =>
    request<Vehicle>(`/vehicles/${encodeURIComponent(vehicleNo)}`, { method: "PUT", token, body: { customer_code: customerCode } }),

  getVehicleNearMatches: (token: string, query: { kind: "same" | "similar"; offset: number; limit: number }) =>
    request<VehicleNearMatchPage>(
      `/vehicles/near-matches?kind=${query.kind}&offset=${query.offset}&limit=${query.limit}`,
      { token },
    ),

  mergeSameVehicles: (token: string) =>
    request<{ groups: number; vehicles: number; bills: number; skipped_owner_conflicts: number }>("/vehicles/merge-same", {
      method: "POST",
      token,
      body: {},
    }),

  mergeVehicles: (token: string, keep: string, merge: string[]) =>
    request<VehicleMergeResult>("/vehicles/merge", { method: "POST", token, body: { keep, merge } }),

  markVehiclesDistinct: (token: string, vehicleNos: string[]) =>
    request<{ ok: true }>("/vehicles/distinct", { method: "POST", token, body: { vehicle_nos: vehicleNos } }),

  getBusinessDate: (token: string) => request<{ date: string }>("/business-date", { token }),

  getCloseDaySettings: (token: string) => request<CloseDaySettings>("/close-day/settings", { token }),

  updateCloseDaySettings: (token: string, body: Partial<CloseDaySettings>) =>
    request<CloseDaySettings>("/close-day/settings", { method: "PUT", token, body }),

  /** What Close Day asks the cashier to confirm: the running date's sales and their own. */
  getCloseDaySummary: (token: string) => request<CloseDaySummary>("/stock/close/summary", { token }),

  closeDay: (token: string) =>
    request<{ closedDate: string; rowsClosed: number; runningDate: string; summary: CloseDaySummary }>("/stock/close", {
      method: "POST",
      token,
      body: {},
    }),

  getCommunicationSettings: (token: string) => request<CommunicationSettings>("/communication/settings", { token }),

  updateCommunicationSettings: (token: string, body: Partial<CommunicationSettings>) =>
    request<CommunicationSettings>("/communication/settings", { method: "PUT", token, body }),

  logCommunication: (
    token: string,
    body: {
      bill_no: number;
      customer_code?: string | null;
      mobile_number?: string | null;
      channel: CommunicationChannel;
      status: CommunicationStatus;
      remarks?: string | null;
    },
  ) => request<CommunicationLogEntry>("/communication/log", { method: "POST", token, body }),

  getCommunicationLog: (token: string, billNo?: number) =>
    request<CommunicationLogEntry[]>(`/communication/log${billNo ? `?bill_no=${billNo}` : ""}`, { token }),
};

/** The customer portal's own client — kept separate from `api` above since it authenticates
 *  with a customer session token (lib/customerAuth.ts), never a staff one. */
export interface CustomerReport {
  customer: { code: string; name: string };
  from: string;
  to: string;
  credit_limit: number;
  opening_balance: number;
  closing_balance: number;
  ledger: LedgerEntry[];
  purchases: { bill_no: number; bill_number?: number; bill_date: string; vehicle_no: string | null; payment_type: string; grand_total: number }[];
}

export const customerApi = {
  me: (token: string) => request<Customer>("/customer/me", { token }),
  getStatement: (token: string, query: CustomerStatementQuery) =>
    request<CustomerStatement>(`/customer/reports/statement?${statementParams(query)}`, { token }),
  statementPdfUrl: (query: CustomerStatementQuery) => `${API_URL}/customer/reports/statement.pdf?${statementParams(query)}`,
  getMileage: (token: string, query: CustomerStatementQuery) =>
    request<MileageReport>(`/customer/reports/mileage?${statementParams(query)}`, { token }),

  googleComplete: (ticket: string, kind: string, password?: string) =>
    request<CustomerLoginResponse>("/customer/auth/google/complete", { method: "POST", body: { ticket, kind, password } }),

  getReport: (token: string, from: string, to: string) =>
    request<CustomerReport>(`/customer/reports?${new URLSearchParams({ from, to })}`, { token }),

  /** `login` is the customer code or the email the station registered. */
  login: (login: string, password: string) =>
    request<CustomerLoginResponse>("/customer/auth/login", { method: "POST", body: { login, password } }),

  /** The signed-in customer's own vehicles, for the Purchase Order screen. */
  listVehicles: (token: string) => request<{ vehicle_no: string }[]>("/customer/vehicles", { token }),

  /** Items for the Purchase Order screen — code, name and selling rate only. */
  listItems: (token: string) => request<CustomerItem[]>("/customer/items", { token }),

  listOrders: (token: string) => request<Order[]>("/customer/orders", { token }),

  createOrder: (
    token: string,
    body: { lines: { item_code: string; qty: number }[]; allow_extra_items: boolean; vehicle_no?: string },
  ) =>
    request<Order>("/customer/orders", { method: "POST", token, body }),

  cancelOrder: (token: string, orderNo: number) =>
    request<Order>(`/customer/orders/${orderNo}/cancel`, { method: "POST", token, body: {} }),
};

export const techApi = {
  getDashboard: (token: string) => request<TechDashboard>("/tech-dashboard", { token }),

  getHistory: (token: string, serviceId: string) =>
    request<AuditLog[]>(`/tech-dashboard/services/${encodeURIComponent(serviceId)}/history`, { token }),

  saveSubscription: (token: string, serviceId: string, body: TechSubscriptionInput) =>
    request<TechSubscriptionRecord>(`/tech-dashboard/services/${encodeURIComponent(serviceId)}/subscription`, {
      method: "PUT",
      token,
      body,
    }),

  clearSubscription: (token: string, serviceId: string) =>
    request<{ ok: true }>(`/tech-dashboard/services/${encodeURIComponent(serviceId)}/subscription`, {
      method: "DELETE",
      token,
    }),

  verify: (token: string, serviceId: string) =>
    request<TechProviderCheck>(`/tech-dashboard/services/${encodeURIComponent(serviceId)}/verify`, {
      method: "POST",
      token,
      body: {},
    }),
};

/** The QR-code invoice flow's client (apps/web/app/i/[billNo]/page.tsx) — no session token at
 *  all, staff or customer; the bill-scoped `t` query param (from `api.getShareLink`) is the only
 *  credential, so these hit apps/api's routes/publicInvoice.ts directly rather than going
 *  through `request()`'s Authorization-header plumbing. */
export const publicApi = {
  getInvoice: (billNo: number, t: string) =>
    request<PublicInvoice>(`/public/invoice/${billNo}?t=${encodeURIComponent(t)}`),

  invoicePdfUrl: (billNo: number, t: string) => `${API_URL}/public/invoice/${billNo}/pdf?t=${encodeURIComponent(t)}`,

  sendToWhatsApp: (billNo: number, t: string, mobileNumber: string) =>
    request<{ whatsappUrl: string; expiresInDays: number }>(
      `/public/invoice/${billNo}/whatsapp?t=${encodeURIComponent(t)}`,
      { method: "POST", body: { mobile_number: mobileNumber } },
    ),
};
