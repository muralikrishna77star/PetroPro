import type { FastifyInstance } from "fastify";
import type { SaleType } from "@petropro/shared-types";
import { reportsRepo, type Granularity } from "../repositories/reports.js";
import { stockRepo } from "../repositories/stock.js";
import { dipReadingsRepo } from "../repositories/tanks.js";
import { readingShiftsRepo } from "../repositories/pumpReadings.js";
import { purchasesRepo } from "../repositories/purchases.js";
import { getCustomerLedger } from "../services/ledger.js";
import { getMileageReport } from "../services/mileageReport.js";
import { generateGstSummaryExcel } from "../services/gstExcel.js";
import { taxReportsRepo, parseRateFilter } from "../repositories/taxReports.js";
import { taxReportExcel, type TaxReportKind } from "../services/taxReportExcel.js";
import { getCustomerStatement } from "../services/customerStatement.js";
import { parseSaleType } from "../repositories/saleTypes.js";
import { generateCustomerStatementPdf } from "../services/customerStatementPdf.js";

interface RangeQuery {
  from?: string;
  to?: string;
  granularity?: string;
  /** cash, credit, card or upi: only bills made with that sale type. Missing or "all": every bill. */
  sale_type?: string;
}

interface StatementQuery {
  from?: string;
  to?: string;
  vehicle_no?: string;
  group_by_vehicle?: string;
  with_opening?: string;
}

interface TaxQuery {
  from?: string;
  to?: string;
  rate?: string;
  sale_type?: string;
}

const SALE_TYPE_ERROR = "sale_type must be all, cash, credit, card or upi";

const TAX_REPORT_KINDS: TaxReportKind[] = ["bills", "items", "daily", "monthly"];

function isDate(value: string | undefined): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

/** Tax reports need both dates, in order, and a rate filter they understand: an empty report
 *  from a mistyped date would read as "no tax that day". */
function taxQuery(
  query: TaxQuery,
): { from: string; to: string; rate: NonNullable<ReturnType<typeof parseRateFilter>>; saleType: SaleType | null } | string {
  if (!isDate(query.from) || !isDate(query.to) || query.from > query.to) {
    return "Choose valid From and To dates in chronological order";
  }
  const rate = parseRateFilter(query.rate);
  if (rate === undefined) return "rate must be taxable, all, or a tax percentage";
  const saleType = parseSaleType(query.sale_type);
  if (saleType === undefined) return SALE_TYPE_ERROR;
  return { from: query.from, to: query.to, rate, saleType };
}

const GRANULARITIES: Granularity[] = ["day", "week", "month", "quarter", "half-year", "year"];

function resolveRange(query: RangeQuery): { from: string; to: string; granularity: Granularity } {
  const today = new Date().toISOString().slice(0, 10);
  const granularity: Granularity = GRANULARITIES.includes(query.granularity as Granularity)
    ? (query.granularity as Granularity)
    : "day";
  return { from: query.from ?? "0000-01-01", to: query.to ?? today, granularity };
}

export default async function reportRoutes(fastify: FastifyInstance) {
  // Reports are read-only, so cashiers (operators) can run them too. A "Billing screen only"
  // account still can't: plugins/auth.ts limits it to the Billing screen's own routes.
  const reportViewers = fastify.requireRole("super_admin", "owner", "operator");

  fastify.get<{ Querystring: RangeQuery & { groupBy?: string } }>(
    "/reports/sales",
    { preHandler: reportViewers },
    async (request, reply) => {
      const { from, to, granularity } = resolveRange(request.query);
      const saleType = parseSaleType(request.query.sale_type);
      if (saleType === undefined) return reply.code(400).send({ error: SALE_TYPE_ERROR });
      switch (request.query.groupBy) {
        case "cashier":
          return reportsRepo.salesByCashier(from, to, granularity, saleType);
        case "group":
          return reportsRepo.salesByGroup(from, to, granularity, saleType);
        case "group-items":
          return reportsRepo.salesByGroupItems(from, to, granularity, saleType);
        case "hsn":
          return reportsRepo.salesByHsn(from, to, granularity, saleType);
        case "item":
        case undefined:
          return reportsRepo.salesByItem(from, to, granularity, saleType);
        default:
          return reply.code(400).send({ error: "groupBy must be item, cashier, group, group-items, or hsn" });
      }
    },
  );

  fastify.get<{ Querystring: RangeQuery & { status?: string } }>(
    "/reports/bills",
    { preHandler: reportViewers },
    async (request, reply) => {
      const { from, to } = resolveRange(request.query);
      const saleType = parseSaleType(request.query.sale_type);
      if (saleType === undefined) return reply.code(400).send({ error: SALE_TYPE_ERROR });
      return reportsRepo.billRegister(from, to, request.query.status, saleType);
    },
  );

  fastify.get<{ Querystring: RangeQuery }>(
    "/reports/vehicles",
    { preHandler: reportViewers },
    async (request, reply) => {
      const { from, to } = resolveRange(request.query);
      const saleType = parseSaleType(request.query.sale_type);
      if (saleType === undefined) return reply.code(400).send({ error: SALE_TYPE_ERROR });
      return reportsRepo.vehicleSales(from, to, saleType);
    },
  );

  fastify.get<{ Querystring: RangeQuery }>("/reports/gst", { preHandler: reportViewers }, async (request, reply) => {
    const { from, to, granularity } = resolveRange(request.query);
    const saleType = parseSaleType(request.query.sale_type);
    if (saleType === undefined) return reply.code(400).send({ error: SALE_TYPE_ERROR });
    return reportsRepo.gstSummary(from, to, granularity, saleType);
  });

  fastify.get<{ Querystring: RangeQuery }>(
    "/reports/gst.xlsx",
    { preHandler: reportViewers },
    async (request, reply) => {
      const { from, to, granularity } = resolveRange(request.query);
      const saleType = parseSaleType(request.query.sale_type);
      if (saleType === undefined) return reply.code(400).send({ error: SALE_TYPE_ERROR });
      const buffer = await generateGstSummaryExcel(from, to, granularity, saleType);
      return reply
        .header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        .header("Content-Disposition", `attachment; filename="gst-summary-${from}-to-${to}.xlsx"`)
        .send(buffer);
    },
  );

  // Petbill's Tax Reports menu — see repositories/taxReports.ts for which legacy report each is.
  fastify.get<{ Params: { kind: string }; Querystring: TaxQuery }>(
    "/reports/tax/:kind",
    { preHandler: reportViewers },
    async (request, reply) => {
      const excel = request.params.kind.endsWith(".xlsx");
      const kind = request.params.kind.replace(/\.xlsx$/, "") as TaxReportKind;
      if (!TAX_REPORT_KINDS.includes(kind)) {
        return reply.code(404).send({ error: "Tax report must be bills, items, daily or monthly" });
      }
      const query = taxQuery(request.query);
      if (typeof query === "string") return reply.code(400).send({ error: query });
      const { from, to, rate, saleType } = query;
      if (excel) {
        const { buffer, filename } = await taxReportExcel(kind, from, to, rate, saleType);
        return reply
          .header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
          .header("Content-Disposition", `attachment; filename="${filename}"`)
          .send(buffer);
      }
      switch (kind) {
        case "bills":
          return taxReportsRepo.billLines(from, to, rate, saleType);
        case "items":
          return taxReportsRepo.items(from, to, rate, saleType);
        case "daily":
          return taxReportsRepo.periods(from, to, "day", rate, saleType);
        case "monthly":
          return taxReportsRepo.periods(from, to, "month", rate, saleType);
      }
    },
  );

  fastify.get<{ Querystring: RangeQuery & { item_code?: string } }>(
    "/reports/stock",
    { preHandler: reportViewers },
    async (request) => {
      const { from, to } = resolveRange(request.query);
      // Each day's dip stock beside the book figure, where every tank of the fuel was dipped.
      const dips = dipReadingsRepo.stockByItemDate(from, to, readingShiftsRepo.list());
      return stockRepo.listRange(from, to, request.query.item_code).map((r) => {
        const dip = dips.get(`${r.item_code}|${r.sdate}`) ?? null;
        return { ...r, dip_stock: dip, dip_variance: dip === null ? null : Math.round((dip - r.closing) * 100) / 100 };
      });
    },
  );

  // Opening/purchases/consumption/closing per item, bucketed by period — distinct from the raw
  // per-day "Stock Day-book" above, which carries the running `balance` the dashboard depends on.
  fastify.get<{ Querystring: RangeQuery & { item_code?: string } }>(
    "/reports/stock-summary",
    { preHandler: reportViewers },
    async (request) => {
      const { from, to, granularity } = resolveRange(request.query);
      return reportsRepo.stockSummary(from, to, granularity, request.query.item_code);
    },
  );

  fastify.get<{ Querystring: RangeQuery & { item_code?: string } }>(
    "/reports/purchases",
    { preHandler: reportViewers },
    async (request) => {
      const { from, to } = resolveRange(request.query);
      return purchasesRepo.listRange(from, to, request.query.item_code);
    },
  );

  // Group-wise view of purchases — same "group subtotal + item rows beneath" shape as
  // /reports/sales?groupBy=group-items, kept as its own endpoint since /reports/purchases above
  // stays the flat/raw per-purchase list.
  fastify.get<{ Querystring: RangeQuery }>(
    "/reports/purchases-by-group",
    { preHandler: reportViewers },
    async (request) => {
      const { from, to, granularity } = resolveRange(request.query);
      return reportsRepo.purchasesByGroupItems(from, to, granularity);
    },
  );

  fastify.get<{ Params: { code: string }; Querystring: RangeQuery }>(
    "/reports/customers/:code/ledger",
    { preHandler: reportViewers },
    async (request) => getCustomerLedger(request.params.code, request.query.from, request.query.to),
  );

  // Legacy CWS "Customer Wise Sales Report" — see services/customerStatement.ts for which of the
  // four legacy forms (CWS/CWSWO/CWSG/CWSGWO) the two flags select.
  const statementOptions = (code: string, query: StatementQuery) => {
    const today = new Date().toISOString().slice(0, 10);
    return {
      customerCode: code,
      from: query.from ?? today,
      to: query.to ?? today,
      vehicleNo: query.vehicle_no,
      groupByVehicle: query.group_by_vehicle === "1" || query.group_by_vehicle === "true",
      withOpening: query.with_opening === "1" || query.with_opening === "true",
    };
  };

  fastify.get<{ Params: { code: string }; Querystring: StatementQuery }>(
    "/reports/customers/:code/statement",
    { preHandler: reportViewers },
    async (request, reply) => {
      try {
        return getCustomerStatement(statementOptions(request.params.code, request.query));
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );

  fastify.get<{ Params: { code: string }; Querystring: StatementQuery }>(
    "/reports/customers/:code/statement.pdf",
    { preHandler: reportViewers },
    async (request, reply) => {
      let statement;
      try {
        statement = getCustomerStatement(statementOptions(request.params.code, request.query));
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
      if (statement.lines.length === 0) {
        return reply.code(404).send({ error: "No bills found on specified range" });
      }
      const buffer = await generateCustomerStatementPdf(statement);
      return reply
        .header("Content-Type", "application/pdf")
        .header(
          "Content-Disposition",
          `inline; filename="statement-${statement.customer.code}-${statement.from}-to-${statement.to}.pdf"`,
        )
        .send(buffer);
    },
  );

  fastify.get<{ Querystring: { vehicle_no?: string; from?: string; to?: string; match?: string } }>(
    "/reports/mileage",
    { preHandler: reportViewers },
    async (request, reply) => {
      const { vehicle_no, from = "0000-01-01", to = "9999-12-31", match } = request.query;
      if (!vehicle_no?.trim()) {
        return reply.code(400).send({ error: "vehicle_no query param is required" });
      }
      const validDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && (v === "0000-01-01" || v === "9999-12-31" || Number.isFinite(Date.parse(`${v}T00:00:00Z`)));
      if (!validDate(from) || !validDate(to) || from > to) {
        return reply.code(400).send({ error: "Choose valid From and To dates in chronological order" });
      }
      // VWSMAGE's own prompt: "Exactly Like" or "Containing".
      return getMileageReport({ vehicleNo: vehicle_no, from, to, vehicleMatch: match === "contains" ? "contains" : "exact" });
    },
  );
}
