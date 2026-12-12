import type { DatabaseSync } from "node:sqlite";

interface ColumnInfo {
  name: string;
}

/** SQLite has no `ADD COLUMN IF NOT EXISTS`; used to evolve tables created by earlier phases. */
function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as ColumnInfo[];
  if (!columns.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/**
 * See docs/DATA_DICTIONARY.md for full legacy field mapping. Customer ledger is computed on
 * the fly from opening_balances + bills + receipts (services/ledger.ts) rather than stored as
 * its own table, to avoid keeping a second copy of the same facts in sync.
 */
export function applySchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS groups (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL
    );

    -- Pump count/naming is configured by admin/owner (Settings) — no legacy analog, this is a
    -- PWA-only addition. Optional on both pending_transactions and bills (see ensureColumn below).
    CREATE TABLE IF NOT EXISTS pumps (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS items (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      group_code TEXT REFERENCES groups(code),
      price_wholesale REAL NOT NULL DEFAULT 0,
      price_retail REAL NOT NULL DEFAULT 0,
      purchase_value REAL NOT NULL DEFAULT 0,
      track_mileage INTEGER NOT NULL DEFAULT 0,
      tax_percent REAL NOT NULL DEFAULT 0,
      price_wholesale_pretax REAL NOT NULL DEFAULT 0,
      price_wholesale_tax REAL NOT NULL DEFAULT 0,
      price_retail_pretax REAL NOT NULL DEFAULT 0,
      price_retail_tax REAL NOT NULL DEFAULT 0,
      purchase_value_pretax REAL NOT NULL DEFAULT 0,
      purchase_value_tax REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS customers (
      code TEXT PRIMARY KEY,
      joined_on TEXT,
      name TEXT NOT NULL,
      address TEXT,
      print_name TEXT,
      phone TEXT,
      due_amount REAL NOT NULL DEFAULT 0,
      credit_limit REAL NOT NULL DEFAULT 0,
      service_charge REAL NOT NULL DEFAULT 0,
      tin_no TEXT,
      gst_no TEXT
    );

    -- Databases made before the fleet card facility was removed (2026-12-11) still have a
    -- fleet_cards table and a vehicles.fleet_card column, holding Petbill's card numbers. Nothing
    -- reads or writes them any more.
    CREATE TABLE IF NOT EXISTS vehicles (
      vehicle_no TEXT PRIMARY KEY,
      customer_code TEXT REFERENCES customers(code)
    );

    CREATE TABLE IF NOT EXISTS users (
      user_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('super_admin', 'owner', 'operator', 'field_operator')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS bills (
      bill_no INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_date TEXT NOT NULL DEFAULT (datetime('now')),
      vehicle_no TEXT REFERENCES vehicles(vehicle_no),
      customer_code TEXT REFERENCES customers(code),
      user_id TEXT REFERENCES users(user_id),
      sub_total REAL NOT NULL DEFAULT 0,
      tax_total REAL NOT NULL DEFAULT 0,
      grand_total REAL NOT NULL DEFAULT 0,
      payment_type TEXT NOT NULL DEFAULT 'cash',
      status TEXT NOT NULL DEFAULT 'active',
      order_no TEXT
    );

    CREATE TABLE IF NOT EXISTS bill_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_no INTEGER NOT NULL REFERENCES bills(bill_no),
      item_code TEXT NOT NULL REFERENCES items(code),
      qty REAL NOT NULL,
      rate REAL NOT NULL,
      rate_pretax REAL NOT NULL,
      amount REAL NOT NULL,
      tax_percent REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      is_retail INTEGER NOT NULL DEFAULT 1,
      service_charge REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS pending_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_no TEXT NOT NULL,
      item_code TEXT NOT NULL REFERENCES items(code),
      qty REAL,
      amount REAL,
      odometer REAL,
      attendant_id TEXT NOT NULL REFERENCES users(user_id),
      status TEXT NOT NULL DEFAULT 'pending',
      bill_no INTEGER REFERENCES bills(bill_no),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Phase 2: stock day-book, purchases, scheduled rate changes, customer receipts/opening balances.

    CREATE TABLE IF NOT EXISTS stock_daybook (
      item_code TEXT NOT NULL REFERENCES items(code),
      sdate TEXT NOT NULL,
      opening REAL NOT NULL DEFAULT 0,
      receipts REAL NOT NULL DEFAULT 0,
      damaged REAL NOT NULL DEFAULT 0,
      sales REAL NOT NULL DEFAULT 0,
      closing REAL NOT NULL DEFAULT 0,
      balance REAL NOT NULL DEFAULT 0,
      closed INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (item_code, sdate)
    );

    CREATE TABLE IF NOT EXISTS purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_code TEXT NOT NULL REFERENCES items(code),
      qty REAL NOT NULL,
      value REAL NOT NULL,
      pur_date TEXT NOT NULL DEFAULT (datetime('now')),
      invoice_no TEXT,
      vat_amount REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS rate_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_code TEXT NOT NULL REFERENCES items(code),
      rate REAL NOT NULL,
      scheduled_on TEXT NOT NULL,
      applied INTEGER NOT NULL DEFAULT 0,
      applied_at TEXT
    );

    CREATE TABLE IF NOT EXISTS opening_balances (
      customer_code TEXT NOT NULL REFERENCES customers(code),
      op_date TEXT NOT NULL,
      op_balance REAL NOT NULL,
      PRIMARY KEY (customer_code, op_date)
    );

    CREATE TABLE IF NOT EXISTS receipts (
      rec_no INTEGER PRIMARY KEY AUTOINCREMENT,
      rec_date TEXT NOT NULL DEFAULT (datetime('now')),
      customer_code TEXT NOT NULL REFERENCES customers(code),
      amount REAL NOT NULL,
      mode TEXT NOT NULL DEFAULT 'cash',
      cheque_no TEXT,
      bank_name TEXT,
      service_charge REAL NOT NULL DEFAULT 0,
      cashier_id TEXT REFERENCES users(user_id)
    );

    -- Thermal receipts. A print job is about paper only: a bill is final before one exists, and
    -- nothing here touches sales, stock or dues. One original per bill, enforced below.
    CREATE TABLE IF NOT EXISTS print_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      settings TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS print_terminals (
      terminal_id TEXT PRIMARY KEY,
      settings TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS print_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_no INTEGER NOT NULL REFERENCES bills(bill_no),
      kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      terminal_id TEXT,
      connection TEXT NOT NULL,
      copies INTEGER NOT NULL DEFAULT 1,
      attempts INTEGER NOT NULL DEFAULT 1,
      error TEXT,
      request_key TEXT NOT NULL UNIQUE,
      created_by TEXT NOT NULL REFERENCES users(user_id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Phase 3: mileage tracking + printed-invoice letterhead.

    CREATE TABLE IF NOT EXISTS mileage_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_no INTEGER NOT NULL REFERENCES bills(bill_no),
      vehicle_no TEXT NOT NULL,
      item_code TEXT NOT NULL REFERENCES items(code),
      odometer_prev REAL,
      odometer_curr REAL NOT NULL,
      qty REAL NOT NULL,
      mileage REAL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- One row per deployment (each customer gets their own database/instance, not a shared
    -- multi-tenant schema) — see Project_Status.md for why. Seeded generically here; real
    -- per-customer identity comes from dbf/import.ts's importTenant() or the Settings screen.
    DROP TABLE IF EXISTS company_profile;
    CREATE TABLE IF NOT EXISTS tenants (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      name TEXT NOT NULL DEFAULT 'PetroPro',
      address_line1 TEXT,
      address_line2 TEXT,
      tagline TEXT,
      gst_no TEXT,
      payment_qr_code TEXT
    );
    INSERT OR IGNORE INTO tenants (id, name) VALUES (1, 'PetroPro');

    -- Legacy SETTINGS.DBF-style operational flags (key/value, same shape as the original).
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    INSERT OR IGNORE INTO settings (key, value) VALUES
      ('KEROSENE', 'NO'),
      ('PRINTTESTMODE', 'YES'),
      ('PRINTSPECIALCHARACTERS', 'NO'),
      ('BILLENTRY', 'NO'),
      ('GSTNAMEADD', 'NO'),
      ('AUTOBACKUP', 'YES'),
      ('OFFLINEMODE', 'NO');

    -- Phase 4: shifts, audit trail, financial year, offline-entry dedup.

    CREATE TABLE IF NOT EXISTS shifts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(user_id),
      opened_at TEXT NOT NULL DEFAULT (datetime('now')),
      closed_at TEXT,
      opening_cash REAL NOT NULL DEFAULT 0,
      closing_cash REAL,
      expected_cash REAL,
      variance REAL,
      status TEXT NOT NULL DEFAULT 'open',
      notes TEXT
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT REFERENCES users(user_id),
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS fin_years (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      fin_year_start TEXT NOT NULL
    );
    INSERT OR IGNORE INTO fin_years (id, fin_year_start) VALUES (1, date('now', 'start of year'));

    -- The "running" business date bills/stock postings use, distinct from the wall-clock date:
    -- it only moves forward when a cashier closes the day (repositories/businessDate.ts), so it
    -- can lag behind the real calendar date but never run ahead of it.
    -- Column deliberately NOT named current_date/current_time/current_timestamp — those are
    -- SQLite pseudo-column keywords, and a bare (unqualified/unquoted) SELECT of a column with
    -- one of those names silently returns the built-in value instead of what's actually stored.
    CREATE TABLE IF NOT EXISTS business_date (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      running_date TEXT NOT NULL
    );
    INSERT OR IGNORE INTO business_date (id, running_date) VALUES (1, date('now'));

    -- Phase 6: customer-placed orders, served incrementally across one or more bills until
    -- every line's qty_served reaches qty_ordered (see services/orderFulfillment hookup in
    -- services/billing.ts). No legacy analog — the FoxPro system's "order_no" (see bills.order_no
    -- above) was always just a free-text credit-sale reference, never a real order entity.
    CREATE TABLE IF NOT EXISTS orders (
      order_no INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_code TEXT NOT NULL REFERENCES customers(code),
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      cancelled_at TEXT,
      cancelled_by TEXT
    );

    CREATE TABLE IF NOT EXISTS order_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_no INTEGER NOT NULL REFERENCES orders(order_no),
      item_code TEXT NOT NULL REFERENCES items(code),
      qty_ordered REAL NOT NULL,
      qty_served REAL NOT NULL DEFAULT 0,
      rate_at_order REAL NOT NULL
    );

    -- WhatsApp Invoice Module (Community edition) — see
    -- PetroPro_WhatsApp_Invoice_Module_Claude_Prompt.pdf. One row per deployment, same
    -- singleton pattern as tenants/fin_years. business_api_enabled is stored for forward
    -- compatibility with the Professional-edition architecture the brief asks for, but nothing
    -- reads it yet — WhatsAppBusinessProvider on the frontend is a "coming soon" stub regardless.
    CREATE TABLE IF NOT EXISTS communication_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      whatsapp_enabled INTEGER NOT NULL DEFAULT 1,
      default_country_code TEXT NOT NULL DEFAULT '91',
      message_template TEXT NOT NULL DEFAULT 'Hello {customerName}, thank you for your purchase at {tenantName}. Your invoice #{billNo} for Rs.{amount} is ready. We will share the PDF separately.',
      auto_open_whatsapp INTEGER NOT NULL DEFAULT 1,
      business_api_enabled INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO communication_settings (id) VALUES (1);

    -- One row per send attempt, any channel. Community edition only ever writes 'whatsapp' and
    -- 'share_pdf' rows — sending happens client-side (wa.me / Web Share API), so status reflects
    -- what the browser could observe (opened/shared/failed), not a WhatsApp delivery receipt.
    CREATE TABLE IF NOT EXISTS communication_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_no INTEGER NOT NULL REFERENCES bills(bill_no),
      customer_code TEXT REFERENCES customers(code),
      mobile_number TEXT,
      channel TEXT NOT NULL,
      status TEXT NOT NULL,
      remarks TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Staff login sessions (services/sessions.ts). Holds only hashes of refresh tokens; times are
    -- epoch milliseconds.
    CREATE TABLE IF NOT EXISTS auth_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(user_id),
      refresh_hash TEXT NOT NULL,
      previous_hash TEXT,
      rotated_at INTEGER NOT NULL,
      login_method TEXT NOT NULL,
      user_agent TEXT,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER,
      revoke_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);

    -- Single-use hand-over from the Google callback to the web app (repositories/googleTickets.ts).
    CREATE TABLE IF NOT EXISTS google_tickets (
      hash TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('login', 'link')),
      user_id TEXT NOT NULL REFERENCES users(user_id),
      google_sub TEXT NOT NULL,
      email TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      consumed_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_google_tickets_user ON google_tickets(user_id);
    CREATE TABLE IF NOT EXISTS customer_google_tickets (
      hash TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('login', 'link')),
      customer_code TEXT NOT NULL REFERENCES customers(code),
      google_sub TEXT NOT NULL,
      email TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      consumed_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_customer_google_tickets_customer ON customer_google_tickets(customer_code);

    -- Technology & Subscription Dashboard (routes/techDashboard.ts, super_admin only). The
    -- service list itself is code (services/techCatalog.ts); these hold only what a super admin
    -- typed in, and what a provider API last said. Kept apart so "verified" never gets mixed up
    -- with "manually recorded". No credentials or card details are ever stored here.
    CREATE TABLE IF NOT EXISTS tech_subscriptions (
      service_id TEXT PRIMARY KEY,
      plan TEXT,
      account_owner TEXT,
      subscription_status TEXT NOT NULL DEFAULT 'unknown',
      billing_status TEXT NOT NULL DEFAULT 'unknown',
      billing_frequency TEXT NOT NULL DEFAULT 'unknown',
      amount REAL,
      currency TEXT,
      next_payment_date TEXT,
      renewal_date TEXT,
      auto_renew TEXT NOT NULL DEFAULT 'unknown',
      notes TEXT,
      updated_by TEXT REFERENCES users(user_id),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tech_provider_checks (
      service_id TEXT PRIMARY KEY,
      integration TEXT NOT NULL,
      checked_at TEXT NOT NULL DEFAULT (datetime('now')),
      ok INTEGER NOT NULL,
      plan TEXT,
      account TEXT,
      error TEXT
    );
  `);

  ensureColumn(db, "bills", "cancelled_by", "TEXT REFERENCES users(user_id)");
  ensureColumn(db, "bills", "cancelled_at", "TEXT");
  ensureColumn(db, "bills", "order_no", "TEXT");
  ensureColumn(db, "bills", "pump_code", "TEXT REFERENCES pumps(code)");
  ensureColumn(db, "pending_transactions", "client_ref", "TEXT");
  ensureColumn(db, "pending_transactions", "pump_code", "TEXT REFERENCES pumps(code)");
  ensureColumn(db, "tenants", "payment_qr_code", "TEXT");
  // The UPI ID payment QR codes are generated for, with each sale's amount in them.
  ensureColumn(db, "tenants", "upi_id", "TEXT");
  // 'upi' when the attendant showed the customer a UPI QR code for `amount` at the pump.
  ensureColumn(db, "pending_transactions", "payment_type", "TEXT");
  ensureColumn(db, "users", "active", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(db, "customers", "email", "TEXT");
  ensureColumn(db, "customers", "password_hash", "TEXT");
  // The station-set portal password, encrypted, so the owner can look it up (services/customerPasswords.ts).
  ensureColumn(db, "customers", "password_enc", "TEXT");
  ensureColumn(db, "customers", "google_sub", "TEXT");
  // Existing imported accounts keep legacy statements; new accounts opt into modern by default.
  ensureColumn(db, "customers", "report_style", "TEXT NOT NULL DEFAULT 'legacy' CHECK (report_style IN ('legacy', 'modern'))");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_google_sub ON customers(google_sub) WHERE google_sub IS NOT NULL");
  ensureColumn(db, "bill_lines", "order_line_id", "INTEGER REFERENCES order_lines(id)");
  // Customer purchase orders: whether the station may bill other items alongside the order's own
  // lines (the customer ticks this when placing it), and the vehicle the order is for, which
  // Billing pre-fills. Existing orders stay strict (0).
  ensureColumn(db, "orders", "allow_extra_items", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "orders", "vehicle_no", "TEXT");
  // When a bill was really keyed in (UTC). bill_date carries the business date, which can lag
  // behind or (with Close Day's "tomorrow straight away") run a day ahead of the clock, so shift
  // cash totals go by this instead. Null on imported/older bills, which fall back to bill_date.
  ensureColumn(db, "bills", "entered_at", "TEXT");
  // Vehicle master: vehicle_key is the number reduced to capitals and digits (repositories/
  // vehicles.ts vehicleKey), so "TN 01 AB 1234" finds the TN01AB1234 already on file instead of
  // creating a second vehicle. Not unique: legacy data has such duplicates until they're merged.
  ensureColumn(db, "vehicles", "vehicle_key", "TEXT");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_vehicles_key ON vehicles(vehicle_key);
    CREATE INDEX IF NOT EXISTS idx_vehicles_customer ON vehicles(customer_code);
    -- Lookups by vehicle (merging, near matches, mileage) and by bill (lines, mileage, clearing a
    -- period on refresh). The legacy data has 100,000+ vehicles and tens of thousands of bills.
    CREATE INDEX IF NOT EXISTS idx_bills_vehicle ON bills(vehicle_no);
    CREATE INDEX IF NOT EXISTS idx_bill_lines_bill ON bill_lines(bill_no);
    CREATE INDEX IF NOT EXISTS idx_mileage_log_bill ON mileage_log(bill_no);
    CREATE INDEX IF NOT EXISTS idx_mileage_log_vehicle ON mileage_log(vehicle_no);
    CREATE INDEX IF NOT EXISTS idx_pending_transactions_vehicle ON pending_transactions(vehicle_no);
    -- Near-matching numbers someone confirmed are different vehicles (Vehicles screen), so the
    -- merge tool stops suggesting them. Keys as in vehicles.vehicle_key, key_a < key_b.
    -- Numbers folded into another vehicle by a merge (keyed like vehicles.vehicle_key), so later
    -- bills or legacy imports keyed with the old number land on the corrected vehicle.
    CREATE TABLE IF NOT EXISTS vehicle_aliases (
      alias_key TEXT PRIMARY KEY,
      vehicle_no TEXT NOT NULL REFERENCES vehicles(vehicle_no)
    );
    CREATE TABLE IF NOT EXISTS vehicle_distinct_pairs (
      key_a TEXT NOT NULL,
      key_b TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (key_a, key_b)
    );
  `);
  ensureColumn(db, "items", "hsn_code", "TEXT");
  // Optional Google SSO identity for a staff user — see routes/googleAuth.ts. Nullable so
  // user-id/password login keeps working for anyone with no email on file.
  ensureColumn(db, "users", "email", "TEXT");
  // The Google account linked to this user: Google's stable `sub`, which unlike an email can't
  // pass to someone else. Set once the user confirms their password, see routes/googleAuth.ts.
  ensureColumn(db, "users", "google_sub", "TEXT");
  // Idempotency key for offline-queued bill submissions (see lib/offlineQueue.ts on the web
  // side) — the same "retry-safe because the client_ref already exists" pattern
  // pending_transactions.client_ref already uses.
  ensureColumn(db, "bills", "client_ref", "TEXT");
  ensureColumn(db, "bills", "local_time", "TEXT");
  ensureColumn(db, "bills", "legacy_bill_no", "INTEGER");
  ensureColumn(db, "bills", "legacy_status", "TEXT");
  // Printed bill numbers (repositories/billNumbers.ts): bill_no stays the internal id; bill_number
  // is the per-financial-year, per-series number people see, as Petbill numbered its bills.
  ensureColumn(db, "bills", "bill_number", "INTEGER");
  ensureColumn(db, "bills", "bill_series", "TEXT");
  ensureColumn(db, "bills", "fin_year", "TEXT");
  db.exec(`
    CREATE TABLE IF NOT EXISTS bill_number_counters (
      fin_year TEXT NOT NULL,
      series TEXT NOT NULL,
      last_no INTEGER NOT NULL,
      PRIMARY KEY (fin_year, series)
    );
    CREATE INDEX IF NOT EXISTS idx_bills_number ON bills(fin_year, bill_series, bill_number);
    CREATE INDEX IF NOT EXISTS idx_bills_bill_number ON bills(bill_number);
  `);
  // Bills from before printed numbers existed: an imported Petbill bill takes Petbill's number and
  // type; one PetroPro made keeps the number it was printed with (its bill_no), in series P.
  db.exec(`
    UPDATE bills SET
      bill_number = COALESCE(legacy_bill_no, bill_no),
      bill_series = CASE WHEN legacy_bill_no IS NOT NULL THEN COALESCE(NULLIF(TRIM(legacy_status), ''), 'C') ELSE 'P' END,
      fin_year = printf('%d-%02d',
        CAST(substr(bill_date, 1, 4) AS INTEGER) - (CAST(substr(bill_date, 6, 2) AS INTEGER) < 4),
        (CAST(substr(bill_date, 1, 4) AS INTEGER) - (CAST(substr(bill_date, 6, 2) AS INTEGER) < 4) + 1) % 100)
    WHERE bill_number IS NULL
  `);
  // QR-scanned invoice page's optional "send to my WhatsApp" (routes/publicInvoice.ts). Off by
  // default: it hands out a bill link that lives for days rather than the QR's 30 minutes.
  ensureColumn(db, "communication_settings", "qr_whatsapp_enabled", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "communication_settings", "qr_whatsapp_link_days", "INTEGER NOT NULL DEFAULT 7");
  // Print stations: a tablet's bill can print on the counter computer's printer. station_id is
  // the terminal that should print a queued job; last_seen is when a station last asked for work,
  // so a tablet can tell the counter isn't listening.
  ensureColumn(db, "print_jobs", "station_id", "TEXT");
  // A cashier account limited to the Billing screen, for tablets and phones. Enforced per request
  // in plugins/auth.ts, so turning it on takes effect at once.
  ensureColumn(db, "users", "billing_only", "INTEGER NOT NULL DEFAULT 0");
  // A cashier's or pump attendant's password, encrypted, so the owner can look it up
  // (services/passwordVault.ts). Always null for other roles: repositories/users.ts sees to it.
  ensureColumn(db, "users", "password_enc", "TEXT");
  ensureColumn(db, "print_terminals", "last_seen", "TEXT");
  db.exec(`
    CREATE TABLE IF NOT EXISTS print_station_tests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      station_id TEXT NOT NULL,
      requested_by TEXT NOT NULL REFERENCES users(user_id),
      status TEXT NOT NULL DEFAULT 'queued',
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_print_jobs_station_queue ON print_jobs(station_id, status);
  `);

  // Pump meter readings with a photo (repositories/pumpReadings.ts). No legacy analog: Petbill
  // never read the pump totalisers. A nozzle is one meter on a pump and dispenses one fuel item;
  // opening_meter is what its meter showed when it was set up, the opening of its first reading.
  // After that, each reading opens at the previous live reading's closing (a chain per nozzle).
  ensureColumn(db, "pumps", "active", "INTEGER NOT NULL DEFAULT 1");
  db.exec(`
    CREATE TABLE IF NOT EXISTS pump_nozzles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pump_code TEXT NOT NULL REFERENCES pumps(code),
      nozzle_no TEXT NOT NULL,
      item_code TEXT NOT NULL REFERENCES items(code),
      opening_meter REAL NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (pump_code, nozzle_no)
    );

    -- The station's shift names for readings (Settings), in the order they run in a day.
    -- A station shift, not the per-person cash shift in the shifts table.
    CREATE TABLE IF NOT EXISTS reading_shifts (
      name TEXT PRIMARY KEY,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    -- item_code, rate and amount are copied at entry, so a later price change or nozzle
    -- re-assignment never rewrites a reading already taken. Litres = closing - opening - testing
    -- (fuel drawn for a pump test goes back to the tank, so it isn't a sale). The photo is a file
    -- beside the database (services/pumpPhotos.ts), not a blob in it, so backups stay small.
    -- A wrong reading is voided, never edited, and only the latest on its nozzle can be.
    CREATE TABLE IF NOT EXISTS pump_readings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nozzle_id INTEGER NOT NULL REFERENCES pump_nozzles(id),
      pump_code TEXT NOT NULL REFERENCES pumps(code),
      item_code TEXT NOT NULL REFERENCES items(code),
      business_date TEXT NOT NULL,
      shift TEXT NOT NULL,
      opening_reading REAL NOT NULL,
      closing_reading REAL NOT NULL,
      testing_litres REAL NOT NULL DEFAULT 0,
      litres REAL NOT NULL,
      rate REAL NOT NULL,
      amount REAL NOT NULL,
      photo_file TEXT NOT NULL,
      photo_bytes INTEGER NOT NULL,
      notes TEXT,
      cash_shift_id INTEGER REFERENCES shifts(id),
      entered_by TEXT NOT NULL REFERENCES users(user_id),
      entered_at TEXT NOT NULL DEFAULT (datetime('now')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void')),
      voided_by TEXT REFERENCES users(user_id),
      voided_at TEXT,
      void_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_pump_readings_date ON pump_readings(business_date);
    CREATE INDEX IF NOT EXISTS idx_pump_readings_nozzle ON pump_readings(nozzle_id, id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pump_readings_one_per_shift
      ON pump_readings(nozzle_id, business_date, shift) WHERE status = 'active';
  `);
  if ((db.prepare("SELECT COUNT(*) AS n FROM reading_shifts").get() as { n: number }).n === 0) {
    db.exec("INSERT INTO reading_shifts (name, sort_order) VALUES ('Shift 1', 1), ('Shift 2', 2), ('Shift 3', 3)");
  }

  // Daily MIS (services/dailyMis.ts). A reading shift's start time ('HH:MM', station time) lets
  // bills be split by shift: a shift runs from its start until the next shift starts, wrapping
  // past midnight. Without times on every shift, bills are compared for the whole day only.
  ensureColumn(db, "reading_shifts", "start_time", "TEXT");
  // Set only on bills made by Auto Cash Sale, which belong to the shift they were made for
  // whatever the clock said when they were made. Other bills fall in a shift by their time.
  ensureColumn(db, "bills", "reading_shift", "TEXT");
  db.exec(`
    -- Underground tanks, each holding one fuel (no legacy analog). A dip is read off the tank's
    -- calibration chart: dip in cm -> litres. Tanks without a chart take dips in litres.
    CREATE TABLE IF NOT EXISTS tanks (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      item_code TEXT NOT NULL REFERENCES items(code),
      capacity_litres REAL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- The tank's calibration chart, from the oil company: litres at each dip in cm. Between two
    -- points litres are interpolated in a straight line.
    CREATE TABLE IF NOT EXISTS tank_chart (
      tank_code TEXT NOT NULL REFERENCES tanks(code),
      dip_cm REAL NOT NULL,
      litres REAL NOT NULL,
      PRIMARY KEY (tank_code, dip_cm)
    );

    -- One live dip per tank per reading shift per business date. item_code is copied at entry,
    -- like pump_readings. Dips never change book stock: the stock day-book shows them beside it.
    CREATE TABLE IF NOT EXISTS dip_readings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tank_code TEXT NOT NULL REFERENCES tanks(code),
      item_code TEXT NOT NULL REFERENCES items(code),
      business_date TEXT NOT NULL,
      shift TEXT NOT NULL,
      dip_cm REAL,
      litres REAL NOT NULL,
      photo_file TEXT,
      photo_bytes INTEGER,
      notes TEXT,
      entered_by TEXT NOT NULL REFERENCES users(user_id),
      entered_at TEXT NOT NULL DEFAULT (datetime('now')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void')),
      voided_by TEXT REFERENCES users(user_id),
      voided_at TEXT,
      void_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_dip_readings_date ON dip_readings(business_date);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_dip_readings_one_per_shift
      ON dip_readings(tank_code, business_date, shift) WHERE status = 'active';

    -- Cash bills made by the Daily MIS's Auto Cash Sale for fuel the meters show but no bill
    -- covered. shift is NULL when made for a whole day whose shifts have no start times.
    CREATE TABLE IF NOT EXISTS auto_cash_sales (
      bill_no INTEGER PRIMARY KEY REFERENCES bills(bill_no),
      business_date TEXT NOT NULL,
      shift TEXT,
      item_code TEXT NOT NULL REFERENCES items(code),
      litres REAL NOT NULL,
      created_by TEXT NOT NULL REFERENCES users(user_id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_auto_cash_sales_date ON auto_cash_sales(business_date);
  `);

  // Daily Creditors (services/dailyCredit.ts): petty creditors billed under Cash as Daily Credit,
  // kept apart from credit customers, and settled bill by bill. A new column rather than the
  // customer_type that the removed Fleet Card facility left on older databases, whose CHECK only
  // allows 'credit' and 'fleet'.
  ensureColumn(db, "customers", "customer_category", "TEXT NOT NULL DEFAULT 'credit' CHECK (customer_category IN ('credit', 'daily'))");
  db.exec(`
    -- What each Daily Credit payment (a receipt) settled, bill by bill. A bill's balance due is its
    -- total less what's settled here; a payment can settle part of a bill and leave the rest due.
    CREATE TABLE IF NOT EXISTS daily_credit_settlements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rec_no INTEGER NOT NULL REFERENCES receipts(rec_no),
      bill_no INTEGER NOT NULL REFERENCES bills(bill_no),
      amount REAL NOT NULL CHECK (amount > 0)
    );
    CREATE INDEX IF NOT EXISTS idx_daily_credit_settlements_bill ON daily_credit_settlements(bill_no);
    CREATE INDEX IF NOT EXISTS idx_daily_credit_settlements_rec ON daily_credit_settlements(rec_no);
    CREATE INDEX IF NOT EXISTS idx_bills_customer_payment ON bills(customer_code, payment_type);
  `);

  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_pending_transactions_client_ref ON pending_transactions(client_ref) WHERE client_ref IS NOT NULL",
  );
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email) WHERE email IS NOT NULL",
  );
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL",
  );
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_print_jobs_original ON print_jobs(bill_no) WHERE kind = 'original'",
  );
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_bills_client_ref ON bills(client_ref) WHERE client_ref IS NOT NULL",
  );

  // Every price an item had before its current one, and when it was replaced. A bill made offline is
  // charged at the rate it was sold at, and this is how the server knows that rate was real
  // (services/billing.ts). A trigger, so no way of changing a price can miss it: the catalog, a rate
  // change, or a Petbill refresh.
  db.exec(`
    CREATE TABLE IF NOT EXISTS item_past_prices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_code TEXT NOT NULL,
      price_retail REAL NOT NULL,
      replaced_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_item_past_prices ON item_past_prices(item_code, replaced_at);
    CREATE TRIGGER IF NOT EXISTS trg_item_past_prices AFTER UPDATE OF price_retail ON items
    WHEN OLD.price_retail IS NOT NEW.price_retail
    BEGIN
      INSERT INTO item_past_prices (item_code, price_retail) VALUES (OLD.code, OLD.price_retail);
    END;
  `);
}
