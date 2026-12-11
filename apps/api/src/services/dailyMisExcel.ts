import ExcelJS from "exceljs";
import { tenantsRepo } from "../repositories/tenants.js";
import { dailyMis } from "./dailyMis.js";
import type { SaleType } from "@petropro/shared-types";
import { SALE_TYPE_LABELS } from "../repositories/saleTypes.js";

const MONEY = '"₹"#,##0.00';
const QTY = "#,##0.00";

type Cell = string | number | null;
interface Column {
  header: string;
  width: number;
  format?: string;
}

function addSheet(workbook: ExcelJS.Workbook, name: string, title: string, columns: Column[], rows: Cell[][], note?: string) {
  const sheet = workbook.addWorksheet(name);
  sheet.addRow([title]).font = { bold: true, size: 13 };
  if (note) sheet.addRow([note]).font = { italic: true };
  sheet.addRow([]);
  sheet.addRow(columns.map((c) => c.header)).font = { bold: true };
  columns.forEach((c, i) => {
    sheet.getColumn(i + 1).width = c.width;
    if (c.format) sheet.getColumn(i + 1).numFmt = c.format;
  });
  for (const row of rows) sheet.addRow(row);
  return sheet;
}

/** The Daily MIS as a workbook: a summary, then one sheet per tab, as on screen. */
export async function dailyMisWorkbook(date: string, shift: string | null): Promise<Buffer> {
  const mis = dailyMis(date, shift);
  const station = tenantsRepo.get().name;
  const scope = `${station} — Daily MIS, ${date}, ${shift ?? "whole day"}`;
  const workbook = new ExcelJS.Workbook();

  addSheet(
    workbook,
    "Summary",
    scope,
    [
      { header: "Fuel", width: 24 },
      { header: "Meter litres", width: 14, format: QTY },
      { header: "Meter amount", width: 16, format: MONEY },
      { header: "Billed litres", width: 14, format: QTY },
      { header: "Billed amount", width: 16, format: MONEY },
      { header: "Not billed litres", width: 16, format: QTY },
      { header: "Not billed amount", width: 18, format: MONEY },
    ],
    [
      ...mis.fuels.map((f) => [f.item_name, f.meter_litres, f.meter_amount, f.billed_litres, f.billed_amount, f.unbilled_litres, f.unbilled_amount]),
      ["Total", mis.totals.meter_litres, mis.totals.meter_amount, null, mis.totals.billed_amount, null, mis.totals.difference],
    ],
    mis.sales.available ? undefined : "Bills can't be split by shift until every reading shift has a start time (Settings).",
  );

  addSheet(
    workbook,
    "Meter Reading",
    scope,
    [
      { header: "Pump", width: 22 },
      { header: "Nozzle", width: 8 },
      { header: "Item", width: 20 },
      { header: "Meter start", width: 14, format: QTY },
      { header: "Meter end", width: 14, format: QTY },
      { header: "Quantity", width: 12, format: QTY },
      { header: "Test", width: 10, format: QTY },
      { header: "Sale qty", width: 12, format: QTY },
      { header: "Rate", width: 10, format: MONEY },
      { header: "Amount", width: 16, format: MONEY },
      { header: "Entered by", width: 16 },
    ],
    mis.meter.map((r) => [
      r.pump_name,
      r.nozzle_no,
      r.item_name,
      r.opening,
      r.closing,
      r.readings ? r.litres + r.testing : null,
      r.readings ? r.testing : null,
      r.readings ? r.litres : null,
      r.rate,
      r.readings ? r.amount : null,
      r.readings ? r.entered_by_name : "Not read",
    ]),
  );

  addSheet(
    workbook,
    "Dip Reading",
    scope,
    [
      { header: "Tank", width: 22 },
      { header: "Item", width: 20 },
      { header: "Shift", width: 14 },
      { header: "Dip (cm)", width: 10, format: QTY },
      { header: "Stock (L)", width: 14, format: QTY },
      { header: "Capacity (L)", width: 14, format: QTY },
      { header: "Room left (L)", width: 14, format: QTY },
      { header: "Entered by", width: 16 },
    ],
    mis.tanks.map((t) => [t.tank_name, t.item_name, t.shift, t.dip_cm, t.litres, t.capacity_litres, t.ullage, t.entered_by_name ?? "Not dipped"]),
  );

  addSheet(
    workbook,
    "Stock",
    `${station} — Book stock against dip, ${date}`,
    [
      { header: "Item", width: 22 },
      { header: "Opening", width: 14, format: QTY },
      { header: "Receipts", width: 14, format: QTY },
      { header: "Sales", width: 14, format: QTY },
      { header: "Book closing", width: 14, format: QTY },
      { header: "Dip stock", width: 14, format: QTY },
      { header: "Gain / loss", width: 14, format: QTY },
    ],
    mis.stock.map((s) => [s.item_name, s.opening, s.receipts, s.sales, s.book_closing, s.dip_stock, s.variance]),
  );

  addSheet(
    workbook,
    "Sales",
    scope,
    [
      { header: "Item", width: 24 },
      { header: "Quantity", width: 14, format: QTY },
      { header: "Amount", width: 16, format: MONEY },
      { header: "Bills", width: 10 },
    ],
    [
      ...mis.sales.items.map((s) => [s.item_name, s.qty, s.amount, s.bills]),
      [],
      ["Payment", null, null, null],
      ...mis.sales.payments.map((p) => [(SALE_TYPE_LABELS[p.payment_type as SaleType] ?? p.payment_type).toUpperCase(), null, p.amount, p.bills]),
    ],
  );

  addSheet(
    workbook,
    "Receipts",
    `${station} — Receipts, ${date}`,
    [
      { header: "Receipt", width: 10 },
      { header: "Customer", width: 28 },
      { header: "Mode", width: 10 },
      { header: "Cheque / ref", width: 16 },
      { header: "Amount", width: 16, format: MONEY },
    ],
    mis.receipts.map((r) => [r.rec_no, r.customer_name ?? r.customer_code, r.mode, r.cheque_no, r.amount]),
  );

  addSheet(
    workbook,
    "Purchase",
    `${station} — Purchases, ${date}`,
    [
      { header: "Item", width: 24 },
      { header: "Invoice", width: 14 },
      { header: "Quantity", width: 14, format: QTY },
      { header: "Value", width: 16, format: MONEY },
    ],
    mis.purchases.map((p) => [p.item_name, p.invoice_no, p.qty, p.value]),
  );

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
