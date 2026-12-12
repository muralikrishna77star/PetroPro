import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// resetTransactionalData() calls createBackup(), which needs a real file (VACUUM INTO) rather
// than ":memory:" — see backup.test.ts for why.
const testDbPath = path.join(os.tmpdir(), `petropro-datareset-test-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = testDbPath;

const dbClient = await import("../db/client.js");
const { itemsRepo } = await import("../repositories/items.js");
const { usersRepo } = await import("../repositories/users.js");
const { customersRepo } = await import("../repositories/customers.js");
const { createWalkInBill } = await import("./billing.js");
const { pendingTransactionsRepo } = await import("../repositories/pendingTransactions.js");
const { ordersRepo } = await import("../repositories/orders.js");
const { recordReceipt } = await import("./customerAccounts.js");
const { communicationLogRepo } = await import("../repositories/communicationLog.js");
const { TRANSACTIONAL_TABLES, resetTransactionalData } = await import("./dataReset.js");

test.after(() => {
  try {
    fs.rmSync(testDbPath, { force: true });
  } catch {
    // best-effort cleanup
  }
  try {
    fs.rmSync(path.join(path.dirname(testDbPath), "backups"), { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
});

itemsRepo.create({
  code: "OIL",
  name: "Engine Oil",
  price_wholesale: 350,
  price_retail: 399,
  purchase_value: 280,
  tax_percent: 18,
  track_mileage: true,
});
usersRepo.create({ user_id: "cashier1", name: "Cashier", password_hash: "x", role: "operator" });
usersRepo.create({ user_id: "attendant1", name: "Attendant", password_hash: "x", role: "field_operator" });
customersRepo.create({ code: "CUST1", name: "Test Customer" } as never);
customersRepo.create({ code: "DAILY1", name: "Daily Creditor", customer_category: "daily" } as never);

const cashBill = () =>
  createWalkInBill({ cashierId: "cashier1", paymentType: "cash", lines: [{ item_code: "OIL", qty: 1 }] }).bill;

test("resetTransactionalData clears every transactional table without tripping a foreign key", () => {
  // Seed a row in every table that references bills/orders — a wrong delete order (bills before
  // its dependents) trips a FOREIGN KEY constraint, which is the exact bug this test guards.
  createWalkInBill({
    cashierId: "cashier1",
    paymentType: "cash",
    vehicleNo: "KA01AB1234",
    lines: [{ item_code: "OIL", qty: 1, odometer: 1000 }],
  });
  pendingTransactionsRepo.create({ vehicle_no: "KA02CD5678", item_code: "OIL", qty: 1, attendant_id: "attendant1" });
  const order = ordersRepo.create({
    customerCode: "CUST1",
    lines: [{ item_code: "OIL", qty_ordered: 5, rate_at_order: 399 }],
  });
  ordersRepo.applyFulfillment(order.lines[0].id, 1);
  // A Daily Credit bill part-paid by a receipt, and a bill sent to its customer.
  const daily = createWalkInBill({
    cashierId: "cashier1",
    paymentType: "daily_credit",
    customerCode: "DAILY1",
    lines: [{ item_code: "OIL", qty: 1 }],
  }).bill;
  recordReceipt({ customer_code: "DAILY1", amount: 100, mode: "cash", cashier_id: "cashier1" });
  communicationLogRepo.record({ bill_no: daily.bill_no, customer_code: "DAILY1", channel: "whatsapp", status: "sent" });

  assert.doesNotThrow(() => resetTransactionalData());

  const count = (table: string) =>
    (dbClient.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  for (const table of TRANSACTIONAL_TABLES) {
    assert.equal(count(table), 0, `${table} should be empty after reset`);
  }
  assert.equal(customersRepo.get("CUST1")?.due_amount, 0);
  assert.equal(customersRepo.get("DAILY1")?.due_amount, 0);
  // What the owner set up stays.
  assert.equal(count("items"), 1);
  assert.equal(count("customers"), 2);
  assert.equal(count("users"), 2);
});

test("printed bill numbers start again at 1 after a reset", () => {
  cashBill();
  assert.ok((cashBill().bill_number ?? 0) > 1);
  resetTransactionalData();
  const first = cashBill();
  assert.equal(first.bill_no, 1);
  assert.equal(first.bill_number, 1);
});

test("every table pointing at a cleared table is cleared too, and before it", () => {
  // So a table added later can't quietly break the reset: it only fails once that table has rows,
  // which is when the station is already using it.
  const tables = (
    dbClient.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as {
      name: string;
    }[]
  ).map((t) => t.name);
  for (const table of tables) {
    const parents = dbClient.db.prepare(`PRAGMA foreign_key_list(${table})`).all() as { table: string }[];
    for (const { table: parent } of parents) {
      const parentAt = TRANSACTIONAL_TABLES.indexOf(parent);
      if (parentAt === -1 || parent === table) continue;
      const at = TRANSACTIONAL_TABLES.indexOf(table);
      assert.ok(at !== -1, `${table} points at ${parent}, which the reset clears: clear ${table} too`);
      assert.ok(at < parentAt, `${table} must be cleared before ${parent}`);
    }
  }
});
