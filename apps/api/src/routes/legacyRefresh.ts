import type { FastifyInstance } from "fastify";
import {
  LegacyRefreshError,
  discardStaged,
  runLegacyRefresh,
  stageFile,
  type RefreshReport,
} from "../services/legacyRefresh.js";

// Generous for one Petbill table, and small enough for the API's machine.
const MAX_FILE_BYTES = 32 * 1024 * 1024;

interface Job {
  userId: string;
  kind: "preview" | "commit";
  state: "running" | "done" | "failed";
  report?: RefreshReport;
  error?: string;
}

/** One job per upload session. A refresh runs for a while on the API's small machine, so it starts
 *  in the background and the page checks back, rather than holding one long request open. */
const jobs = new Map<string, Job>();

export default async function legacyRefreshRoutes(fastify: FastifyInstance) {
  // Scoped to this plugin: a file's raw bytes are the request body, its name is in the URL.
  fastify.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
  const allowed = { preHandler: fastify.requireRole("super_admin", "owner") };

  fastify.post<{ Params: { session: string }; Querystring: { filename?: string }; Body: Buffer }>(
    "/legacy-refresh/:session/files",
    { ...allowed, bodyLimit: MAX_FILE_BYTES },
    async (request, reply) => {
      const { filename } = request.query;
      if (!filename || !Buffer.isBuffer(request.body)) return reply.code(400).send({ error: "A file and its name are required" });
      if (jobs.get(request.params.session)?.state === "running") {
        return reply.code(409).send({ error: "A refresh is running for these files" });
      }
      try {
        stageFile(request.params.session, filename, request.body);
        jobs.delete(request.params.session);
        return { ok: true };
      } catch (err) {
        if (err instanceof LegacyRefreshError) return reply.code(400).send({ error: err.message });
        throw err;
      }
    },
  );

  for (const kind of ["preview", "commit"] as const) {
    fastify.post<{ Params: { session: string }; Body: { from?: string } }>(
      `/legacy-refresh/:session/${kind}`,
      allowed,
      async (request, reply) => {
        const { session } = request.params;
        if (jobs.get(session)?.state === "running") return reply.code(409).send({ error: "A refresh is already running" });
        if (kind === "commit" && jobs.get(session)?.kind !== "preview") {
          return reply.code(400).send({ error: "Preview the refresh first" });
        }
        const job: Job = { userId: request.user.sub, kind, state: "running" };
        jobs.set(session, job);
        const from = request.body?.from ?? "";
        // Starts once this reply is on its way. The run itself is synchronous (one transaction on
        // the shared connection), so nothing else can interleave writes into it.
        setTimeout(() => {
          try {
            job.report = runLegacyRefresh({ session, from, userId: job.userId, commit: kind === "commit" });
            job.state = "done";
            if (kind === "commit") discardStaged(session);
          } catch (err) {
            job.state = "failed";
            job.error = (err as Error).message;
            if (!(err instanceof LegacyRefreshError)) fastify.log.error({ err }, "legacy refresh failed");
          }
        }, 100);
        return reply.code(202).send({ state: "running" });
      },
    );
  }

  fastify.get<{ Params: { session: string } }>("/legacy-refresh/:session", allowed, async (request, reply) => {
    const job = jobs.get(request.params.session);
    if (!job || job.userId !== request.user.sub) return reply.code(404).send({ error: "No refresh found" });
    return { kind: job.kind, state: job.state, report: job.report ?? null, error: job.error ?? null };
  });

  fastify.delete<{ Params: { session: string } }>("/legacy-refresh/:session", allowed, async (request) => {
    if (jobs.get(request.params.session)?.state !== "running") {
      jobs.delete(request.params.session);
      discardStaged(request.params.session);
    }
    return { ok: true };
  });
}
