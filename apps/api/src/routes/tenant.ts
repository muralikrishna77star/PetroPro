import type { FastifyInstance } from "fastify";
import { tenantsRepo, type TenantInput } from "../repositories/tenants.js";
import { auditLogsRepo } from "../repositories/auditLogs.js";

/** name@bank, as UPI apps accept it. Customers' money goes here, so anything else is refused. */
const UPI_ID = /^[a-z0-9._-]{2,256}@[a-z][a-z0-9.-]{1,63}$/i;

export default async function tenantRoutes(fastify: FastifyInstance) {
  fastify.get("/tenant", { preHandler: fastify.authenticate }, async () => tenantsRepo.get());

  fastify.put<{ Body: TenantInput }>(
    "/tenant",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      const { name } = request.body ?? {};
      if (!name) return reply.code(400).send({ error: "name is required" });
      const typedUpiId = request.body.upi_id;
      const upiId = typedUpiId === undefined ? undefined : String(typedUpiId ?? "").trim() || null;
      if (upiId && !UPI_ID.test(upiId)) {
        return reply.code(400).send({ error: "Enter the UPI ID as name@bank, e.g. station@okbank" });
      }
      const updated = tenantsRepo.update({ ...request.body, upi_id: upiId });
      auditLogsRepo.record({
        user_id: request.user.sub,
        action: "update_tenant",
        entity_type: "tenant",
        // Don't dump the QR code's base64 data URL into the audit log on every save.
        details: { ...request.body, upi_id: updated.upi_id, payment_qr_code: request.body.payment_qr_code ? "[set]" : null },
      });
      return updated;
    },
  );
}
