import type { FastifyInstance } from "fastify";
import { settingsRepo, SETTINGS_KEYS, type Settings } from "../repositories/settings.js";
import { auditLogsRepo } from "../repositories/auditLogs.js";
import { billNumbersRepo, type BillNumberingMode } from "../repositories/billNumbers.js";
import { businessDateRepo } from "../repositories/businessDate.js";

export default async function settingsRoutes(fastify: FastifyInstance) {
  // Cashiers read these too: Billing needs to know whether offline billing is allowed. They're
  // YES/NO flags with nothing private in them, and only an owner can change them.
  fastify.get(
    "/settings",
    { preHandler: fastify.requireRole("super_admin", "owner", "operator") },
    async () => settingsRepo.getAll(),
  );

  fastify.put<{ Body: Partial<Settings> }>(
    "/settings",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      const body = request.body ?? {};
      for (const [key, value] of Object.entries(body)) {
        if (!SETTINGS_KEYS.includes(key as (typeof SETTINGS_KEYS)[number])) {
          return reply.code(400).send({ error: `Unknown setting: ${key}` });
        }
        if (value !== "YES" && value !== "NO") {
          return reply.code(400).send({ error: `${key} must be YES or NO` });
        }
      }
      const updated = settingsRepo.setMany(body);
      auditLogsRepo.record({
        user_id: request.user.sub,
        action: "update_settings",
        entity_type: "settings",
        details: body,
      });
      return updated;
    },
  );

  // Printed bill numbers (repositories/billNumbers.ts): separate Cash and Credit series, as in
  // Petbill, or one series for all bills; either way they start again at 1 every 1 April.
  fastify.get("/bill-numbering", { preHandler: fastify.requireRole("super_admin", "owner") }, async () =>
    billNumbersRepo.nextNumbers(businessDateRepo.get()),
  );

  fastify.put<{ Body: { mode?: BillNumberingMode } }>(
    "/bill-numbering",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      try {
        const mode = billNumbersRepo.setMode(request.body?.mode as BillNumberingMode);
        auditLogsRepo.record({ user_id: request.user.sub, action: "update_bill_numbering", entity_type: "settings", details: { mode } });
        return billNumbersRepo.nextNumbers(businessDateRepo.get());
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );
}
