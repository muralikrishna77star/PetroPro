import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { PASSWORD_VIEWABLE_ROLES, usersRepo, type Role } from "../repositories/users.js";
import { hashPassword } from "../services/auth.js";
import { passwordProblem, staffPasswordVault } from "../services/passwordVault.js";
import { auditLogsRepo } from "../repositories/auditLogs.js";
import { authSessionsRepo } from "../repositories/authSessions.js";

const ROLES: Role[] = ["super_admin", "owner", "operator", "field_operator"];
const STAFF_PASSWORD_MIN = 6;
const BILLING_ONLY_ROLE_ERROR = "Billing screen only is for cashier (operator) accounts";

/** Ends every login a user has, and records it. */
function revokeSessions(adminId: string, userId: string, reason: string): number {
  const count = authSessionsRepo.revokeAllForUser(userId, reason, Date.now());
  auditLogsRepo.record({
    user_id: adminId,
    action: "sessions_revoked",
    entity_type: "user",
    entity_id: userId,
    details: { reason, count },
  });
  return count;
}

/** Owners run the station and manage its staff, but Super Admin accounts and the Super Admin role
 *  are off limits to them — otherwise an owner could promote themselves to the Technology page. */
const SUPER_ADMIN_ONLY = "Only a Super Admin can manage Super Admin accounts";

function ownerBlocked(actorRole: string, opts: { targetId?: string; role?: Role }): boolean {
  if (actorRole === "super_admin") return false;
  if (opts.role === "super_admin") return true;
  return opts.targetId !== undefined && usersRepo.getById(opts.targetId)?.role === "super_admin";
}

function generateTempPassword(): string {
  return crypto.randomBytes(6).toString("hex");
}

export default async function userRoutes(fastify: FastifyInstance) {
  fastify.get("/users", { preHandler: fastify.requireRole("super_admin", "owner") }, async () => usersRepo.list());

  fastify.post<{ Body: { user_id: string; name: string; role: Role; password?: string; email?: string | null; billing_only?: boolean } }>(
    "/users",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      const { user_id, name, role, password, email, billing_only } = request.body ?? {};
      if (billing_only === true && role !== "operator") return reply.code(400).send({ error: BILLING_ONLY_ROLE_ERROR });
      if (!user_id || !name || !role) {
        return reply.code(400).send({ error: "user_id, name and role are required" });
      }
      if (!ROLES.includes(role)) {
        return reply.code(400).send({ error: `role must be one of: ${ROLES.join(", ")}` });
      }
      if (ownerBlocked(request.user.role, { role })) return reply.code(403).send({ error: SUPER_ADMIN_ONLY });
      if (usersRepo.getById(user_id)) {
        return reply.code(409).send({ error: `User ${user_id} already exists` });
      }
      const normalizedEmail = email ? email.trim().toLowerCase() : null;
      if (normalizedEmail && usersRepo.getByEmail(normalizedEmail)) {
        return reply.code(409).send({ error: `Email ${normalizedEmail} is already in use` });
      }

      const tempPassword = password || generateTempPassword();
      const created = usersRepo.create({
        user_id,
        name,
        password_hash: hashPassword(tempPassword),
        password_enc: staffPasswordVault.encrypt(tempPassword),
        role,
        email: normalizedEmail,
        billing_only: billing_only === true,
      });
      auditLogsRepo.record({
        user_id: request.user.sub,
        action: "create_user",
        entity_type: "user",
        entity_id: user_id,
        details: { role, billing_only: created.billing_only === 1 },
      });
      return reply.code(201).send({ ...created, temporaryPassword: password ? undefined : tempPassword });
    },
  );

  fastify.put<{ Params: { id: string }; Body: { name: string; role: Role; email?: string | null; billing_only?: boolean } }>(
    "/users/:id",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      const { name, role, email, billing_only } = request.body ?? {};
      if (billing_only === true && role !== "operator") return reply.code(400).send({ error: BILLING_ONLY_ROLE_ERROR });
      if (!name || !role) return reply.code(400).send({ error: "name and role are required" });
      if (!ROLES.includes(role)) {
        return reply.code(400).send({ error: `role must be one of: ${ROLES.join(", ")}` });
      }
      if (ownerBlocked(request.user.role, { targetId: request.params.id, role })) {
        return reply.code(403).send({ error: SUPER_ADMIN_ONLY });
      }
      const normalizedEmail = email ? email.trim().toLowerCase() : null;
      if (normalizedEmail) {
        const owner = usersRepo.getByEmail(normalizedEmail);
        if (owner && owner.user_id !== request.params.id) {
          return reply.code(409).send({ error: `Email ${normalizedEmail} is already in use` });
        }
      }
      const wasLinked = Boolean(usersRepo.getById(request.params.id)?.google_sub);
      const updated = usersRepo.update(request.params.id, {
        name,
        role,
        email: normalizedEmail,
        billing_only: typeof billing_only === "boolean" ? billing_only : undefined,
      });
      if (!updated) return reply.code(404).send({ error: "User not found" });
      if (wasLinked && !updated.google_linked) {
        auditLogsRepo.record({
          user_id: request.user.sub,
          action: "unlink_google",
          entity_type: "user",
          entity_id: request.params.id,
          details: { reason: "email_changed" },
        });
      }
      auditLogsRepo.record({
        user_id: request.user.sub,
        action: "update_user",
        entity_type: "user",
        entity_id: request.params.id,
        details: { name, role, billing_only: updated.billing_only === 1 },
      });
      return updated;
    },
  );

  // The authorized recovery route: lets the user link a Google account again (their next Google
  // sign-in asks for their password), e.g. after they replace a lost Google account.
  fastify.delete<{ Params: { id: string } }>(
    "/users/:id/google-link",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      if (ownerBlocked(request.user.role, { targetId: request.params.id })) {
        return reply.code(403).send({ error: SUPER_ADMIN_ONLY });
      }
      if (!usersRepo.getById(request.params.id)) return reply.code(404).send({ error: "User not found" });
      if (!usersRepo.unlinkGoogle(request.params.id)) {
        return reply.code(404).send({ error: "No Google account is linked to this user" });
      }
      auditLogsRepo.record({
        user_id: request.user.sub,
        action: "unlink_google",
        entity_type: "user",
        entity_id: request.params.id,
        details: { reason: "admin" },
      });
      return { ok: true };
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/users/:id/deactivate",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      if (ownerBlocked(request.user.role, { targetId: request.params.id })) {
        return reply.code(403).send({ error: SUPER_ADMIN_ONLY });
      }
      if (request.params.id === request.user.sub) {
        return reply.code(400).send({ error: "You cannot deactivate your own account" });
      }
      const updated = usersRepo.setActive(request.params.id, false);
      if (!updated) return reply.code(404).send({ error: "User not found" });
      auditLogsRepo.record({
        user_id: request.user.sub,
        action: "deactivate_user",
        entity_type: "user",
        entity_id: request.params.id,
      });
      revokeSessions(request.user.sub, request.params.id, "user_deactivated");
      return updated;
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/users/:id/reactivate",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      if (ownerBlocked(request.user.role, { targetId: request.params.id })) {
        return reply.code(403).send({ error: SUPER_ADMIN_ONLY });
      }
      const updated = usersRepo.setActive(request.params.id, true);
      if (!updated) return reply.code(404).send({ error: "User not found" });
      auditLogsRepo.record({
        user_id: request.user.sub,
        action: "reactivate_user",
        entity_type: "user",
        entity_id: request.params.id,
      });
      return updated;
    },
  );

  // The owner and Super Admin can look a cashier's or pump attendant's password up, to remind them.
  // Each look is in the audit log. `password` is null when it was set before passwords were kept:
  // reset or change it to see it.
  fastify.get<{ Params: { id: string } }>(
    "/users/:id/password",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const user = usersRepo.getById(request.params.id);
      if (!user) return reply.code(404).send({ error: "User not found" });
      if (!PASSWORD_VIEWABLE_ROLES.includes(user.role)) {
        return reply.code(403).send({ error: "Only a cashier's or pump attendant's password can be shown" });
      }
      const password = staffPasswordVault.decrypt(user.password_enc);
      if (password !== null) {
        auditLogsRepo.record({
          user_id: request.user.sub,
          action: "view_user_password",
          entity_type: "user",
          entity_id: user.user_id,
        });
      }
      return { user_id: user.user_id, password };
    },
  );

  // Sets the password typed on the Users page, or makes one up when none is given, and ends every
  // login the user has.
  fastify.post<{ Params: { id: string }; Body: { password?: string } | null }>(
    "/users/:id/reset-password",
    { preHandler: fastify.requireRole("super_admin", "owner") },
    async (request, reply) => {
      if (ownerBlocked(request.user.role, { targetId: request.params.id })) {
        return reply.code(403).send({ error: SUPER_ADMIN_ONLY });
      }
      if (!usersRepo.getById(request.params.id)) {
        return reply.code(404).send({ error: "User not found" });
      }
      const typed = request.body?.password;
      if (typed !== undefined) {
        const problem = typeof typed === "string" ? passwordProblem(typed, STAFF_PASSWORD_MIN) : "The password must be text";
        if (problem) return reply.code(400).send({ error: problem });
      }
      const tempPassword = typed ?? generateTempPassword();
      usersRepo.setPasswordHash(request.params.id, hashPassword(tempPassword), staffPasswordVault.encrypt(tempPassword));
      auditLogsRepo.record({
        user_id: request.user.sub,
        action: "reset_password",
        entity_type: "user",
        entity_id: request.params.id,
        details: { chosen_by_staff: typed !== undefined },
      });
      const signedOut = revokeSessions(request.user.sub, request.params.id, "password_reset");
      return { user_id: request.params.id, temporaryPassword: tempPassword, signedOut };
    },
  );
}
