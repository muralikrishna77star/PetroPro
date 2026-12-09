import type { FastifyInstance } from "fastify";
import { pumpsRepo, type NozzleInput } from "../repositories/pumps.js";
import { createPumpLayout, nozzleProblem, SetupError, suggestPumpLayout } from "../services/pumpSetup.js";
import { auditLogsRepo } from "../repositories/auditLogs.js";

export default async function pumpRoutes(fastify: FastifyInstance) {
  fastify.get("/pumps", { preHandler: fastify.authenticate }, async () => pumpsRepo.list());

  fastify.post<{ Body: { code: string; name: string } }>(
    "/pumps",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      const { code, name } = request.body ?? {};
      if (!code || !name) return reply.code(400).send({ error: "code and name are required" });
      if (pumpsRepo.get(code)) return reply.code(409).send({ error: `Pump ${code} already exists` });
      return reply.code(201).send(pumpsRepo.create({ code, name }));
    },
  );

  fastify.put<{ Params: { code: string }; Body: { name?: string; active?: boolean } }>(
    "/pumps/:code",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      const { name, active } = request.body ?? {};
      if (name !== undefined && !name.trim()) return reply.code(400).send({ error: "name can't be empty" });
      if (name === undefined && active === undefined) return reply.code(400).send({ error: "name or active is required" });
      const updated = pumpsRepo.update(request.params.code, { name: name?.trim(), active });
      if (!updated) return reply.code(404).send({ error: "Pump not found" });
      return updated;
    },
  );

  fastify.get("/pumps/nozzles", { preHandler: fastify.authenticate }, async () => pumpsRepo.listNozzles());

  // A starter layout from the station's own fuel items, for the owner to edit in Settings.
  fastify.get("/pumps/template", { preHandler: fastify.requireRole("super_admin", "owner") }, async () => suggestPumpLayout());

  // Creates pumps with their nozzles in one go (the edited starter layout): all of them or none.
  fastify.post<{ Body: { pumps: unknown } }>(
    "/pumps/setup",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      try {
        const pumps = createPumpLayout(request.body?.pumps);
        auditLogsRepo.record({
          user_id: request.user.sub,
          action: "create_pump_layout",
          entity_type: "pump",
          entity_id: pumps.map((p) => p.code).join(","),
          details: { pumps: request.body?.pumps },
        });
        return reply.code(201).send(pumps);
      } catch (err) {
        if (err instanceof SetupError) return reply.code(err.status).send({ error: err.message });
        throw err;
      }
    },
  );

  fastify.post<{ Params: { code: string }; Body: NozzleInput }>(
    "/pumps/:code/nozzles",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      const input = request.body ?? ({} as NozzleInput);
      if (!pumpsRepo.get(request.params.code)) return reply.code(404).send({ error: "Pump not found" });
      const problem = nozzleProblem(input);
      if (problem) return reply.code(400).send({ error: problem });
      const nozzleNo = String(input.nozzle_no).trim();
      if (pumpsRepo.findNozzle(request.params.code, nozzleNo)) {
        return reply.code(409).send({ error: `This pump already has nozzle ${nozzleNo}` });
      }
      const nozzle = pumpsRepo.createNozzle(request.params.code, { ...input, nozzle_no: nozzleNo });
      auditLogsRepo.record({
        user_id: request.user.sub,
        action: "create_nozzle",
        entity_type: "pump_nozzle",
        entity_id: nozzle.id,
        details: { pump: nozzle.pump_code, nozzle: nozzle.nozzle_no, item: nozzle.item_code, opening_meter: nozzle.opening_meter },
      });
      return reply.code(201).send(nozzle);
    },
  );

  fastify.put<{ Params: { id: string }; Body: NozzleInput }>(
    "/pumps/nozzles/:id",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      const id = Number(request.params.id);
      const current = pumpsRepo.getNozzle(id);
      if (!current) return reply.code(404).send({ error: "Nozzle not found" });
      const input = request.body ?? ({} as NozzleInput);
      const problem = nozzleProblem(input);
      if (problem) return reply.code(400).send({ error: problem });
      const nozzleNo = String(input.nozzle_no).trim();
      const clash = pumpsRepo.findNozzle(current.pump_code, nozzleNo);
      if (clash && clash.id !== id) return reply.code(409).send({ error: `This pump already has nozzle ${nozzleNo}` });
      // Once a nozzle has readings, each opens at the last one's closing: a changed set-up meter
      // would never be used, so refuse it rather than let it look like it did something.
      if (input.opening_meter !== current.opening_meter && pumpsRepo.nozzleReadingCount(id) > 0) {
        return reply.code(400).send({
          error: `This nozzle already has readings; its next one opens at ${current.next_opening.toFixed(2)}. For a reset or replaced meter, add a new nozzle and stop using this one.`,
        });
      }
      const nozzle = pumpsRepo.updateNozzle(id, { ...input, nozzle_no: nozzleNo });
      auditLogsRepo.record({
        user_id: request.user.sub,
        action: "update_nozzle",
        entity_type: "pump_nozzle",
        entity_id: id,
        details: { before: current, after: nozzle },
      });
      return nozzle;
    },
  );
}
