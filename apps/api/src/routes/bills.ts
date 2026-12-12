import type { FastifyInstance } from "fastify";
import { billsRepo } from "../repositories/bills.js";
import { SALE_TYPES } from "../repositories/saleTypes.js";
import { moveBillSaleType } from "../services/dailyCredit.js";
import { businessDateRepo } from "../repositories/businessDate.js";
import {
  settlePendingTransaction,
  createWalkInBill,
  cancelBill,
  type ExtraLineInput,
  type WalkInLineInput,
} from "../services/billing.js";
import { amountInWords } from "../services/money.js";
import { generateInvoicePdf } from "../services/invoicePdf.js";
import { auditLogsRepo } from "../repositories/auditLogs.js";
import { config } from "../config.js";

// How long a QR/share link stays valid — long enough for a customer to scan the printed/
// on-screen code at the counter and open it, short enough that a photo of an old receipt
// doesn't stay a live link indefinitely.
const SHARE_LINK_TTL = "30m";

export default async function billRoutes(fastify: FastifyInstance) {
  fastify.get<{ Querystring: { vehicle_no?: string; customer_code?: string } }>(
    "/bills/last",
    { preHandler: fastify.authenticate },
    async (request, reply) => {
      const { vehicle_no, customer_code } = request.query;
      const bill = billsRepo.getLast({ vehicleNo: vehicle_no, customerCode: customer_code });
      if (!bill) return reply.code(404).send({ error: "No bills found" });
      return {
        bill,
        lines: billsRepo.getLines(bill.bill_no),
        amountInWords: amountInWords(bill.grand_total),
      };
    },
  );

  fastify.get<{ Querystring: { limit?: string } }>(
    "/bills/recent",
    { preHandler: fastify.authenticate },
    async (request) => {
      const limit = Math.min(Number(request.query.limit) || 5, 20);
      return billsRepo.listRecent(limit);
    },
  );

  // Looking a bill up by the number printed on it (not the internal id): every bill with that
  // number, newest first, since Cash and Credit bills — and each financial year — count separately.
  fastify.get<{ Querystring: { number?: string } }>(
    "/bills/find",
    { preHandler: fastify.authenticate },
    async (request, reply) => {
      const number = Number(request.query.number);
      if (!Number.isInteger(number) || number <= 0) return reply.code(400).send({ error: "Enter a bill number" });
      return billsRepo.findByNumber(number);
    },
  );

  fastify.get<{ Params: { billNo: string } }>(
    "/bills/:billNo",
    { preHandler: fastify.authenticate },
    async (request, reply) => {
      const billNo = Number(request.params.billNo);
      const bill = billsRepo.get(billNo);
      if (!bill) return reply.code(404).send({ error: "Bill not found" });
      return {
        bill,
        lines: billsRepo.getLines(billNo),
        amountInWords: amountInWords(bill.grand_total),
      };
    },
  );

  // Print-ready invoice (also serves duplicate/reprint requests — same bill, regenerated on demand).
  fastify.get<{ Params: { billNo: string } }>(
    "/bills/:billNo/pdf",
    { preHandler: fastify.authenticate },
    async (request, reply) => {
      try {
        const buffer = await generateInvoicePdf(Number(request.params.billNo));
        return reply
          .header("Content-Type", "application/pdf")
          .header("Content-Disposition", `inline; filename="invoice-${request.params.billNo}.pdf"`)
          .send(buffer);
      } catch (err) {
        return reply.code(404).send({ error: (err as Error).message });
      }
    },
  );

  // Mints a short-lived, single-bill link for the QR-code invoice flow (Community edition — see
  // PetroPro_WhatsApp_Invoice_Module_Claude_Prompt.pdf). Any signed-in staff member can generate
  // one for a bill they can already see (same gate as the PDF route above), independent of
  // whether the customer has a portal account — this is what lets a walk-in cash customer with
  // no account scan a QR and land on their own invoice.
  fastify.get<{ Params: { billNo: string } }>(
    "/bills/:billNo/share-link",
    { preHandler: fastify.authenticate },
    async (request, reply) => {
      const billNo = Number(request.params.billNo);
      if (!billsRepo.get(billNo)) return reply.code(404).send({ error: "Bill not found" });
      const token = fastify.jwt.sign({ sub: String(billNo), role: "invoice" }, { expiresIn: SHARE_LINK_TTL });
      return {
        token,
        url: `${config.webAppUrl}/i/${billNo}?t=${token}`,
        expiresInSeconds: 30 * 60,
      };
    },
  );

  // Direct walk-in billing (Phase 2) — cashier enters a bill without an attendant pending transaction.
  // Also used by field_operator's pump-side "settle now" self-checkout (cash/card only — see below).
  fastify.post<{
    Body: {
      paymentType: string;
      customerCode?: string;
      vehicleNo?: string;
      orderNo?: string;
      fulfillOrderNo?: number;
      pumpCode?: string;
      clientRef?: string;
      expectedTotal?: number;
      lines: WalkInLineInput[];
    };
  }>(
    "/bills",
    { preHandler: fastify.requireRole("super_admin", "owner", "operator", "field_operator") },
    async (request, reply) => {
      const { paymentType, customerCode, vehicleNo, orderNo, fulfillOrderNo, pumpCode, clientRef, expectedTotal, lines } =
        request.body ?? {};
      if (!paymentType || !lines?.length) {
        return reply.code(400).send({ error: "paymentType and at least one line are required" });
      }
      if (!(SALE_TYPES as string[]).includes(paymentType)) {
        return reply.code(400).send({ error: `Unknown payment type: ${paymentType}` });
      }
      // A field_operator settles their own pump-side sale directly, but can't extend credit —
      // that requires the customer verification the cashier/billing screen does.
      if ((paymentType === "credit" || paymentType === "daily_credit") && request.user.role === "field_operator") {
        return reply.code(403).send({ error: "Field operators cannot create credit or Daily Credit sales" });
      }
      try {
        const result = createWalkInBill({
          cashierId: request.user.sub,
          paymentType,
          customerCode,
          vehicleNo,
          orderNo,
          fulfillOrderNo: fulfillOrderNo == null ? undefined : Number(fulfillOrderNo),
          pumpCode,
          clientRef,
          expectedTotal,
          lines,
        });
        return reply.code(201).send(result);
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );

  // Cashier accepts payment for a pending transaction (+ optional extra items) -> invoice.
  fastify.post<{
    Body: { pendingId: number; paymentType: string; extraLines?: ExtraLineInput[]; expectedTotal?: number };
  }>(
    "/bills/settle",
    { preHandler: fastify.requireRole("super_admin", "owner", "operator") },
    async (request, reply) => {
      const { pendingId, paymentType, extraLines, expectedTotal } = request.body ?? {};
      if (!pendingId || !paymentType) {
        return reply.code(400).send({ error: "pendingId and paymentType are required" });
      }
      if (!(SALE_TYPES as string[]).includes(paymentType)) {
        return reply.code(400).send({ error: `Unknown payment type: ${paymentType}` });
      }
      try {
        const result = settlePendingTransaction({
          pendingId,
          cashierId: request.user.sub,
          paymentType,
          extraLines,
          expectedTotal,
        });
        return reply.code(201).send(result);
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );

  // Cash → Daily Credit (or an unpaid Daily Credit bill back to Cash): services/dailyCredit.ts.
  // A cashier may move a bill of the open business day; the owner and super admin any day's.
  fastify.post<{ Params: { billNo: string }; Body: { to?: string; customerCode?: string | null } }>(
    "/bills/:billNo/sale-type",
    { preHandler: fastify.requireRole("super_admin", "owner", "operator") },
    async (request, reply) => {
      const to = request.body?.to;
      if (to !== "daily_credit" && to !== "cash") return reply.code(400).send({ error: "to must be daily_credit or cash" });
      try {
        const { bill, from } = moveBillSaleType(
          Number(request.params.billNo),
          to,
          request.body?.customerCode,
          request.user,
          businessDateRepo.get(),
        );
        auditLogsRepo.record({
          user_id: request.user.sub,
          action: "move_bill_sale_type",
          entity_type: "bill",
          entity_id: bill.bill_no,
          details: { from, to, customer_code: bill.customer_code, grand_total: bill.grand_total },
        });
        return bill;
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );

  // Legacy BILLCNCS: cancel a bill (admin/manager only — not a cashier self-service action).
  fastify.post<{ Params: { billNo: string } }>(
    "/bills/:billNo/cancel",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      try {
        const bill = cancelBill(Number(request.params.billNo), request.user.sub);
        auditLogsRepo.record({
          user_id: request.user.sub,
          action: "cancel_bill",
          entity_type: "bill",
          entity_id: bill.bill_no,
          details: { grand_total: bill.grand_total },
        });
        return bill;
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );
}
