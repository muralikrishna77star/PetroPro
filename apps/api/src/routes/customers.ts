import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { customersRepo, type CustomerInput } from "../repositories/customers.js";
import { setOpeningBalance } from "../services/customerAccounts.js";
import { auditLogsRepo } from "../repositories/auditLogs.js";
import { hashPassword } from "../services/auth.js";
import {
  customerPasswordProblem,
  decryptCustomerPassword,
  encryptCustomerPassword,
} from "../services/customerPasswords.js";
import { fleetStatus } from "../services/fleetCards.js";
import { businessDateRepo } from "../repositories/businessDate.js";

function generateTempPassword(): string {
  return crypto.randomBytes(6).toString("hex");
}

export default async function customerRoutes(fastify: FastifyInstance) {
  fastify.get("/customers", { preHandler: fastify.authenticate }, async () => customersRepo.list());

  fastify.get<{ Params: { code: string } }>(
    "/customers/:code",
    { preHandler: fastify.authenticate },
    async (request, reply) => {
      const customer = customersRepo.get(request.params.code);
      if (!customer) return reply.code(404).send({ error: "Customer not found" });
      return customer;
    },
  );

  // Billing shows a fleet customer's position before a Fleet Card sale: what they owe, their
  // limit and repay days, the oldest unpaid Fleet Card bill, and why a sale of `amount` would be
  // refused (services/fleetCards.ts).
  fastify.get<{ Params: { code: string }; Querystring: { amount?: string } }>(
    "/customers/:code/fleet-status",
    { preHandler: fastify.authenticate },
    async (request, reply) => {
      const customer = customersRepo.get(request.params.code);
      if (!customer) return reply.code(404).send({ error: "Customer not found" });
      const amount = Number(request.query.amount ?? 0) || 0;
      return fleetStatus(customer, businessDateRepo.get(), amount);
    },
  );

  fastify.post<{ Body: CustomerInput }>(
    "/customers",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => reply.code(201).send(customersRepo.create(request.body)),
  );

  fastify.put<{ Params: { code: string }; Body: Omit<CustomerInput, "code"> }>(
    "/customers/:code",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      const updated = customersRepo.update(request.params.code, request.body);
      if (!updated) return reply.code(404).send({ error: "Customer not found" });
      return updated;
    },
  );

  // Report preference is intentionally separate from profile edits to avoid accidental resets.
  fastify.put<{ Params: { code: string }; Body: { report_style: "legacy" | "modern" } }>(
    "/customers/:code/report-style",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      const style = request.body?.report_style;
      if (style !== "legacy" && style !== "modern") return reply.code(400).send({ error: "Choose legacy or modern" });
      const previous = customersRepo.get(request.params.code);
      if (!previous) return reply.code(404).send({ error: "Customer not found" });
      const updated = customersRepo.setReportStyle(previous.code, style);
      if (previous.report_style !== style) auditLogsRepo.record({ user_id: request.user.sub,
        action: "set_customer_report_style", entity_type: "customer", entity_id: previous.code,
        details: { from: previous.report_style, to: style } });
      return updated;
    },
  );

  // Provisions/resets a customer's portal login (routes/customerAuth.ts). No self-signup: the owner
  // or Super Admin types the password (or leaves it blank for a generated one) and gives it to the
  // customer, who signs in with their customer code or email. No email is needed.
  fastify.post<{ Params: { code: string }; Body: { password?: string } }>(
    "/customers/:code/set-password",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      const customer = customersRepo.get(request.params.code);
      if (!customer) return reply.code(404).send({ error: "Customer not found" });

      const typed = request.body?.password;
      const password = typed ? typed : generateTempPassword();
      const problem = customerPasswordProblem(password);
      if (problem) return reply.code(400).send({ error: problem });

      customersRepo.setPasswordHash(customer.code, hashPassword(password), encryptCustomerPassword(password));
      auditLogsRepo.record({
        user_id: request.user.sub,
        action: "set_customer_password",
        entity_type: "customer",
        entity_id: customer.code,
        details: { chosen_by_staff: Boolean(typed) },
      });
      return { code: customer.code, password, temporaryPassword: password };
    },
  );

  // The owner and Super Admin can look a customer's portal password up again, to remind them.
  // Each look is in the audit log. `password` is null when none is set, or when it was set before
  // passwords were kept (then `set` is still true: set it again to be able to see it).
  fastify.get<{ Params: { code: string } }>(
    "/customers/:code/password",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const customer = customersRepo.getWithAuth(request.params.code);
      if (!customer) return reply.code(404).send({ error: "Customer not found" });
      const password = decryptCustomerPassword(customer.password_enc);
      if (customer.password_hash) {
        auditLogsRepo.record({
          user_id: request.user.sub,
          action: "view_customer_password",
          entity_type: "customer",
          entity_id: customer.code,
        });
      }
      return { code: customer.code, set: Boolean(customer.password_hash), password };
    },
  );

  // Legacy OP_BAL: one-time starting due-amount for a customer (onboarding/migration).
  fastify.post<{ Params: { code: string }; Body: { op_date: string; op_balance: number } }>(
    "/customers/:code/opening-balance",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      const { op_date, op_balance } = request.body ?? {};
      if (!op_date || op_balance === undefined) {
        return reply.code(400).send({ error: "op_date and op_balance are required" });
      }
      try {
        const balance = setOpeningBalance({ customer_code: request.params.code, op_date, op_balance });
        auditLogsRepo.record({
          user_id: request.user.sub,
          action: "set_opening_balance",
          entity_type: "customer",
          entity_id: request.params.code,
          details: { op_date, op_balance },
        });
        return reply.code(201).send(balance);
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );
}
