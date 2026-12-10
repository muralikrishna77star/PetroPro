import fs from "node:fs";
import type { FastifyInstance, FastifyReply } from "fastify";
import { auditLogsRepo } from "../repositories/auditLogs.js";
import { pumpReadingsRepo } from "../repositories/pumpReadings.js";
import { businessDateRepo } from "../repositories/businessDate.js";
import { photoLocation } from "../services/pumpPhotos.js";
import {
  readingContext,
  readingDay,
  recordReading,
  replaceReadingShifts,
  ReadingError,
  voidReading,
  type RecordReadingInput,
} from "../services/pumpReadings.js";

/** A phone photo arrives as base64 in JSON, a third bigger than the image itself. */
const READING_BODY_LIMIT = 5 * 1024 * 1024;

function sendError(reply: FastifyReply, err: unknown) {
  if (err instanceof ReadingError) return reply.code(err.status).send({ error: err.message });
  throw err;
}

export default async function pumpReadingRoutes(fastify: FastifyInstance) {
  // Everything the entry screen needs in one call. Every staff role may take readings.
  fastify.get("/pump-readings/context", { preHandler: fastify.authenticate }, async () => readingContext());

  // One business date's readings, its meter-vs-billed check, and which nozzles are still unread.
  fastify.get<{ Querystring: { date?: string } }>(
    "/pump-readings",
    { preHandler: fastify.authenticate },
    async (request, reply) => {
      const date = request.query.date ?? businessDateRepo.get();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return reply.code(400).send({ error: "date must be YYYY-MM-DD" });
      return readingDay(date);
    },
  );

  fastify.post<{ Body: RecordReadingInput }>(
    "/pump-readings",
    {
      preHandler: fastify.requireRole("super_admin", "owner", "operator", "field_operator"),
      bodyLimit: READING_BODY_LIMIT,
    },
    async (request, reply) => {
      try {
        const reading = recordReading(request.body ?? ({} as RecordReadingInput), request.user.sub);
        auditLogsRepo.record({
          user_id: request.user.sub,
          action: "record_pump_reading",
          entity_type: "pump_reading",
          entity_id: reading.id,
          details: {
            pump: reading.pump_code,
            nozzle: reading.nozzle_no,
            shift: reading.shift,
            business_date: reading.business_date,
            opening: reading.opening_reading,
            closing: reading.closing_reading,
            litres: reading.litres,
            amount: reading.amount,
          },
        });
        return reply.code(201).send(reading);
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  fastify.get<{ Params: { id: string } }>(
    "/pump-readings/:id/photo",
    { preHandler: fastify.authenticate },
    async (request, reply) => {
      const file = pumpReadingsRepo.photoFile(Number(request.params.id));
      const location = file ? photoLocation(file) : null;
      if (!location) return reply.code(404).send({ error: "Photo not found" });
      // A reading's photo never changes, so the browser may keep it.
      return reply
        .header("Content-Type", location.mime)
        .header("Cache-Control", "private, max-age=604800, immutable")
        .send(fs.createReadStream(location.filePath));
    },
  );

  fastify.post<{ Params: { id: string }; Body: { reason?: string } }>(
    "/pump-readings/:id/void",
    { preHandler: fastify.requireRole("super_admin", "owner", "operator", "field_operator") },
    async (request, reply) => {
      try {
        const reading = voidReading(Number(request.params.id), request.user, request.body?.reason ?? "");
        auditLogsRepo.record({
          user_id: request.user.sub,
          action: "void_pump_reading",
          entity_type: "pump_reading",
          entity_id: reading.id,
          details: { reason: reading.void_reason, litres: reading.litres, amount: reading.amount },
        });
        return reading;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  fastify.put<{ Body: { shifts: unknown } }>(
    "/pump-readings/shifts",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      try {
        const shifts = replaceReadingShifts(request.body?.shifts);
        auditLogsRepo.record({
          user_id: request.user.sub,
          action: "update_reading_shifts",
          entity_type: "settings",
          entity_id: "reading_shifts",
          details: { shifts },
        });
        return { shifts: shifts.map((s) => s.name), shift_times: shifts };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );
}
