/** Wire-format types shared between apps/api's HTTP responses and apps/web's consumption of
 *  them. These are deliberately the "API contract" shapes, not a 1:1 mirror of apps/api's
 *  internal repository types — the backend's DB-level types carry extra fields (e.g. Item's
 *  *_pretax/*_tax columns) that the frontend never needs. Previously apps/web/lib/api.ts
 *  hand-declared its own copies of these interfaces; this package is the single source so they
 *  can't drift out of sync silently. */

export type Role = "super_admin" | "owner" | "operator" | "field_operator";

export interface LoginResponse {
  token: string;
  /** billing_only: a cashier account limited to the Billing screen, for tablets and phones. */
  user: { user_id: string; name: string; role: Role; billing_only?: boolean };
}

export interface Item {
  code: string;
  name: string;
  group_code: string | null;
  price_wholesale: number;
  price_retail: number;
  purchase_value: number;
  tax_percent: number;
  track_mileage: number;
  /** GST HSN code — 4, 6, or 8 numeric digits per CBIC invoicing rules; null if not set. */
  hsn_code: string | null;
}

export interface ItemInput {
  code: string;
  name: string;
  group_code?: string | null;
  price_wholesale: number;
  price_retail: number;
  purchase_value: number;
  track_mileage?: boolean;
  tax_percent: number;
  hsn_code?: string | null;
}

export interface Group {
  code: string;
  name: string;
}

/** Pump count/naming is configured by admin/owner in Settings — no legacy analog. */
export interface Pump {
  code: string;
  name: string;
  /** 0 hides the pump from pickers; it's kept for its history. Optional when creating. */
  active?: number;
}

/** One meter on a pump, dispensing one fuel item. */
export interface PumpNozzle {
  id: number;
  pump_code: string;
  nozzle_no: string;
  item_code: string;
  item_name: string;
  opening_meter: number;
  active: number;
  /** Where this nozzle's next reading opens: the last live reading's closing, else opening_meter. */
  next_opening: number;
  /** The fuel's current tax-inclusive retail rate, which a new reading is priced at. */
  rate: number;
}

export interface PumpNozzleInput {
  nozzle_no: string;
  item_code: string;
  opening_meter: number;
  active?: boolean;
}

/** One pump of a layout created in one go (Settings' starter layout). Blank values are for the
 *  owner to fill in; the API refuses the layout until every nozzle has a fuel and a meter figure. */
export interface PumpLayoutPump {
  code: string;
  name: string;
  nozzles: { nozzle_no: string; item_code: string | null; opening_meter: number | null }[];
}

export interface PumpReading {
  id: number;
  nozzle_id: number;
  nozzle_no: string;
  pump_code: string;
  pump_name: string;
  item_code: string;
  item_name: string;
  business_date: string;
  shift: string;
  opening_reading: number;
  closing_reading: number;
  testing_litres: number;
  litres: number;
  rate: number;
  amount: number;
  photo_bytes: number;
  notes: string | null;
  entered_by: string;
  entered_by_name: string | null;
  /** UTC, "YYYY-MM-DD HH:MM:SS". */
  entered_at: string;
  status: "active" | "void";
  voided_by: string | null;
  voided_at: string | null;
  void_reason: string | null;
  /** Whether this is the newest live reading on its nozzle, the only kind that can be voided. */
  is_latest: boolean;
}

export interface PumpReadingInput {
  nozzle_id: number;
  shift: string;
  closing_reading: number;
  testing_litres?: number;
  notes?: string;
  /** A data: URL of the meter photo (JPEG, PNG or WebP). */
  photo: string;
}

/** A station reading shift. start_time ('HH:MM', station time) splits bills by shift; a shift
 *  runs until the next one starts. Null when not set. */
export interface ReadingShift {
  name: string;
  start_time: string | null;
}

/** What the entry screen needs to open: the station, the day, its shifts, active pumps and tanks. */
export interface PumpReadingContext {
  station_name: string;
  business_date: string;
  shifts: string[];
  shift_times: ReadingShift[];
  pumps: (Pump & { nozzles: PumpNozzle[] })[];
  tanks: (Tank & { chart: TankChartPoint[] })[];
}

/** An underground tank holding one fuel. chart_points 0 means dips are taken in litres. */
export interface Tank {
  code: string;
  name: string;
  item_code: string;
  item_name: string;
  capacity_litres: number | null;
  active: number;
  chart_points: number;
  chart_max_cm: number | null;
}

export interface TankInput {
  code?: string;
  name: string;
  item_code: string;
  capacity_litres: number | null;
  active?: boolean;
}

/** One row of a tank's calibration chart: litres at a dip in cm. */
export interface TankChartPoint {
  dip_cm: number;
  litres: number;
}

export interface DipReading {
  id: number;
  tank_code: string;
  tank_name: string;
  item_code: string;
  item_name: string;
  business_date: string;
  shift: string;
  dip_cm: number | null;
  litres: number;
  has_photo: boolean;
  notes: string | null;
  entered_by: string;
  entered_by_name: string | null;
  entered_at: string;
  status: "active" | "void";
  voided_by: string | null;
  voided_at: string | null;
  void_reason: string | null;
}

export interface DipReadingInput {
  tank_code: string;
  shift: string;
  /** Required for a tank with a chart; litres are worked out from it. */
  dip_cm?: number | null;
  /** Required for a tank without a chart. */
  litres?: number | null;
  notes?: string;
  photo?: string | null;
}

/** The Daily MIS for one date and one reading shift (null: the whole day). */
export interface DailyMis {
  business_date: string;
  running_date: string;
  shift: string | null;
  shifts: ReadingShift[];
  /** Whether every shift has a start time, so bills can be split by shift. */
  shift_times_set: boolean;
  totals: { meter_litres: number; meter_amount: number; billed_amount: number | null; difference: number | null };
  meter: {
    nozzle_id: number;
    pump_code: string;
    pump_name: string;
    nozzle_no: string;
    item_code: string;
    item_name: string;
    reading_id: number | null;
    readings: number;
    opening: number | null;
    closing: number | null;
    testing: number;
    litres: number;
    rate: number | null;
    amount: number;
    has_photo: boolean;
    entered_by_name: string | null;
  }[];
  fuels: {
    item_code: string;
    item_name: string;
    rate: number;
    meter_litres: number;
    meter_amount: number;
    billed_litres: number | null;
    billed_amount: number | null;
    unbilled_litres: number | null;
    unbilled_amount: number | null;
  }[];
  missing: PumpReadingDay["missing"];
  tanks: {
    tank_code: string;
    tank_name: string;
    item_code: string;
    item_name: string;
    capacity_litres: number | null;
    reading_id: number | null;
    shift: string | null;
    dip_cm: number | null;
    litres: number | null;
    has_photo: boolean;
    entered_by_name: string | null;
    /** Room left in the tank: capacity less the dip. */
    ullage: number | null;
  }[];
  stock: {
    item_code: string;
    item_name: string;
    opening: number;
    receipts: number;
    sales: number;
    book_closing: number;
    dip_stock: number | null;
    /** Dip less book closing: positive is a gain, negative a loss. */
    variance: number | null;
  }[];
  sales: {
    /** False when a shift was chosen but the shifts have no start times. */
    available: boolean;
    items: { item_code: string; item_name: string; qty: number; amount: number; bills: number }[];
    payments: { payment_type: string; amount: number; bills: number }[];
  };
  receipts: { rec_no: number; rec_date: string; customer_code: string; customer_name: string | null; mode: string; cheque_no: string | null; bank_name: string | null; amount: number }[];
  purchases: { id: number; pur_date: string; item_code: string; item_name: string; qty: number; value: number; invoice_no: string | null }[];
  auto_cash_sales: { bill_no: number; bill_number: number | null; shift: string | null; item_code: string; item_name: string; litres: number; amount: number; status: string; created_by: string; created_at: string }[];
  auto_cash: {
    allowed: boolean;
    plan: { shift: string | null; unread: number; fuels: { item_code: string; item_name: string; litres: number; rate: number; amount: number }[] }[];
  };
}

export interface AutoCashSaleBill {
  bill_no: number;
  bill_number: number | null;
  shift: string | null;
  item_code: string;
  litres: number;
  amount: number;
}

/** Meter sales against billed sales for one fuel on one business date. */
export interface PumpReconciliationRow {
  item_code: string;
  item_name: string;
  meter_litres: number;
  meter_amount: number;
  billed_litres: number;
  billed_amount: number;
  /** Meter minus billed: fuel that left the pumps without a bill (usually counter cash sales). */
  unbilled_litres: number;
  unbilled_amount: number;
}

export interface PumpReadingDay {
  business_date: string;
  readings: PumpReading[];
  dips: DipReading[];
  reconciliation: PumpReconciliationRow[];
  /** Active nozzles with no live reading yet, per shift, so a missing one stands out. */
  missing: { shift: string; nozzles: { nozzle_id: number; pump_name: string; nozzle_no: string }[] }[];
}

export interface AppUser {
  user_id: string;
  name: string;
  role: Role;
  active: number;
  created_at: string;
  /** Optional. An admin adding it lets this user's Google account with that verified address link. */
  email: string | null;
  /** 1 once a Google account is linked. The Google id itself is never sent to the browser. */
  google_linked: number;
  /** 1 for a cashier limited to the Billing screen, for tablets and phones. */
  billing_only: number;
}

export interface PendingTransaction {
  id: number;
  vehicle_no: string;
  item_code: string;
  qty: number | null;
  amount: number | null;
  odometer: number | null;
  attendant_id: string;
  status: string;
  bill_no: number | null;
  created_at: string;
  client_ref: string | null;
  pump_code: string | null;
  /** 'upi' when the attendant showed the customer a UPI QR code for `amount` at the pump. */
  payment_type: "upi" | null;
}

export interface BillLine {
  id: number;
  item_code: string;
  qty: number;
  rate: number;
  amount: number;
  tax_amount: number;
  order_line_id: number | null;
}

export interface Bill {
  bill_no: number;
  bill_date: string;
  vehicle_no: string | null;
  customer_code: string | null;
  sub_total: number;
  tax_total: number;
  grand_total: number;
  payment_type: string;
  status: string;
  cancelled_by: string | null;
  cancelled_at: string | null;
  order_no: string | null;
  pump_code: string | null;
  /** The number printed on the bill: per financial year and series (Cash/Credit, or one series),
   *  so it repeats across series and years. `bill_no` is the internal id used in links. */
  bill_number?: number | null;
  /** C cash/UPI/card, R credit, S single series, K Petbill kerosene, P PetroPro's earlier numbering. */
  bill_series?: string | null;
  fin_year?: string | null;
}

export interface SettleResponse {
  bill: Bill;
  lines: BillLine[];
  amountInWords: string;
}

export interface Customer {
  code: string;
  name: string;
  address: string | null;
  phone: string | null;
  due_amount: number;
  credit_limit: number;
  service_charge: number;
  gst_no: string | null;
  email: string | null;
  report_style: "legacy" | "modern";
  /** 'daily': a Daily Creditor, billed only as Cash → Daily Credit and settled bill by bill.
   *  'credit': an ordinary credit customer. The two never mix. */
  customer_category: "credit" | "daily";
}

/** A Daily Creditor's position, as Billing shows it before a Daily Credit sale. */
export interface DailyCreditStatus {
  code: string;
  name: string;
  is_daily_creditor: boolean;
  due_amount: number;
  limit: number;
  open_bills: number;
  oldest_open: { bill_no: number; bill_number: number | null; date: string; balance: number } | null;
  blocked: string | null;
}

/** A Daily Credit bill with something still due. */
export interface OpenDailyBill {
  bill_no: number;
  bill_number: number | null;
  bill_series: string | null;
  bill_date: string;
  vehicle_no: string | null;
  total: number;
  settled: number;
  balance: number;
}

export interface DailyCreditorSummary {
  code: string;
  name: string;
  phone: string | null;
  credit_limit: number;
  due_amount: number;
  open_bills: number;
  outstanding: number;
  oldest_open_date: string | null;
}

export interface SettlementAllocation {
  bill_no: number;
  bill_number: number | null;
  bill_date: string;
  balance_before: number;
  amount: number;
  balance_after: number;
}

/** How a Daily Creditor's payment settles their open bills. */
export interface SettlementPlan {
  amount: number;
  allocations: SettlementAllocation[];
  unallocated: number;
  due_before: number;
  due_after: number;
}

export interface DailyCreditPayment {
  rec_no: number;
  rec_date: string;
  amount: number;
  mode: string;
  cashier_id: string | null;
  allocations: { bill_no: number; bill_number: number | null; amount: number }[];
}

/** One Daily Creditor's account: open bills, oldest first, and payments, newest first. */
export interface DailyCreditAccount {
  customer: Customer;
  open_bills: OpenDailyBill[];
  payments: DailyCreditPayment[];
}

/** A customer's own order-placement login (apps/api's routes/customerAuth.ts) — a separate
 *  audience from staff `LoginResponse`/`Role` above, never interchangeable with it. */
export interface CustomerLoginResponse {
  token: string;
  customer: { code: string; name: string };
}

export type OrderStatus = "open" | "partially_served" | "completed" | "cancelled";

export interface OrderLine {
  id: number;
  order_no: number;
  item_code: string;
  qty_ordered: number;
  qty_served: number;
  rate_at_order: number;
}

/** A customer-placed order, fulfilled incrementally across one or more Credit bills until every
 *  line's qty_served reaches qty_ordered — unrelated to `Bill.order_no`, which is just a
 *  free-text credit-sale reference string typed in by the cashier. */
export interface Order {
  order_no: number;
  customer_code: string;
  status: OrderStatus;
  /** 1 when the customer allowed the station to bill other items alongside this order's lines. */
  allow_extra_items: number;
  /** The vehicle the order is for, if the customer named one — Billing pre-fills it. */
  vehicle_no: string | null;
  created_at: string;
  cancelled_at: string | null;
  cancelled_by: string | null;
  lines: OrderLine[];
}

export interface Purchase {
  id: number;
  item_code: string;
  qty: number;
  value: number;
  pur_date: string;
  invoice_no: string | null;
  vat_amount: number;
}

export interface RateChange {
  id: number;
  item_code: string;
  rate: number;
  scheduled_on: string;
  applied: number;
  applied_at: string | null;
}

export interface Receipt {
  rec_no: number;
  rec_date: string;
  customer_code: string;
  amount: number;
  mode: string;
  cheque_no: string | null;
  bank_name: string | null;
  service_charge: number;
  cashier_id: string | null;
}

export interface LedgerEntry {
  date: string;
  type: "opening" | "bill" | "receipt" | "brought_forward";
  ref: string | number | null;
  description: string;
  debit: number;
  credit: number;
  balance: number;
}

export interface StockRow {
  item_code: string;
  sdate: string;
  opening: number;
  receipts: number;
  damaged: number;
  sales: number;
  closing: number;
  balance: number;
  closed: number;
  /** The day's dip stock (each tank's last dip, summed), once every tank of the fuel is dipped. */
  dip_stock?: number | null;
  /** Dip less book closing: positive is a gain, negative a loss. */
  dip_variance?: number | null;
}

/** Opening/purchases/consumption/closing per item, bucketed by period (Day/Week/Month/Quarter/
 *  Half-Year/Year) — distinct from `StockRow`'s raw per-day rows, which carry the running
 *  `balance` the dashboard depends on. */
export interface StockSummaryRow {
  bucket: string;
  item_code: string;
  item_name: string;
  group_code: string | null;
  group_name: string | null;
  opening: number;
  purchases: number;
  consumption: number;
  closing: number;
}

/** One bill line on a Sales & Mileage report. The reading is empty where none was taken. */
export interface MileageReportRow {
  id: number;
  bill_no: number;
  bill_number?: number;
  bill_date: string;
  order_no: string | null;
  vehicle_no: string | null;
  item_code: string;
  item_name: string;
  qty: number;
  rate: number;
  amount: number;
  odometer_prev: number | null;
  odometer_curr: number | null;
  mileage: number | null;
}

export interface MileageReport {
  from: string;
  to: string;
  vehicle_no: string | null;
  rows: MileageReportRow[];
  bill_count: number;
  total_qty: number;
  total_amount: number;
  service_charge_percent: number;
  service_charge_amount: number;
  round_off: number;
  net_amount: number;
  amount_in_words: string;
}

export interface MileageEntry {
  id: number;
  bill_no: number;
  vehicle_no: string;
  item_code: string;
  odometer_prev: number | null;
  odometer_curr: number;
  qty: number;
  mileage: number | null;
  created_at: string;
}

export interface ItemSalesRow {
  bucket: string;
  item_code: string;
  item_name: string;
  qty: number;
  amount: number;
  tax_amount: number;
}

export interface CashierSalesRow {
  bucket: string;
  user_id: string;
  cashier_name: string;
  bill_count: number;
  amount: number;
}

export interface GroupSalesRow {
  bucket: string;
  group_code: string | null;
  group_name: string | null;
  qty: number;
  amount: number;
  tax_amount: number;
}

/** Item-level rows carrying their group, so the report page can nest items beneath each group. */
export interface GroupItemSalesRow {
  bucket: string;
  group_code: string | null;
  group_name: string | null;
  item_code: string;
  item_name: string;
  qty: number;
  amount: number;
  tax_amount: number;
}

/** GST HSN summary (GSTR-1's HSN-wise table) — same shape as GstSummaryRow but keyed on the
 *  item's HSN code instead of its tax rate. `hsn_code` is null for items with none set. */
export interface HsnSalesRow {
  bucket: string;
  hsn_code: string | null;
  qty: number;
  taxable_value: number;
  tax_amount: number;
  total: number;
}

/** Item-level purchase rows carrying their group, mirroring GroupItemSalesRow for the
 *  purchases side of the group-wise reports. */
export interface PurchaseGroupItemRow {
  bucket: string;
  group_code: string | null;
  group_name: string | null;
  item_code: string;
  item_name: string;
  qty: number;
  value: number;
}

/** A vehicle in the vehicle master (apps/api's repositories/vehicles.ts). */
export interface Vehicle {
  vehicle_no: string;
  customer_code: string | null;
}

/** Vehicle numbers that look like one vehicle keyed in different ways — the Vehicles screen's
 *  merge tool. "same" differ only in spaces/hyphens/case; "similar" are one character apart. */
export interface VehicleNearMatchGroup {
  kind: "same" | "similar";
  vehicles: (Vehicle & { bill_count: number; last_bill_date: string | null })[];
}

export interface VehicleMergeResult {
  kept: string;
  merged: string[];
  bills: number;
  pending_transactions: number;
  mileage_entries: number;
  orders: number;
}

export interface VehicleSalesRow {
  vehicle_no: string;
  bill_count: number;
  amount: number;
}

/** Legacy CWS "Customer Wise Sales Report" (apps/api services/customerStatement.ts). `pages` is
 *  the print-ready fixed-width text, one string per line, `page_length` lines per page. */
export interface CustomerStatement {
  form: "CWS" | "CWSWO" | "CWSG" | "CWSGWO";
  customer: { code: string; name: string; service_charge: number };
  from: string;
  to: string;
  vehicle_no: string | null;
  lines: {
    bill_date: string;
    bill_no: number;
    bill_number?: number;
    order_no: string | null;
    vehicle_no: string | null;
    item_name: string;
    qty: number;
    rate: number;
    amount: number;
  }[];
  bill_count: number;
  total_qty: number;
  total_amount: number;
  service_charge_amount: number;
  opening_balance: number;
  receipts: number;
  net_balance: number;
  net_amount: number;
  round_off: number;
  amount_in_words: string;
  width: number;
  page_length: number;
  pages: string[][];
}

export interface CustomerStatementQuery {
  from: string;
  to: string;
  vehicleNo?: string;
  groupByVehicle?: boolean;
  withOpening?: boolean;
}

export interface GstSummaryRow {
  bucket: string;
  tax_percent: number;
  taxable_value: number;
  /** Half the tax each: every sale is intra-state, so there is no IGST. */
  cgst: number;
  sgst: number;
  tax_amount: number;
  total: number;
}

/** Which bill lines a tax report covers, as Petbill's "VAT %" prompt chose them: `taxable` is
 *  Petbill's 0 (every line that carried tax), a number one rate. `0` picks the untaxed lines
 *  (petrol and diesel, which are outside GST) and `all` takes every line. */
export type TaxRateFilter = "taxable" | "all" | number;

/** How a bill was paid (bills.payment_type), as the reports' Sale type filter offers it. Card, UPI
 *  and Daily Credit (a sub type of Cash, for Daily Creditors) bills are numbered in the Cash series. */
export type SaleType = "cash" | "daily_credit" | "credit" | "card" | "upi";

/** CGST/SGST figures every tax report row carries. */
export interface TaxFigures {
  taxable_value: number;
  cgst: number;
  sgst: number;
  tax_amount: number;
  total: number;
}

/** One taxed bill line: Petbill's Day Tax Report (DWVS / DWVS1) and the Daily GST Report. */
export interface TaxBillLineRow extends TaxFigures {
  bill_no: number;
  bill_number: number | null;
  bill_series: string | null;
  bill_date: string;
  payment_type: string;
  customer_code: string | null;
  vehicle_no: string | null;
  item_code: string;
  item_name: string;
  hsn_code: string | null;
  qty: number;
  rate_pretax: number;
  rate: number;
  tax_percent: number;
}

/** Item-wise tax, with its group: Petbill's Daily ItemWise VAT Report (IWR11V) and GST Item
 *  Wise Sales Report (IWGSTREP). */
export interface TaxItemRow extends TaxFigures {
  group_code: string | null;
  group_name: string | null;
  item_code: string;
  item_name: string;
  hsn_code: string | null;
  tax_percent: number;
  qty: number;
}

/** One day (Periodic Tax Summary, MWVS; Daywise GST Summary) or one month (Yearly Tax Summary,
 *  YVS). `bucket` is YYYY-MM-DD or YYYY-MM. */
export interface TaxPeriodRow extends TaxFigures {
  bucket: string;
  bill_count: number;
}

export interface Tenant {
  name: string;
  address_line1: string | null;
  address_line2: string | null;
  tagline: string | null;
  gst_no: string | null;
  /** Data URL of the outlet's existing UPI/payment QR code, configured in Settings — shown as-is
   *  for "upi" payments when there's no `upi_id`; no gateway integration, receipt is confirmed manually. */
  payment_qr_code: string | null;
  /** The outlet's UPI ID (name@bank). When set, a QR code with the amount in it is made per sale. */
  upi_id: string | null;
}

export type SettingKey =
  | "KEROSENE"
  | "PRINTTESTMODE"
  | "PRINTSPECIALCHARACTERS"
  | "BILLENTRY"
  | "GSTNAMEADD"
  | "AUTOBACKUP"
  | "OFFLINEMODE";

export type Settings = Record<SettingKey, "YES" | "NO">;

export type Granularity = "day" | "week" | "month" | "quarter" | "half-year" | "year";

export interface Shift {
  id: number;
  user_id: string;
  opened_at: string;
  closed_at: string | null;
  opening_cash: number;
  closing_cash: number | null;
  expected_cash: number | null;
  variance: number | null;
  status: "open" | "closed";
  notes: string | null;
}

export interface AuditLog {
  id: number;
  user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details: string | null;
  created_at: string;
}

export interface FinYear {
  fin_year_start: string;
}

export interface BackupFile {
  filename: string;
  sizeBytes: number;
  createdAt: string;
}

/** WhatsApp Invoice Module (Community edition) — see
 *  PetroPro_WhatsApp_Invoice_Module_Claude_Prompt.pdf. `whatsapp_business`/`email`/`sms` are
 *  architected channels with no real backend yet (Professional edition); the frontend's
 *  CommunicationService always resolves them to a "coming soon" result. */
export type CommunicationChannel = "whatsapp" | "whatsapp_business" | "email" | "sms" | "share_pdf";

export type CommunicationStatus = "sent" | "failed";

export interface CommunicationSettings {
  whatsapp_enabled: boolean;
  default_country_code: string;
  /** Supports {customerName}, {tenantName}, {billNo}, {amount} placeholders. */
  message_template: string;
  /** Whether clicking WhatsApp opens wa.me immediately (once a valid number is known) or shows
   *  a confirm/edit step first. */
  auto_open_whatsapp: boolean;
  /** Stored for the Professional-edition provider architecture; not read by any active code path. */
  business_api_enabled: boolean;
  /** Offer "Send to my WhatsApp" on the QR-scanned invoice page (customer opts in there). */
  qr_whatsapp_enabled: boolean;
  /** Validity, in days, of the bill link sent that way (1-90). */
  qr_whatsapp_link_days: number;
}

export interface CommunicationLogEntry {
  id: number;
  bill_no: number;
  customer_code: string | null;
  mobile_number: string | null;
  channel: CommunicationChannel;
  status: CommunicationStatus;
  remarks: string | null;
  created_at: string;
}

/** A short-lived, single-bill link for the QR-code invoice flow (apps/api's
 *  routes/bills.ts `/bills/:billNo/share-link`) — `url` is what gets encoded into the QR image
 *  and opens apps/web's public `/i/[billNo]` page with no login required. */
export interface ShareLinkResponse {
  token: string;
  url: string;
  expiresInSeconds: number;
}

/** What apps/web's public `/i/[billNo]` page renders — same shape as `SettleResponse` plus the
 *  letterhead fields a signed-out viewer needs (apps/api's routes/publicInvoice.ts). */
export interface PublicInvoice {
  bill: Bill;
  lines: BillLine[];
  amountInWords: string;
  tenant: {
    name: string;
    address_line1: string | null;
    address_line2: string | null;
    tagline: string | null;
    gst_no: string | null;
  };
  /** Owner's Settings → Communication "QR: send to customer's WhatsApp" switch. */
  whatsapp: { enabled: boolean; default_country_code: string; link_days: number };
}

// ---------------------------------------------------------------------------------------------
// Technology & Subscription Dashboard (super_admin only — apps/api's routes/techDashboard.ts).
// ---------------------------------------------------------------------------------------------

export type TechCategory =
  | "frontend"
  | "backend"
  | "database"
  | "hosting"
  | "deployment"
  | "source_control"
  | "authentication"
  | "storage"
  | "monitoring"
  | "messaging"
  | "domains"
  | "documents"
  | "desktop";

/** How a component is paid for, as far as the codebase shows. Only `managed_service` can carry a
 *  subscription; the others are never billed by a provider. */
export type TechCostModel = "open_source" | "built_in" | "self_hosted" | "free_service" | "managed_service" | "not_in_use";

export type SubscriptionStatus = "active" | "trial" | "expired" | "cancelled" | "unknown";
export type BillingStatus = "paid" | "due" | "overdue" | "not_applicable" | "unknown";
export type BillingFrequency = "monthly" | "quarterly" | "annual" | "usage_based" | "one_time" | "none" | "unknown";
export type AutoRenew = "yes" | "no" | "unknown";

/** Which provider API, if any, can confirm part of a service's subscription. */
export type TechProviderIntegration = "vercel" | "github";

export interface TechServiceLink {
  label: string;
  url: string;
}

/** A super admin's manual record of a service's subscription. Every field is nullable — blank
 *  means "not recorded", shown as Unknown / Not configured, never guessed. */
export interface TechSubscriptionRecord {
  plan: string | null;
  account_owner: string | null;
  subscription_status: SubscriptionStatus;
  billing_status: BillingStatus;
  billing_frequency: BillingFrequency;
  amount: number | null;
  currency: string | null;
  next_payment_date: string | null;
  renewal_date: string | null;
  auto_renew: AutoRenew;
  notes: string | null;
  updated_by: string | null;
  updated_at: string;
}

export type TechSubscriptionInput = Omit<TechSubscriptionRecord, "updated_by" | "updated_at">;

/** Last result of asking the provider's API. `plan` is the only field any supported API
 *  confirms; subscription and billing status always stay manual. */
export interface TechProviderCheck {
  integration: TechProviderIntegration;
  checked_at: string;
  ok: boolean;
  plan: string | null;
  account: string | null;
  error: string | null;
}

export type TechAlertKind =
  | "overdue_payment"
  | "payment_due"
  | "payment_date_passed"
  | "upcoming_payment"
  | "upcoming_renewal"
  | "renewal_date_passed"
  | "no_auto_renew"
  | "trial_expiring"
  | "trial_ended"
  | "trial_no_end_date"
  | "inactive_critical"
  | "unrecorded_critical"
  | "plan_mismatch"
  | "provider_check_failed";

export interface TechAlert {
  service_id: string;
  service_name: string;
  kind: TechAlertKind;
  severity: "critical" | "warning" | "info";
  message: string;
  date: string | null;
}

export interface TechService {
  id: string;
  name: string;
  category: TechCategory;
  provider: string;
  cost_model: TechCostModel;
  critical: boolean;
  version: string | null;
  /** Where `version` came from: the running API process, or a package.json declaration. */
  version_source: "runtime" | "package.json" | "fly.toml" | null;
  purpose: string;
  used_in: string[];
  impact_if_unavailable: string;
  links: TechServiceLink[];
  /** Deployment facts read from config/env (region, app name, configured yes/no) — never secrets. */
  facts: { label: string; value: string }[];
  integration: { provider: TechProviderIntegration; configured: boolean; missing: string[]; verifies: string } | null;
  /** Catalog id of the service whose invoice this is charged on (e.g. the Fly volume → Fly.io). */
  billed_with: string | null;
  /** Whether a super admin can keep a subscription record for it (managed or free services
   *  that aren't billed with another entry). */
  can_record: boolean;
  subscription: TechSubscriptionRecord | null;
  provider_check: TechProviderCheck | null;
}

export interface TechCostTotal {
  currency: string;
  monthly: number;
  annual: number;
  service_count: number;
  /** How many of service_count are usage-based, so their amount is an estimate of a typical month. */
  usage_based_count: number;
}

export interface TechDashboard {
  generated_at: string;
  today: string;
  services: TechService[];
  alerts: TechAlert[];
  costs: {
    by_currency: TechCostTotal[];
    /** Active managed services whose cost can't be turned into a recurring estimate. */
    excluded: { service_id: string; service_name: string; reason: string }[];
  };
}

export type LegacyImportKind = "sales" | "stock" | "purchases" | "receipts" | "mileage";

export interface LegacyImportSkip {
  reason: string;
  count: number;
  /** A few distinct codes or dates to act on, not every occurrence. */
  examples: string[];
}

/** What an uploaded Petbill file holds against PetroPro, or what importing it did. */
export interface LegacyImportReport {
  filename: string;
  kind: LegacyImportKind | null;
  period: string | null;
  /** Why the whole file can't be imported, such as a wrong name or a damaged table. */
  blocked: string | null;
  rows: number;
  /** Bills for a sales file, otherwise rows. */
  to_import: number;
  to_import_lines: number;
  to_import_amount: number;
  already_present: number;
  skipped: LegacyImportSkip[];
  notes: string[];
  imported: boolean;
  backup: string | null;
}

/** Refreshing from a whole Petbill folder (apps/api's services/legacyRefresh.ts): masters updated,
 *  and every transaction from `from` to Petbill's business date `to` replaced. */
export interface LegacyRefreshCounts {
  bills: number;
  bill_lines: number;
  stock_days: number;
  purchases: number;
  receipts: number;
  mileage: number;
}

export interface LegacyRefreshReport {
  from: string;
  to: string;
  committed: boolean;
  backup: string | null;
  /** PetroPro's billing date after the refresh: Petbill's current bill date (DATESTAT.DBF). */
  business_date: string;
  /** Petbill's stock rows for that still-open day, brought in open. */
  open_day_stock: number;
  /** The next printed bill numbers after the refresh, continuing Petbill's (BILLNO.DBF). */
  next_bill_numbers: { fin_year: string; cash: number; credit: number };
  /** Expected files not in the folder; a missing month's bills or stock blocks the real run. */
  missing_files: string[];
  removed: LegacyRefreshCounts & { pending_transactions: number };
  masters: { table: string; added: number; updated: number; unchanged: number; skipped: number }[];
  users: { user_id: string; name: string; action: "added" | "updated"; role: string; password: "legacy" | "unchanged" | "temporary" }[];
  user_notes: string[];
  files: {
    filename: string;
    kind: string | null;
    period: string | null;
    rows: number;
    imported: number;
    lines: number;
    amount: number;
    skipped: LegacyImportSkip[];
    notes: string[];
  }[];
  after: LegacyRefreshCounts;
}

export interface LegacyRefreshJob {
  kind: "preview" | "commit";
  state: "running" | "done" | "failed";
  report: LegacyRefreshReport | null;
  error: string | null;
}

/** A page of the Vehicles screen's near matches (GET /vehicles/near-matches). */
export interface VehicleNearMatchPage {
  groups: VehicleNearMatchGroup[];
  total: number;
  total_same: number;
  total_similar: number;
}

/** "station" sends each bill to another terminal, a print station, which prints it on its own printer. */
export type PrinterConnection = "browser" | "bridge_lan" | "bridge_usb" | "webusb" | "bluetooth" | "station";
export type PrinterEncoding = "ascii" | "cp437" | "cp858";
export type PrintKind = "original" | "duplicate";
/** "queued" is a job waiting for its print station to collect it. "pending" is being printed now.
 *  "sent" means the printer, its Windows queue or the browser dialog accepted it, not that paper came
 *  out. "uncertain" means it may or may not have printed: nothing resends it until someone checks. */
export type PrintJobStatus = "queued" | "pending" | "sent" | "failed" | "uncertain";
/** What kind of printer a terminal drives. Thermal is ESC/POS roll paper (every terminal before this
 *  setting existed). Dot-matrix is continuous stationery, A4 a sheet printer with a Windows driver. */
export type PrinterType = "thermal" | "dot_matrix" | "a4";
/** How a dot-matrix printer is spoken to: Epson ESC/P (bold and double width), or plain text with
 *  no control codes at all, which any line printer accepts. */
export type DotMatrixProtocol = "escp" | "text";
/** Whether the outlet heading for the next bill is on the paper in a dot-matrix printer. Kept by the
 *  print bridge driving it. "unknown" follows a print whose outcome is uncertain. */
export type PaperState = "ready" | "none" | "unknown";

export interface ReceiptLogo {
  width: number;
  height: number;
  /** One bit per dot, row by row, as ESC/POS GS v 0 takes it. */
  raster_base64: string;
  preview_data_url: string;
}

/** Indian Oil, Hindustan Petroleum, Bharat Petroleum. */
export type OilCompany = "iocl" | "hpcl" | "bpcl";

/** What every receipt from this bunk says. */
export interface ReceiptSettings {
  /** Contact and statutory lines under the address. Nothing is assumed: an empty list prints nothing. */
  header_lines: string[];
  show_tagline: boolean;
  show_gstin: boolean;
  footer_text: string;
  /** The oil company whose dealership this outlet is. Choosing one fills in `logo` from that company's
   *  artwork, bundled with the web app. Null when there's no company logo or the logo was uploaded. */
  oil_company: OilCompany | null;
  /** How wide the logo prints, in millimetres. The browser makes `logo` at this width, at the
   *  printer's 8 dots per millimetre, so changing it means making the logo again. */
  logo_width_mm: number;
  logo: ReceiptLogo | null;
  qr_link_days: number;
  show_customer: boolean;
  show_vehicle: boolean;
  show_cashier: boolean;
  show_mileage: boolean;
  show_tax_breakup: boolean;
  festival_greetings: boolean;
  qty_decimals: number;
}

/** What one billing terminal prints on. */
export interface TerminalPrinterSettings {
  terminal_name: string;
  printer_name: string;
  printer_model: string;
  connection: PrinterConnection;
  host: string;
  port: number;
  windows_printer: string;
  paper_mm: 58 | 80;
  printable_mm: number;
  chars_per_line: number;
  encoding: PrinterEncoding;
  show_logo: boolean;
  show_qr: boolean;
  auto_cut: boolean;
  auto_print: boolean;
  copies: number;
  /** This terminal also prints bills that other terminals send to it, while PetroPro is open here. */
  print_station: boolean;
  /** With connection "station": the terminal whose printer prints this one's bills. */
  station_id: string;
  printer_type: PrinterType;
  dot_matrix_protocol: DotMatrixProtocol;
  /** Dot-matrix only: after each bill, print the next bill's outlet heading so the bill can be torn
   *  off at the tear bar. Needs the print bridge, which keeps track of whether a heading is loaded. */
  continuous_paper: boolean;
  /** Blank lines between a bill's last line and the next bill's heading. 0 is allowed. */
  gap_lines: number;
  /** Blank lines fed after the last thing printed, to bring the tear point to the tear bar. In
   *  continuous mode they follow the next heading, otherwise the bill. Found by calibration. */
  feed_lines: number;
  /** Every saved bill goes straight to the printer, with no dialog or preview. Needs a connection that
   *  prints silently (bridge, direct USB or Bluetooth, or a counter printer). */
  direct_print: boolean;
}

/** A terminal that prints for others, as other terminals see it. */
export interface PrintStation {
  terminal_id: string;
  name: string;
  /** When it last asked for work. A station that hasn't is closed, or PetroPro isn't open there. */
  last_seen: string | null;
  online: boolean;
}

/** What a print station is given when it asks for work. */
export type StationWork =
  | { kind: "none" }
  | { kind: "job"; payload: PrintPayload }
  | { kind: "test"; test_id: number; requested_by: string; payload: PrintPayload };

export interface StationTest {
  id: number;
  station_id: string;
  status: PrintJobStatus;
  error: string | null;
  created_at: string;
}

export type ReceiptBlock =
  | { kind: "text"; text: string; align: "left" | "center" | "right"; bold?: boolean; double?: boolean }
  | { kind: "rule" }
  | { kind: "logo" }
  | { kind: "qr"; data: string };

export interface ReceiptDocument {
  width: number;
  blocks: ReceiptBlock[];
  /** How many leading blocks are the static outlet heading (logo, name, address, contact, GSTIN).
   *  Continuous paper prints these ahead of time, for the next bill. */
  header_end?: number;
}

/** Bytes for keeping continuous dot-matrix paper ready, from POST /print/paper. None of them is a
 *  bill: asking for them creates no bill, reserves no number and changes no stock or account. */
export interface PaperBytes {
  /** The outlet heading on its own, to put ahead of a bill when the paper has none. */
  heading_base64: string;
  /** The heading and the calibrated feed: what "Prepare paper" prints. */
  prepare_base64: string;
  /** Numbered lines for finding where the tear bar is. */
  ruler_base64: string;
  /** How many lines the heading takes, for working out the feed. */
  heading_lines: number;
}

export interface PrintJob {
  id: number;
  bill_no: number;
  kind: PrintKind;
  status: PrintJobStatus;
  terminal_id: string | null;
  connection: string;
  copies: number;
  attempts: number;
  error: string | null;
  request_key: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  /** The print station this job was sent to, or null when the requesting terminal prints it. */
  station_id: string | null;
}

export interface PrintPayload {
  /** Null for a preview or test page, which aren't print jobs. */
  job: PrintJob | null;
  document: ReceiptDocument;
  text: string;
  escpos_base64: string;
  settings: TerminalPrinterSettings;
  logo_preview: string | null;
  /** The logo's printed width, so the browser dialog and PDF draw it the size the printer does. */
  logo_width_mm: number | null;
  /** Set when the job went to a print station rather than to this terminal's own printer. */
  station: { id: string; name: string } | null;
  /** Continuous dot-matrix paper: the heading the print bridge puts ahead of this job if the paper
   *  in the printer has none. Null for every other printer. */
  paper: { heading_base64: string } | null;
}

/** Close Day's sales for one business date (apps/api's services/closeDay.ts). */
export interface CloseDaySales {
  bill_count: number;
  amount: number;
  items: { item_code: string; item_name: string; qty: number; amount: number }[];
}

/** An item as the customer portal's Purchase Order screen sees it (GET /customer/items) — no cost
 *  or wholesale prices. */
export interface CustomerItem {
  code: string;
  name: string;
  price_retail: number;
}

/** Printed bill numbering (GET/PUT /bill-numbering): separate Cash and Credit series, or one. */
export interface BillNumbering {
  fin_year: string;
  mode: "by_type" | "single";
  /** Next number of each series this financial year: C cash/UPI/card, R credit, S single. */
  next: { C: number; R: number; S: number };
}

/** Close Day's settings (apps/api's repositories/closeDaySettings.ts). */
export interface CloseDaySettings {
  /** Earliest station time ("HH:MM") a date can be closed on that date itself; null = any time. */
  min_close_time: string | null;
  /** After closing today's date: move billing straight on to tomorrow, or wait for the date to change. */
  next_date: "tomorrow" | "wait";
  /** Station time ("HH:MM") the billing date changes over — 05:30 (midnight UTC) by default. */
  day_changeover_time: string;
}

export interface CloseDaySummary {
  date: string;
  next_date: string;
  next_date_mode: CloseDaySettings["next_date"];
  /** False when billing stays shut after closing — until `next_date_opens_at`. */
  next_date_open_now: boolean;
  /** Station-local time `next_date` opens for billing, e.g. "29 Nov, 05:30". */
  next_date_opens_at: string;
  /** Whether the date can be closed now; if not, `close_blocked_reason` says why. */
  can_close: boolean;
  close_blocked_reason: string | null;
  min_close_time: string | null;
  day: CloseDaySales;
  cashier: CloseDaySales & { user_id: string; name: string };
}
