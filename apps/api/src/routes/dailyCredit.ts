import type { FastifyInstance } from "fastify";
import { customersRepo } from "../repositories/customers.js";
import { recordReceiptWithSettlement } from "../services/customerAccounts.js";
import { auditLogsRepo } from "../repositories/auditLogs.js";
import {
  dailyCreditors,
  dailyCreditPayments,
  dailyCreditStatus,
  openDailyBills,
  planSettlement,
} from "../services/dailyCredit.js";

/** "12,15" or [12, 15] → [12, 15]; anything else is refused. */
function billList(value: unknown): number[] | undefined {
  if (value === undefined || value === null || value === "") return [];
  const parts = Array.isArray(value) ? value : String(value).split(",");
  const nos = parts.map((p) => Number(String(p).trim()));
  return nos.every((n) => Number.isInteger(n) && n > 0) ? [...new Set(nos)] : undefined;
}

/** Daily Credit (services/dailyCredit.ts): Daily Creditors' open bills and bill-by-bill payments. */
export default async function dailyCreditRoutes(fastify: FastifyInstance) {
  const counterStaff = fastify.requireRole("super_admin", "owner", "operator");

  // Billing shows the customer's position before a Daily Credit sale of `amount`.
  fastify.get<{ Params: { code: string }; Querystring: { amount?: string } }>(
    "/customers/:code/daily-credit",
    { preHandler: fastify.authenticate },
    async (request, reply) => {
      const customer = customersRepo.get(request.params.code);
      if (!customer) return reply.code(404).send({ error: "Customer not found" });
      return dailyCreditStatus(customer, Number(request.query.amount ?? 0) || 0);
    },
  );

  fastify.get("/daily-credit", { preHandler: counterStaff }, async () => dailyCreditors());

  fastify.get<{ Params: { code: string } }>("/daily-credit/:code", { preHandler: counterStaff }, async (request, reply) => {
    const customer = customersRepo.get(request.params.code);
    if (!customer) return reply.code(404).send({ error: "Customer not found" });
    return { customer, open_bills: openDailyBills(customer.code), payments: dailyCreditPayments(customer.code) };
  });

  // What a payment would settle, before it's saved.
  fastify.get<{ Params: { code: string }; Querystring: { amount?: string; bills?: string } }>(
    "/daily-credit/:code/plan",
    { preHandler: counterStaff },
    async (request, reply) => {
      const customer = customersRepo.get(request.params.code);
      if (!customer) return reply.code(404).send({ error: "Customer not found" });
      if (customer.customer_category !== "daily") return reply.code(400).send({ error: `${customer.code} isn't a Daily Creditor` });
      const bills = billList(request.query.bills);
      if (!bills) return reply.code(400).send({ error: "bills must be bill numbers separated by commas" });
      try {
        return planSettlement(customer, Number(request.query.amount), bills);
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );

  fastify.post<{
    Params: { code: string };
    Body: { amount?: number; mode?: string; cheque_no?: string | null; bank_name?: string | null; bill_nos?: number[] };
  }>("/daily-credit/:code/payments", { preHandler: counterStaff }, async (request, reply) => {
    const customer = customersRepo.get(request.params.code);
    if (!customer) return reply.code(404).send({ error: "Customer not found" });
    if (customer.customer_category !== "daily") return reply.code(400).send({ error: `${customer.code} isn't a Daily Creditor` });
    const body = request.body ?? {};
    const bills = billList(body.bill_nos);
    if (!bills) return reply.code(400).send({ error: "bill_nos must be bill numbers" });
    const mode = String(body.mode ?? "cash").trim().toLowerCase() || "cash";
    try {
      const result = recordReceiptWithSettlement(
        {
          customer_code: customer.code,
          amount: Number(body.amount),
          mode,
          cheque_no: body.cheque_no ?? null,
          bank_name: body.bank_name ?? null,
          cashier_id: request.user.sub,
        },
        bills,
      );
      auditLogsRepo.record({
        user_id: request.user.sub,
        action: "daily_credit_payment",
        entity_type: "customer",
        entity_id: customer.code,
        details: {
          rec_no: result.receipt.rec_no,
          amount: result.receipt.amount,
          mode,
          settled: result.settlement?.allocations.map((a) => ({ bill_no: a.bill_no, amount: a.amount })) ?? [],
        },
      });
      return reply.code(201).send(result);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
}
