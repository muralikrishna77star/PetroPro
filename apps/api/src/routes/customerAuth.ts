import type { FastifyInstance } from "fastify";
import { customersRepo } from "../repositories/customers.js";
import { verifyPassword } from "../services/auth.js";
import {
  clearCustomerLoginFailures,
  customerLoginLocked,
  recordCustomerLoginFailure,
} from "../services/customerPasswords.js";

/** A customer's own login, separate from staff auth (see plugins/auth.ts's `authenticateCustomer`
 *  and `CustomerTokenPayload`). The customer signs in with their customer code or their email, and
 *  the password the station set via POST /customers/:code/set-password (routes/customers.ts); there
 *  is no self-signup. `email` is still accepted as the field name for older pages. */
export default async function customerAuthRoutes(fastify: FastifyInstance) {
  fastify.post<{ Body: { login?: string; email?: string; password?: string } }>("/customer/auth/login", async (request, reply) => {
    const { login, email, password } = request.body ?? {};
    const identifier = (login ?? email ?? "").trim();
    if (!identifier || !password) {
      return reply.code(400).send({ error: "Enter your customer code (or email) and password" });
    }

    const customer = customersRepo.getByLogin(identifier);
    const lockKey = customer?.code ?? identifier.toUpperCase();
    if (customerLoginLocked(lockKey)) {
      return reply.code(429).send({ error: "Too many incorrect passwords. Wait 15 minutes or contact the station." });
    }
    if (!customer || !customer.password_hash || !verifyPassword(password, customer.password_hash)) {
      recordCustomerLoginFailure(lockKey);
      return reply.code(401).send({ error: "Invalid credentials" });
    }
    clearCustomerLoginFailures(lockKey);

    const token = fastify.jwt.sign({ sub: customer.code, role: "customer", name: customer.name });
    return { token, customer: { code: customer.code, name: customer.name } };
  });

  fastify.get(
    "/customer/me",
    { preHandler: fastify.authenticateCustomer },
    async (request, reply) => {
      const customer = customersRepo.get(request.user.sub);
      if (!customer) return reply.code(404).send({ error: "Customer not found" });
      return customer;
    },
  );
}
