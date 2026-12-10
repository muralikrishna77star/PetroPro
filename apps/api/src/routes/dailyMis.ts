import type { FastifyInstance, FastifyReply } from "fastify";
import { auditLogsRepo } from "../repositories/auditLogs.js";
import { businessDateRepo } from "../repositories/businessDate.js";
import { ReadingError } from "../services/pumpReadings.js";
import { dailyMis, runAutoCashSale } from "../services/dailyMis.js";
import { dailyMisWorkbook } from "../services/dailyMisExcel.js";

interface MisQuery {
  date?: string;
  shift?: string;
}

function sendError(reply: FastifyReply, err: unknown) {
  if (err instanceof ReadingError) return reply.code(err.status).send({ error: err.message });
  throw err;
}

/** An empty or missing shift means the whole day. */
function parse(query: MisQuery): { date: string; shift: string | null } | { error: string } {
  const date = query.date || businessDateRepo.get();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "date must be YYYY-MM-DD" };
  return { date, shift: query.shift?.trim() ? query.shift.trim() : null };
}

export default async function dailyMisRoutes(fastify: FastifyInstance) {
  const counterStaff = fastify.requireRole("super_admin", "owner", "operator");

  fastify.get<{ Querystring: MisQuery }>("/daily-mis", { preHandler: counterStaff }, async (request, reply) => {
    const q = parse(request.query);
    if ("error" in q) return reply.code(400).send({ error: q.error });
    try {
      return dailyMis(q.date, q.shift);
    } catch (err) {
      return sendError(reply, err);
    }
  });

  fastify.get<{ Querystring: MisQuery }>("/daily-mis.xlsx", { preHandler: counterStaff }, async (request, reply) => {
    const q = parse(request.query);
    if ("error" in q) return reply.code(400).send({ error: q.error });
    try {
      const buffer = await dailyMisWorkbook(q.date, q.shift);
      const name = `daily-mis-${q.date}${q.shift ? `-${q.shift.replace(/[^A-Za-z0-9]+/g, "-")}` : ""}.xlsx`;
      return reply
        .header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        .header("Content-Disposition", `attachment; filename="${name}"`)
        .send(buffer);
    } catch (err) {
      return sendError(reply, err);
    }
  });

  fastify.post<{ Body: MisQuery }>("/daily-mis/auto-cash-sale", { preHandler: counterStaff }, async (request, reply) => {
    const q = parse(request.body ?? {});
    if ("error" in q) return reply.code(400).send({ error: q.error });
    try {
      const bills = runAutoCashSale(q.date, q.shift, request.user.sub);
      auditLogsRepo.record({
        user_id: request.user.sub,
        action: "auto_cash_sale",
        entity_type: "bill",
        entity_id: bills.map((b) => b.bill_no).join(","),
        details: { business_date: q.date, shift: q.shift, bills },
      });
      return reply.code(201).send({ bills });
    } catch (err) {
      // Billing's own refusals (a closed stock day, an unknown item) are plain errors.
      if (err instanceof Error && !(err instanceof ReadingError)) return reply.code(400).send({ error: err.message });
      return sendError(reply, err);
    }
  });
}
