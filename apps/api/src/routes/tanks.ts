import fs from "node:fs";
import type { FastifyInstance, FastifyReply } from "fastify";
import { auditLogsRepo } from "../repositories/auditLogs.js";
import { dipReadingsRepo, tanksRepo, type TankInput } from "../repositories/tanks.js";
import { photoLocation } from "../services/pumpPhotos.js";
import { ReadingError } from "../services/pumpReadings.js";
import { cleanChart, recordDip, tankProblem, voidDip, type RecordDipInput } from "../services/dipReadings.js";

/** A photo arrives as base64 in JSON, a third bigger than the image itself. */
const DIP_BODY_LIMIT = 5 * 1024 * 1024;

function sendError(reply: FastifyReply, err: unknown) {
  if (err instanceof ReadingError) return reply.code(err.status).send({ error: err.message });
  throw err;
}

function tankInput(body: Partial<TankInput>) {
  return {
    name: typeof body.name === "string" ? body.name.trim() : "",
    item_code: body.item_code ?? "",
    capacity_litres: body.capacity_litres ?? null,
    active: body.active,
  };
}

export default async function tankRoutes(fastify: FastifyInstance) {
  fastify.get("/tanks", { preHandler: fastify.authenticate }, async () => tanksRepo.list());

  fastify.post<{ Body: Partial<TankInput> }>(
    "/tanks",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      const body = request.body ?? {};
      const problem = tankProblem(body, true);
      if (problem) return reply.code(400).send({ error: problem });
      const code = String(body.code).trim();
      if (tanksRepo.get(code)) return reply.code(409).send({ error: `Tank ${code} already exists` });
      const tank = tanksRepo.create({ code, ...tankInput(body) });
      auditLogsRepo.record({ user_id: request.user.sub, action: "create_tank", entity_type: "tank", entity_id: code, details: tank });
      return reply.code(201).send(tank);
    },
  );

  fastify.put<{ Params: { code: string }; Body: Partial<TankInput> }>(
    "/tanks/:code",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      if (!tanksRepo.get(request.params.code)) return reply.code(404).send({ error: "Tank not found" });
      const body = request.body ?? {};
      const problem = tankProblem(body, false);
      if (problem) return reply.code(400).send({ error: problem });
      const tank = tanksRepo.update(request.params.code, tankInput(body));
      auditLogsRepo.record({ user_id: request.user.sub, action: "update_tank", entity_type: "tank", entity_id: request.params.code, details: tank });
      return tank;
    },
  );

  fastify.get<{ Params: { code: string } }>(
    "/tanks/:code/chart",
    { preHandler: fastify.authenticate },
    async (request, reply) => {
      if (!tanksRepo.get(request.params.code)) return reply.code(404).send({ error: "Tank not found" });
      return tanksRepo.chart(request.params.code);
    },
  );

  // The whole chart at once, as pasted from the oil company's table. An empty list removes it,
  // and the tank takes dips in litres again.
  fastify.put<{ Params: { code: string }; Body: { points?: unknown } }>(
    "/tanks/:code/chart",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      if (!tanksRepo.get(request.params.code)) return reply.code(404).send({ error: "Tank not found" });
      try {
        const raw = request.body?.points;
        const points = Array.isArray(raw) && raw.length === 0 ? [] : cleanChart(raw);
        const chart = tanksRepo.replaceChart(request.params.code, points);
        auditLogsRepo.record({
          user_id: request.user.sub,
          action: "update_tank_chart",
          entity_type: "tank",
          entity_id: request.params.code,
          details: { points: chart.length, max_cm: chart.at(-1)?.dip_cm ?? null, max_litres: chart.at(-1)?.litres ?? null },
        });
        return chart;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  fastify.post<{ Body: RecordDipInput }>(
    "/dip-readings",
    { preHandler: fastify.requireRole("super_admin", "owner", "operator", "field_operator"), bodyLimit: DIP_BODY_LIMIT },
    async (request, reply) => {
      try {
        const dip = recordDip(request.body ?? ({} as RecordDipInput), request.user.sub);
        auditLogsRepo.record({
          user_id: request.user.sub,
          action: "record_dip_reading",
          entity_type: "dip_reading",
          entity_id: dip.id,
          details: { tank: dip.tank_code, shift: dip.shift, business_date: dip.business_date, dip_cm: dip.dip_cm, litres: dip.litres },
        });
        return reply.code(201).send(dip);
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  fastify.get<{ Params: { id: string } }>(
    "/dip-readings/:id/photo",
    { preHandler: fastify.authenticate },
    async (request, reply) => {
      const file = dipReadingsRepo.photoFile(Number(request.params.id));
      const location = file ? photoLocation(file) : null;
      if (!location) return reply.code(404).send({ error: "Photo not found" });
      return reply
        .header("Content-Type", location.mime)
        .header("Cache-Control", "private, max-age=604800, immutable")
        .send(fs.createReadStream(location.filePath));
    },
  );

  fastify.post<{ Params: { id: string }; Body: { reason?: string } }>(
    "/dip-readings/:id/void",
    { preHandler: fastify.requireRole("super_admin", "owner", "operator", "field_operator") },
    async (request, reply) => {
      try {
        const dip = voidDip(Number(request.params.id), request.user, request.body?.reason ?? "");
        auditLogsRepo.record({
          user_id: request.user.sub,
          action: "void_dip_reading",
          entity_type: "dip_reading",
          entity_id: dip.id,
          details: { reason: dip.void_reason, tank: dip.tank_code, litres: dip.litres },
        });
        return dip;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );
}
