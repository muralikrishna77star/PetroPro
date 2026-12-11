"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  api,
  ApiError,
  downloadAuthed,
  type DailyCreditAccount,
  type DailyCreditorSummary,
  type SettlementPlan,
} from "@/lib/api";
import { billLabel } from "@/lib/billNumber";
import { useRequireSession } from "@/lib/useSession";
import { Card } from "@/components/Card";
import { SectionLabel } from "@/components/SectionLabel";

const money = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const PAYMENT_MODES = [
  { value: "cash", label: "Cash" },
  { value: "upi", label: "UPI" },
  { value: "card", label: "Card" },
  { value: "cheque", label: "Cheque" },
  { value: "neft", label: "NEFT / bank" },
];

/**
 * Daily Credit: petty creditors billed under Cash → Daily Credit, settled bill by bill. A payment
 * of any amount goes to the oldest open bills first (or the ticked ones first) and can settle part
 * of a bill, leaving the rest of it due (apps/api services/dailyCredit.ts).
 */
export default function DailyCreditPage() {
  const session = useRequireSession(["super_admin", "owner", "operator"]);
  const [creditors, setCreditors] = useState<DailyCreditorSummary[]>([]);
  const [code, setCode] = useState<string | null>(null);
  const [account, setAccount] = useState<DailyCreditAccount | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [amount, setAmount] = useState("");
  const [mode, setMode] = useState("cash");
  const [ticked, setTicked] = useState<number[]>([]);
  const [plan, setPlan] = useState<SettlementPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const refreshCreditors = useCallback(() => {
    if (!session) return;
    api.listDailyCreditors(session.token).then(setCreditors).catch(() => undefined);
  }, [session]);

  const loadAccount = useCallback(
    (customerCode: string) => {
      if (!session) return;
      setError(null);
      api
        .getDailyCreditAccount(session.token, customerCode)
        .then(setAccount)
        .catch((err) => {
          setAccount(null);
          setError(err instanceof ApiError ? err.message : "Couldn't load the account");
        });
    },
    [session],
  );

  /** Opens a creditor's account with a fresh payment form. */
  const chooseCreditor = useCallback(
    (customerCode: string) => {
      setCode(customerCode);
      setAmount("");
      setTicked([]);
      setPlan(null);
      setPlanError(null);
      setMessage(null);
      loadAccount(customerCode);
    },
    [loadAccount],
  );

  useEffect(() => {
    refreshCreditors();
    // A link from Customers names the creditor: read as window.location, as app/login does.
    const fromLink = new URLSearchParams(window.location.search).get("code");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- opening the creditor named in the link, once
    if (fromLink) chooseCreditor(fromLink.toUpperCase());
  }, [refreshCreditors, chooseCreditor]);

  // What the payment would settle, asked again as the amount or ticked bills change.
  const paid = Number(amount);
  useEffect(() => {
    if (!session || !code || !(paid > 0)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- nothing to preview
      setPlan(null);
      setPlanError(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      api
        .planDailyCreditPayment(session.token, code, paid, ticked)
        .then((p) => {
          if (!current) return;
          setPlan(p);
          setPlanError(null);
        })
        .catch((err) => {
          if (!current) return;
          setPlan(null);
          setPlanError(err instanceof ApiError ? err.message : "Couldn't work out the settlement");
        });
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [session, code, paid, ticked]);

  function toggleBill(billNo: number) {
    setTicked((current) => (current.includes(billNo) ? current.filter((n) => n !== billNo) : [...current, billNo]));
  }

  /** Fills the amount with what the ticked bills (or all open bills) still owe. */
  function payInFull() {
    if (!account) return;
    const bills = ticked.length ? account.open_bills.filter((b) => ticked.includes(b.bill_no)) : account.open_bills;
    setAmount(String(Math.round(bills.reduce((s, b) => s + b.balance, 0) * 100) / 100));
  }

  async function savePayment(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !code || !plan) return;
    setSaving(true);
    setMessage(null);
    setPlanError(null);
    try {
      const result = await api.recordDailyCreditPayment(session.token, code, { amount: paid, mode, bill_nos: ticked });
      const settled = result.settlement?.allocations ?? [];
      setMessage(
        `Receipt #${result.receipt.rec_no} saved: ${money(result.receipt.amount)}` +
          (settled.length ? ` settled ${settled.length} bill${settled.length === 1 ? "" : "s"}.` : "."),
      );
      setAmount("");
      setTicked([]);
      setPlan(null);
      loadAccount(code);
      refreshCreditors();
    } catch (err) {
      setPlanError(err instanceof ApiError ? err.message : "Couldn't save the payment");
    } finally {
      setSaving(false);
    }
  }

  if (!session) return null;

  const totalOutstanding = creditors.reduce((s, c) => s + c.outstanding, 0);
  const plannedFor = new Map((plan?.allocations ?? []).map((a) => [a.bill_no, a]));

  return (
    <div className="flex flex-1 flex-col">
      <div className="mx-auto grid w-full max-w-7xl flex-1 grid-cols-1 gap-6 px-4 py-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Card color="orange" className="flex flex-col gap-3">
          <div>
            <h1 className="text-xl font-semibold text-primary">Daily Credit</h1>
            <p className="text-sm text-fg-muted">
              Daily Creditors are billed under Cash → Daily Credit (Cash bill numbers) and pay bill by bill. Mark a customer
              as one in <Link href="/customers" className="text-primary underline">Customers</Link>.
            </p>
          </div>
          <SectionLabel>Daily Creditors · {money(totalOutstanding)} outstanding</SectionLabel>
          {creditors.length === 0 ? (
            <p className="text-sm text-fg-muted">No Daily Creditors yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-fg-muted">
                    <th className="py-2 pr-3 font-medium">Creditor</th>
                    <th className="py-2 pr-3 text-right font-medium">Open bills</th>
                    <th className="py-2 pr-3 text-right font-medium">Outstanding</th>
                    <th className="py-2 pr-3 font-medium">Oldest</th>
                  </tr>
                </thead>
                <tbody>
                  {creditors.map((c) => (
                    <tr
                      key={c.code}
                      onClick={() => chooseCreditor(c.code)}
                      className={`cursor-pointer border-b border-border ${code === c.code ? "bg-primary/10" : "hover:bg-card-hover"}`}
                    >
                      <td className="py-2 pr-3">
                        <span className="font-medium">{c.code}</span> {c.name}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">{c.open_bills}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{money(c.outstanding)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">{c.oldest_open_date ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card color="orange" className="flex flex-col gap-4">
          {error && <p className="text-sm text-error">{error}</p>}
          {!account ? (
            <p className="text-sm text-fg-muted">Choose a Daily Creditor to see their open bills and take a payment.</p>
          ) : (
            <>
              <div>
                <h2 className="text-lg font-semibold">
                  {account.customer.name} ({account.customer.code})
                </h2>
                <p className="text-sm text-fg-muted">
                  Owes {money(account.customer.due_amount)}
                  {account.customer.credit_limit > 0 && <> · limit {money(account.customer.credit_limit)}</>}
                  {account.customer.customer_category !== "daily" && (
                    <span className="text-warning"> · not marked as a Daily Creditor</span>
                  )}
                </p>
              </div>

              <div>
                <SectionLabel>Open bills (oldest first)</SectionLabel>
                {account.open_bills.length === 0 ? (
                  <p className="text-sm text-fg-muted">Nothing due on Daily Credit bills.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-border text-fg-muted">
                          <th className="py-2 pr-2 font-medium" title="Pay these first">
                            First
                          </th>
                          <th className="py-2 pr-3 font-medium">Bill</th>
                          <th className="py-2 pr-3 font-medium">Date</th>
                          <th className="py-2 pr-3 font-medium">Vehicle</th>
                          <th className="py-2 pr-3 text-right font-medium">Amount</th>
                          <th className="py-2 pr-3 text-right font-medium">Paid</th>
                          <th className="py-2 pr-3 text-right font-medium">Due</th>
                          <th className="py-2 pr-3 text-right font-medium">This payment</th>
                        </tr>
                      </thead>
                      <tbody>
                        {account.open_bills.map((b) => {
                          const planned = plannedFor.get(b.bill_no);
                          return (
                            <tr key={b.bill_no} className="border-b border-border">
                              <td className="py-1.5 pr-2">
                                <input
                                  type="checkbox"
                                  aria-label={`Pay ${billLabel(b)} first`}
                                  checked={ticked.includes(b.bill_no)}
                                  onChange={() => toggleBill(b.bill_no)}
                                />
                              </td>
                              <td className="py-1.5 pr-3 whitespace-nowrap">{billLabel(b)}</td>
                              <td className="py-1.5 pr-3 whitespace-nowrap">{b.bill_date.slice(0, 10)}</td>
                              <td className="py-1.5 pr-3">{b.vehicle_no ?? "—"}</td>
                              <td className="py-1.5 pr-3 text-right tabular-nums">{money(b.total)}</td>
                              <td className="py-1.5 pr-3 text-right tabular-nums">{b.settled > 0 ? money(b.settled) : "—"}</td>
                              <td className="py-1.5 pr-3 text-right tabular-nums font-medium">{money(b.balance)}</td>
                              <td className="py-1.5 pr-3 text-right tabular-nums">
                                {planned ? (
                                  <span className={planned.balance_after > 0 ? "text-warning" : "text-success"}>
                                    {money(planned.amount)}
                                    {planned.balance_after > 0 ? ` (${money(planned.balance_after)} left)` : " (settled)"}
                                  </span>
                                ) : (
                                  ""
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <form onSubmit={savePayment} className="flex flex-col gap-2 rounded-lg border border-border p-3">
                <h3 className="text-sm font-medium">Take a payment</h3>
                <p className="text-xs text-fg-muted">
                  Any amount: it settles the oldest bills first, or the ticked ones first. A bill it only partly covers keeps the
                  rest as due.
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Amount paid"
                    aria-label="Amount paid"
                    className="w-40 rounded-lg border border-border px-3 py-1.5 text-sm bg-bg-elevated"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                  <select
                    aria-label="Paid by"
                    className="rounded-lg border border-border px-3 py-1.5 text-sm bg-bg-elevated"
                    value={mode}
                    onChange={(e) => setMode(e.target.value)}
                  >
                    {PAYMENT_MODES.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  {account.open_bills.length > 0 && (
                    <button type="button" onClick={payInFull} className="rounded-lg border border-border px-3 py-1.5 text-sm">
                      {ticked.length ? "Amount of ticked bills" : "Amount of all open bills"}
                    </button>
                  )}
                  <button
                    disabled={!plan || saving}
                    className="rounded-lg bg-primary px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                  >
                    {saving ? "Saving..." : "Save payment"}
                  </button>
                </div>
                {plan && (
                  <p className="text-sm">
                    {money(plan.amount)} settles {plan.allocations.filter((a) => a.balance_after === 0).length} bill(s) in full
                    {plan.allocations.some((a) => a.balance_after > 0) && " and part of one"}
                    {plan.unallocated > 0 && `; ${money(plan.unallocated)} goes to the older balance`}. They will owe{" "}
                    <span className="font-medium">{money(plan.due_after)}</span>.
                  </p>
                )}
                {planError && <p className="text-sm text-error">{planError}</p>}
                {message && <p className="text-sm text-success">{message}</p>}
              </form>

              <div>
                <SectionLabel>Payments</SectionLabel>
                {account.payments.length === 0 ? (
                  <p className="text-sm text-fg-muted">No payments yet.</p>
                ) : (
                  <ul className="flex flex-col gap-1 text-sm">
                    {account.payments.map((p) => (
                      <li key={p.rec_no} className="flex flex-wrap items-baseline gap-x-2 border-b border-border py-1.5">
                        <span className="whitespace-nowrap text-fg-muted">{p.rec_date.slice(0, 10)}</span>
                        <span className="font-medium">{money(p.amount)}</span>
                        <span className="uppercase text-fg-muted">{p.mode}</span>
                        <span className="text-fg-muted">
                          {p.allocations.length
                            ? p.allocations.map((a) => `#${a.bill_number ?? a.bill_no} ${money(a.amount)}`).join(", ")
                            : "no bill (older balance)"}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            downloadAuthed(api.receiptPdfUrl(p.rec_no), session.token, `receipt-${p.rec_no}.pdf`, "open").catch(() =>
                              setError("Couldn't open the receipt"),
                            )
                          }
                          className="ml-auto text-xs text-primary underline"
                        >
                          Receipt #{p.rec_no}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
