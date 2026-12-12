"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api, ApiError, downloadAuthed, type Customer, type LedgerEntry, type Receipt } from "@/lib/api";
import { useRequireSession } from "@/lib/useSession";
import { Card } from "@/components/Card";

/** Customers whose code or name contains the search, in any case. An exact code comes first. */
function searchCustomers(customers: Customer[], search: string): Customer[] {
  const wanted = search.trim().toLowerCase();
  if (!wanted) return customers;
  const found = customers.filter((c) => c.code.toLowerCase().includes(wanted) || c.name.toLowerCase().includes(wanted));
  const exact = found.filter((c) => c.code.toLowerCase() === wanted);
  return exact.length ? [...exact, ...found.filter((c) => !exact.includes(c))] : found;
}

export default function CustomersPage() {
  const session = useRequireSession(["super_admin", "owner", "operator"]);
  const canViewLedger = session?.role === "super_admin" || session?.role === "owner";

  const [customers, setCustomers] = useState<Customer[]>([]);
  // What's typed, and what the list was last searched for (Search button or Enter).
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [reportStyleError, setReportStyleError] = useState<string | null>(null);
  const [reportStyleBusy, setReportStyleBusy] = useState(false);
  const [selected, setSelected] = useState<Customer | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[] | null>(null);

  const [newCode, setNewCode] = useState("");
  const [newName, setNewName] = useState("");
  const [newCreditLimit, setNewCreditLimit] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newCategory, setNewCategory] = useState<"credit" | "daily">("credit");
  // Account type: a credit customer or a Daily Creditor (Cash → Daily Credit), and the limit.
  const [categoryInput, setCategoryInput] = useState<"credit" | "daily">("credit");
  const [limitInput, setLimitInput] = useState("");
  const [accountError, setAccountError] = useState<string | null>(null);
  const [accountMessage, setAccountMessage] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);

  const [receiptAmount, setReceiptAmount] = useState("");
  const [receiptMode, setReceiptMode] = useState("cash");
  const [receiptMessage, setReceiptMessage] = useState<string | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<Receipt | null>(null);

  const [opDate, setOpDate] = useState("");
  const [opBalance, setOpBalance] = useState("");
  const [opError, setOpError] = useState<string | null>(null);
  const [opMessage, setOpMessage] = useState<string | null>(null);

  const [emailInput, setEmailInput] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailMessage, setEmailMessage] = useState<string | null>(null);
  const [phoneInput, setPhoneInput] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [phoneMessage, setPhoneMessage] = useState<string | null>(null);
  const [settingPassword, setSettingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordInput, setPasswordInput] = useState("");
  const [passwordMessage, setPasswordMessage] = useState<string | null>(null);
  // The customer's current portal password as the owner sees it: undefined until looked up.
  const [currentPassword, setCurrentPassword] = useState<{ set: boolean; password: string | null } | undefined>(undefined);
  const [passwordShown, setPasswordShown] = useState(false);
  const [passwordLoading, setPasswordLoading] = useState(false);

  function refreshCustomers(token: string) {
    api.listCustomers(token).then(setCustomers).catch(() => undefined);
  }

  useEffect(() => {
    if (!session) return;
    refreshCustomers(session.token);
  }, [session]);

  function clearSearch() {
    setSearchInput("");
    setSearch("");
  }

  async function selectCustomer(customer: Customer) {
    if (!session) return;
    setSelected(customer);
    setReportStyleError(null);
    setLedger(null);
    setReceiptMessage(null);
    setLastReceipt(null);
    setOpMessage(null);
    setEmailInput(customer.email ?? "");
    setEmailError(null);
    setEmailMessage(null);
    setPasswordError(null);
    setPasswordInput("");
    setPasswordMessage(null);
    setCurrentPassword(undefined);
    setPasswordShown(false);
    setPhoneInput(customer.phone ?? "");
    setPhoneError(null);
    setPhoneMessage(null);
    setCategoryInput(customer.customer_category ?? "credit");
    setLimitInput(String(customer.credit_limit ?? 0));
    setAccountError(null);
    setAccountMessage(null);
    if (canViewLedger) {
      try {
        setLedger(await api.getCustomerLedger(session.token, customer.code));
      } catch {
        setLedger([]);
      }
    }
  }

  async function handleCreateCustomer(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setCreateError(null);
    try {
      await api.createCustomer(session.token, {
        code: newCode,
        name: newName,
        credit_limit: newCreditLimit ? Number(newCreditLimit) : 0,
        phone: newPhone || undefined,
        customer_category: newCategory,
      });
      setNewCode("");
      setNewName("");
      setNewCreditLimit("");
      setNewPhone("");
      setNewCategory("credit");
      clearSearch(); // so the new customer is in the list
      refreshCustomers(session.token);
    } catch (err) {
      setCreateError(err instanceof ApiError ? err.message : "Could not create customer");
    }
  }

  async function handleRecordReceipt(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !selected) return;
    setReceiptError(null);
    setReceiptMessage(null);
    try {
      const receipt = await api.createReceipt(session.token, {
        customer_code: selected.code,
        amount: Number(receiptAmount),
        mode: receiptMode,
      });
      setLastReceipt(receipt);
      setReceiptMessage(
        selected.customer_category === "daily" ? "Receipt recorded against the oldest open Daily Credit bills." : "Receipt recorded.",
      );
      setReceiptAmount("");
      refreshCustomers(session.token);
      const updated = await api.getCustomer(session.token, selected.code);
      setSelected(updated);
      if (canViewLedger) setLedger(await api.getCustomerLedger(session.token, selected.code));
    } catch (err) {
      setReceiptError(err instanceof ApiError ? err.message : "Could not record receipt");
    }
  }

  async function handleSetOpeningBalance(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !selected) return;
    setOpError(null);
    setOpMessage(null);
    try {
      await api.setOpeningBalance(session.token, selected.code, {
        op_date: opDate,
        op_balance: Number(opBalance),
      });
      setOpMessage("Opening balance set.");
      const updated = await api.getCustomer(session.token, selected.code);
      setSelected(updated);
      refreshCustomers(session.token);
      if (canViewLedger) setLedger(await api.getCustomerLedger(session.token, selected.code));
    } catch (err) {
      setOpError(err instanceof ApiError ? err.message : "Could not set opening balance");
    }
  }

  async function handleSaveEmail(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !selected) return;
    setEmailError(null);
    setEmailMessage(null);
    try {
      const email = emailInput.trim() || null;
      const updated = await api.updateCustomer(session.token, selected.code, { ...selected, email });
      setSelected(updated);
      refreshCustomers(session.token);
      setEmailMessage(email ? "Email saved." : "Email removed.");
    } catch (err) {
      setEmailError(err instanceof ApiError ? err.message : "Could not save email");
    }
  }

  // The WhatsApp Invoice Module's SendInvoiceButton pre-fills a credit sale's recipient number
  // from exactly this field (Customer Master's `phone`) — this is what makes "designated WhatsApp
  // number captured from Customer Master" actually true rather than aspirational.
  async function handleSavePhone(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !selected) return;
    setPhoneError(null);
    setPhoneMessage(null);
    try {
      const updated = await api.updateCustomer(session.token, selected.code, {
        ...selected,
        phone: phoneInput || null,
      });
      setSelected(updated);
      refreshCustomers(session.token);
      setPhoneMessage("WhatsApp / mobile number saved.");
    } catch (err) {
      setPhoneError(err instanceof ApiError ? err.message : "Could not save the number");
    }
  }

  async function handleSaveAccount(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !selected) return;
    setAccountError(null);
    setAccountMessage(null);
    const limit = Number(limitInput || 0);
    if (!Number.isFinite(limit) || limit < 0) {
      setAccountError("Enter a limit of 0 or more (0 means no limit)");
      return;
    }
    try {
      const updated = await api.updateCustomer(session.token, selected.code, {
        ...selected,
        credit_limit: limit,
        customer_category: categoryInput,
      });
      setSelected(updated);
      refreshCustomers(session.token);
      setAccountMessage(categoryInput === "daily" ? "Saved: a Daily Creditor." : "Saved: a credit customer.");
    } catch (err) {
      setAccountError(err instanceof ApiError ? err.message : "Could not save");
    }
  }

  async function handleReportStyle(style: "legacy" | "modern") {
    if (!session || !selected || reportStyleBusy) return;
    setReportStyleBusy(true);
    setReportStyleError(null);
    try {
      const updated = await api.setCustomerReportStyle(session.token, selected.code, style);
      setSelected(updated);
      refreshCustomers(session.token);
    } catch (err) {
      setReportStyleError(err instanceof ApiError ? err.message : "Could not update report preference");
    } finally {
      setReportStyleBusy(false);
    }
  }

  async function handleSetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !selected) return;
    setPasswordError(null);
    setPasswordMessage(null);
    setSettingPassword(true);
    try {
      const result = await api.setCustomerPassword(session.token, selected.code, passwordInput || undefined);
      setCurrentPassword({ set: true, password: result.password });
      setPasswordShown(true);
      setPasswordInput("");
      setPasswordMessage("Password saved. Give the customer their code and this password.");
    } catch (err) {
      setPasswordError(err instanceof ApiError ? err.message : "Could not set password");
    } finally {
      setSettingPassword(false);
    }
  }

  async function handleTogglePassword() {
    if (!session || !selected) return;
    if (passwordShown) {
      setPasswordShown(false);
      return;
    }
    if (currentPassword) {
      setPasswordShown(true);
      return;
    }
    setPasswordError(null);
    setPasswordLoading(true);
    try {
      const result = await api.getCustomerPassword(session.token, selected.code);
      setCurrentPassword({ set: result.set, password: result.password });
      setPasswordShown(true);
    } catch (err) {
      setPasswordError(err instanceof ApiError ? err.message : "Could not look up the password");
    } finally {
      setPasswordLoading(false);
    }
  }

  if (!session) return null;
  const visibleCustomers = searchCustomers(customers, search);

  return (
    <div className="flex flex-1 flex-col">
      <div className="mx-auto grid w-full max-w-6xl flex-1 grid-cols-1 gap-8 px-4 py-8 md:grid-cols-2">
        <Card color="emerald">
          <h1 className="mb-4 text-xl font-semibold text-primary">Customers</h1>

          {(session.role === "super_admin" || session.role === "owner") && (
            <form onSubmit={handleCreateCustomer} className="mb-4 flex flex-col gap-2 rounded-lg border border-border p-3 ">
              <div className="flex gap-2">
                <input
                  placeholder="Code"
                  className="w-24 rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                  value={newCode}
                  onChange={(e) => setNewCode(e.target.value)}
                  required
                />
                <input
                  placeholder="Name"
                  className="flex-1 rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  required
                />
                <input
                  type="number"
                  placeholder="Credit limit"
                  className="w-28 rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                  value={newCreditLimit}
                  onChange={(e) => setNewCreditLimit(e.target.value)}
                />
              </div>
              <select
                aria-label="Customer type"
                className="rounded-lg border border-border px-3 py-1.5 text-sm bg-bg-elevated"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value as "credit" | "daily")}
              >
                <option value="credit">Credit customer</option>
                <option value="daily">Daily Creditor (billed under Cash → Daily Credit)</option>
              </select>
              <input
                type="tel"
                placeholder="WhatsApp / mobile number (optional)"
                className="rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
              />
              <button className="self-start rounded-lg bg-primary px-3 py-1.5 text-sm text-white">Add</button>
              {createError && <p className="text-sm text-error">{createError}</p>}
            </form>
          )}

          <form
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              setSearch(searchInput.trim());
            }}
            className="mb-3 flex gap-2"
          >
            <input
              type="text"
              aria-label="Search customers by code or name"
              placeholder="Customer code or name"
              autoComplete="off"
              className="min-w-0 flex-1 rounded-lg border border-border px-3 py-1.5 text-sm bg-bg-elevated"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
            <button className="rounded-lg bg-primary px-3 py-1.5 text-sm text-white">Search</button>
            {(search || searchInput) && (
              <button type="button" onClick={clearSearch} className="rounded-lg border border-border px-3 py-1.5 text-sm">
                Clear
              </button>
            )}
          </form>
          {search && (
            <p role="status" className="mb-2 text-xs text-fg-muted">
              {visibleCustomers.length} of {customers.length} customers match “{search}”
            </p>
          )}

          <ul className="flex flex-col gap-1">
            {visibleCustomers.map((c) => (
              <li key={c.code}>
                <button
                  onClick={() => selectCustomer(c)}
                  className={`w-full rounded-lg border px-4 py-2 text-left text-sm transition-colors ${
                    selected?.code === c.code
                      ? "border-primary bg-primary/10 "
                      : "border-border hover:bg-card-hover  "
                  }`}
                >
                  <span className="font-medium">{c.code}</span> — {c.name} — due ₹{c.due_amount.toFixed(2)}
                  {c.customer_category === "daily" && (
                    <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">Daily Creditor</span>
                  )}
                </button>
              </li>
            ))}
            {customers.length === 0 && <li className="text-sm text-fg-muted">No customers yet.</li>}
          </ul>
        </Card>

        <Card color="emerald">
          {!selected ? (
            <p className="text-sm text-fg-muted">Select a customer to view details.</p>
          ) : (
            <div className="flex flex-col gap-4">
              <div>
                <h2 className="text-lg font-semibold">{selected.name} ({selected.code})</h2>
                <p className="text-sm text-fg-muted">
                  {selected.customer_category === "daily" ? "Daily Creditor · " : ""}
                  Due: ₹{selected.due_amount.toFixed(2)} · Credit limit: ₹{selected.credit_limit.toFixed(2)}
                  {selected.phone && <> · WhatsApp: {selected.phone}</>}
                </p>
                {selected.customer_category === "daily" && (
                  <Link href={`/daily-credit?code=${encodeURIComponent(selected.code)}`} className="text-sm text-primary underline">
                    Open bills and bill-by-bill payments
                  </Link>
                )}
              </div>

              {(session.role === "super_admin" || session.role === "owner") && (
                <form onSubmit={handleSaveAccount} className="rounded-lg border border-border p-3">
                  <h3 className="mb-2 text-sm font-medium">Account type</h3>
                  <p className="mb-2 text-xs text-fg-muted">
                    A Daily Creditor is billed only under Cash → Daily Credit (Cash bill numbers) and pays bill by bill; a credit
                    customer only on Credit. The limit caps what they may owe; 0 means no limit.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <select
                      aria-label="Account type"
                      className="rounded-lg border border-border px-3 py-1.5 text-sm bg-bg-elevated"
                      value={categoryInput}
                      onChange={(e) => setCategoryInput(e.target.value as "credit" | "daily")}
                    >
                      <option value="credit">Credit customer</option>
                      <option value="daily">Daily Creditor</option>
                    </select>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      aria-label="Credit limit"
                      placeholder="Limit"
                      className="w-32 rounded-lg border border-border px-3 py-1.5 text-sm bg-bg-elevated"
                      value={limitInput}
                      onChange={(e) => setLimitInput(e.target.value)}
                    />
                    <button className="rounded-lg bg-primary px-3 py-1.5 text-sm text-white">Save</button>
                  </div>
                  {accountError && <p className="mt-2 text-sm text-error">{accountError}</p>}
                  {accountMessage && <p className="mt-2 text-sm text-success">{accountMessage}</p>}
                </form>
              )}

              {(session.role === "super_admin" || session.role === "owner") && (
                <form onSubmit={handleSavePhone} className="rounded-lg border border-border p-3 ">
                  <h3 className="mb-2 text-sm font-medium">WhatsApp / mobile number</h3>
                  <p className="mb-2 text-xs text-fg-muted">
                    Used by the Send Invoice button to reach this customer on WhatsApp for their credit bills.
                  </p>
                  <div className="flex gap-2">
                    <input
                      type="tel"
                      placeholder="10-digit mobile number"
                      className="flex-1 rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                      value={phoneInput}
                      onChange={(e) => setPhoneInput(e.target.value)}
                    />
                    <button className="rounded-lg bg-primary px-3 py-1.5 text-sm text-white">Save</button>
                  </div>
                  {phoneError && <p className="mt-2 text-sm text-error">{phoneError}</p>}
                  {phoneMessage && <p className="mt-2 text-sm text-success">{phoneMessage}</p>}
                </form>
              )}

              {canViewLedger && <section className="rounded-lg border border-border p-3">
                <h3 className="mb-2 text-sm font-medium">Customer reporting preference</h3>
                <p className="mb-2 text-xs text-fg-muted">Existing customers retain Legacy reports. Modern is available on request; changing this setting does not alter transactions.</p>
                <label className="flex items-center gap-3 text-sm">Report format
                  <select aria-label="Customer report format" className="rounded-lg border border-border bg-bg-elevated px-3 py-1.5"
                    value={selected.report_style} disabled={reportStyleBusy}
                    onChange={e => void handleReportStyle(e.target.value as "legacy" | "modern")}>
                    <option value="legacy">Legacy</option><option value="modern">Modern</option>
                  </select>
                </label>
                {reportStyleError && <p role="alert" className="mt-2 text-sm text-error">{reportStyleError}</p>}
              </section>}
              <form onSubmit={handleRecordReceipt} className="rounded-lg border border-border p-3 ">
                <h3 className="mb-2 text-sm font-medium">Record a receipt</h3>
                <div className="mb-2 flex gap-2">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Amount"
                    className="flex-1 rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                    value={receiptAmount}
                    onChange={(e) => setReceiptAmount(e.target.value)}
                    required
                  />
                  <select
                    className="rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                    value={receiptMode}
                    onChange={(e) => setReceiptMode(e.target.value)}
                  >
                    <option value="cash">Cash</option>
                    <option value="cheque">Cheque</option>
                  </select>
                </div>
                {receiptError && <p className="text-sm text-error">{receiptError}</p>}
                {receiptMessage && (
                  <p className="text-sm text-success">
                    {receiptMessage}{" "}
                    {lastReceipt && (
                      <button
                        type="button"
                        onClick={() =>
                          downloadAuthed(
                            api.receiptPdfUrl(lastReceipt.rec_no),
                            session.token,
                            `receipt-${lastReceipt.rec_no}.pdf`,
                            "open",
                          )
                        }
                        className="underline"
                      >
                        Print
                      </button>
                    )}
                  </p>
                )}
                <button className="rounded-lg bg-primary px-3 py-1.5 text-sm text-white">Record</button>
              </form>

              {(session.role === "super_admin" || session.role === "owner") && (
                <form onSubmit={handleSetOpeningBalance} className="rounded-lg border border-border p-3 ">
                  <h3 className="mb-2 text-sm font-medium">Set opening balance</h3>
                  <div className="mb-2 flex gap-2">
                    <input
                      type="date"
                      className="rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                      value={opDate}
                      onChange={(e) => setOpDate(e.target.value)}
                      required
                    />
                    <input
                      type="number"
                      step="0.01"
                      placeholder="Balance"
                      className="flex-1 rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                      value={opBalance}
                      onChange={(e) => setOpBalance(e.target.value)}
                      required
                    />
                  </div>
                  {opError && <p className="text-sm text-error">{opError}</p>}
                  {opMessage && <p className="text-sm text-success">{opMessage}</p>}
                  <button className="rounded-lg bg-primary px-3 py-1.5 text-sm text-white">Set</button>
                </form>
              )}

              {(session.role === "super_admin" || session.role === "owner") && (
                <div className="rounded-lg border border-border p-3 ">
                  <h3 className="mb-1 text-sm font-medium">Customer Login</h3>
                  <p className="mb-3 text-xs text-fg-muted">
                    The customer signs in at <span className="font-mono">/customer/login</span> with their customer code{" "}
                    <span className="font-mono font-medium text-fg">{selected.code}</span>
                    {selected.email ? " or their email" : ""} and the password set here.
                  </p>

                  <label className="mb-1 block text-xs font-medium text-fg-muted">Current password</label>
                  <div className="mb-3 flex items-center gap-2">
                    <span className="flex-1 rounded-lg border border-border bg-bg-elevated px-3 py-1.5 font-mono text-sm">
                      {!passwordShown
                        ? "••••••••"
                        : currentPassword?.password
                          ? currentPassword.password
                          : currentPassword?.set
                            ? "Set before passwords were kept. Set it again to see it."
                            : "No password yet"}
                    </span>
                    <button
                      type="button"
                      onClick={handleTogglePassword}
                      disabled={passwordLoading}
                      className="rounded-lg border border-border px-3 py-1.5 text-sm disabled:opacity-50"
                    >
                      {passwordLoading ? "..." : passwordShown ? "Hide" : "Show"}
                    </button>
                    {passwordShown && currentPassword?.password && (
                      <button
                        type="button"
                        onClick={() => navigator.clipboard?.writeText(currentPassword.password ?? "")}
                        className="rounded-lg border border-border px-3 py-1.5 text-sm"
                      >
                        Copy
                      </button>
                    )}
                  </div>

                  <form onSubmit={handleSetPassword} className="mb-3 flex gap-2">
                    <input
                      type="text"
                      placeholder="New password (blank = make one up)"
                      autoComplete="off"
                      spellCheck={false}
                      className="flex-1 rounded-lg border border-border px-3 py-1.5 font-mono text-sm  bg-bg-elevated"
                      value={passwordInput}
                      onChange={(e) => setPasswordInput(e.target.value)}
                    />
                    <button
                      disabled={settingPassword}
                      className="rounded-lg bg-primary px-3 py-1.5 text-sm text-white disabled:opacity-50"
                    >
                      {settingPassword ? "Saving..." : "Set password"}
                    </button>
                  </form>
                  {passwordError && <p className="mb-2 text-sm text-error">{passwordError}</p>}
                  {passwordMessage && <p className="mb-2 text-sm text-success">{passwordMessage}</p>}

                  <label className="mb-1 block text-xs font-medium text-fg-muted">Email (optional, also for Google sign-in)</label>
                  <form onSubmit={handleSaveEmail} className="mb-2 flex gap-2">
                    <input
                      type="email"
                      placeholder="Email (optional)"
                      className="flex-1 rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                    />
                    <button className="rounded-lg bg-primary px-3 py-1.5 text-sm text-white">Save</button>
                  </form>
                  {emailError && <p className="mb-2 text-sm text-error">{emailError}</p>}
                  {emailMessage && <p className="mb-2 text-sm text-success">{emailMessage}</p>}
                </div>
              )}

              {canViewLedger && (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Ledger</h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-border ">
                          <th className="py-1.5 pr-3">Date</th>
                          <th className="py-1.5 pr-3">Description</th>
                          <th className="py-1.5 pr-3">Debit</th>
                          <th className="py-1.5 pr-3">Credit</th>
                          <th className="py-1.5 pr-3">Balance</th>
                          <th className="py-1.5 pr-3" />
                        </tr>
                      </thead>
                      <tbody>
                        {(ledger ?? []).map((entry, i) => (
                          <tr key={i} className="border-b border-border ">
                            <td className="py-1.5 pr-3">{entry.date}</td>
                            <td className="py-1.5 pr-3">{entry.description}</td>
                            <td className="py-1.5 pr-3">{entry.debit ? `₹${entry.debit.toFixed(2)}` : ""}</td>
                            <td className="py-1.5 pr-3">{entry.credit ? `₹${entry.credit.toFixed(2)}` : ""}</td>
                            <td className="py-1.5 pr-3">₹{entry.balance.toFixed(2)}</td>
                            <td className="py-1.5 pr-3">
                              {entry.type === "receipt" && entry.ref !== null && (
                                <button
                                  onClick={() =>
                                    downloadAuthed(
                                      api.receiptPdfUrl(Number(entry.ref)),
                                      session.token,
                                      `receipt-${entry.ref}.pdf`,
                                      "open",
                                    )
                                  }
                                  className="text-primary hover:underline "
                                >
                                  Print
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                        {(ledger ?? []).length === 0 && (
                          <tr>
                            <td colSpan={6} className="py-3 text-center text-fg-muted">
                              No ledger entries yet.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
