"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Banknote, FileSpreadsheet, Fuel, LogOut, RefreshCw, Ruler } from "lucide-react";
import { api, ApiError, type DailyMis } from "@/lib/api";
import { useRequireSession } from "@/lib/useSession";
import { Card } from "@/components/Card";
import { MeterPhoto } from "@/components/MeterPhoto";
import { cn } from "@/lib/cn";
import { litres, longDate, meter, money } from "@/lib/pumpReadings";
import { paymentTypeLabel } from "@/lib/paymentTypes";

type Tab = "meter" | "dip" | "sales" | "receipts" | "purchase" | "stock";
const TABS: { key: Tab; label: string }[] = [
  { key: "meter", label: "Meter Reading" },
  { key: "dip", label: "Dip Reading" },
  { key: "sales", label: "Sales" },
  { key: "receipts", label: "Receipts" },
  { key: "purchase", label: "Purchase" },
  { key: "stock", label: "Stock" },
];

const qty = (v: number) => v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const th = "whitespace-nowrap px-1.5 py-1.5 text-left text-xs font-medium text-fg-muted";
const thr = `${th} text-right`;
const td = "whitespace-nowrap px-1.5 py-1.5";
const tdr = `${td} text-right font-mono`;

/**
 * Daily MIS: the counter's view of one date and reading shift. Pump meters against bills, tank
 * dips against book stock, and the day's sales, receipts and purchases, with Auto Cash Sale to
 * bill fuel the meters show but no bill covers, and an Excel copy of every tab.
 */
export default function DailyMisPage() {
  const session = useRequireSession(["super_admin", "owner", "operator"]);
  const router = useRouter();
  const [date, setDate] = useState("");
  const [shift, setShift] = useState("");
  const [tab, setTab] = useState<Tab>("meter");
  const [mis, setMis] = useState<DailyMis | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoOpen, setAutoOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const data = await api.getDailyMis(session.token, date, shift);
      setMis(data);
      if (!date) setDate(data.business_date);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load the Daily MIS. Check the connection.");
    } finally {
      setLoading(false);
    }
  }, [session, date, shift]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading from the API, an external system
    load();
  }, [load]);

  async function exportExcel() {
    if (!session || !mis) return;
    try {
      await api.downloadDailyMis(session.token, mis.business_date, shift);
    } catch {
      setError("Could not download the Excel file.");
    }
  }

  if (!session) return null;
  const t = mis?.totals;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-primary">Daily MIS</h1>
          {mis && (
            <p className="text-sm text-fg-muted">
              {longDate(mis.business_date)} · {mis.shift ?? "Whole day"}
              {mis.business_date === mis.running_date && " · running date"}
            </p>
          )}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
        {/* Left: what to look at, and the three figures that matter. */}
        <Card color="orange" as="aside" className="flex flex-col gap-4 self-start">
          <h2 className="text-sm font-semibold">Select shift details</h2>
          <label className="flex flex-col gap-1 text-sm font-medium">
            Date
            <input
              type="date"
              className="rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm font-normal"
              value={date}
              onChange={(e) => e.target.value && setDate(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium">
            Shift
            <select
              className="rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm font-normal"
              value={shift}
              onChange={(e) => setShift(e.target.value)}
            >
              <option value="">Whole day</option>
              {mis?.shifts.map((s) => (
                <option key={s.name} value={s.name}>
                  {s.name}
                  {s.start_time ? ` (from ${s.start_time})` : ""}
                </option>
              ))}
            </select>
          </label>
          <Figure label="Meter reading sale" value={t ? money(t.meter_amount) : "—"} />
          <Figure label="Sale entered through bills" value={t?.billed_amount != null ? money(t.billed_amount) : "—"} />
          <Figure
            label="Difference"
            value={t?.difference != null ? money(t.difference) : "—"}
            tone={t?.difference == null ? undefined : Math.abs(t.difference) < 0.5 ? "ok" : "warn"}
          />
          {mis && !mis.sales.available && (
            <p className="text-xs text-warning">
              Bills can&apos;t be split by shift until every reading shift has a start time (Settings → Reading shifts).
              Choose Whole day, or set the times.
            </p>
          )}
          <div className="flex flex-col gap-2">
            <button onClick={exportExcel} disabled={!mis} className="flex items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-card-hover disabled:opacity-50">
              <FileSpreadsheet size={16} /> Export to Excel
            </button>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={load} disabled={loading} className="flex items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-white disabled:opacity-50">
                <RefreshCw size={16} className={cn(loading && "animate-spin")} /> Process
              </button>
              <button onClick={() => router.push("/cashier")} className="flex items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-card-hover">
                <LogOut size={16} /> Exit
              </button>
            </div>
          </div>
        </Card>

        <div className="flex min-w-0 flex-col gap-3">
          <div role="tablist" aria-label="Daily MIS" className="flex flex-wrap gap-1 border-b border-border">
            {TABS.map((x) => (
              <button
                key={x.key}
                role="tab"
                aria-selected={tab === x.key}
                onClick={() => setTab(x.key)}
                className={cn(
                  "-mb-px rounded-t-lg border px-4 py-2 text-sm font-medium",
                  tab === x.key ? "border-border border-b-bg bg-card text-primary" : "border-transparent text-fg-muted hover:text-fg",
                )}
              >
                {x.label}
              </button>
            ))}
          </div>

          {error && <p className="text-sm text-error">{error}</p>}
          {notice && <p className="text-sm text-success">{notice}</p>}

          {mis && tab === "meter" && (
            <MeterTab
              mis={mis}
              token={session.token}
              autoOpen={autoOpen}
              setAutoOpen={setAutoOpen}
              onBilled={(text) => {
                setNotice(text);
                setAutoOpen(false);
                load();
              }}
            />
          )}
          {mis && tab === "dip" && <DipTab mis={mis} token={session.token} />}
          {mis && tab === "sales" && <SalesTab mis={mis} />}
          {mis && tab === "receipts" && <ReceiptsTab mis={mis} />}
          {mis && tab === "purchase" && <PurchaseTab mis={mis} />}
          {mis && tab === "stock" && <StockTab mis={mis} />}
        </div>
      </div>
    </div>
  );
}

function Figure({ label, value, tone }: { label: string; value: string; tone?: "ok" | "warn" }) {
  return (
    <div>
      <p className="text-sm font-medium">{label}</p>
      <p
        className={cn(
          "mt-1 rounded-lg border border-border bg-bg-elevated px-3 py-2 text-right font-mono text-lg font-semibold",
          tone === "ok" && "text-success",
          tone === "warn" && "text-warning",
        )}
      >
        {value}
      </p>
    </div>
  );
}

function Table({ children }: { children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-sm">{children}</table>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-sm text-fg-muted">{text}</p>;
}

function MeterTab({
  mis,
  token,
  autoOpen,
  setAutoOpen,
  onBilled,
}: {
  mis: DailyMis;
  token: string;
  autoOpen: boolean;
  setAutoOpen: (open: boolean) => void;
  onBilled: (text: string) => void;
}) {
  const whole = mis.shift === null;
  return (
    <Card color="orange" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-medium">Total amount:</span>
        <span className="rounded-lg border border-border bg-bg-elevated px-3 py-1.5 font-mono font-semibold">{money(mis.totals.meter_amount)}</span>
        <span className="text-sm text-fg-muted">{litres(mis.totals.meter_litres)}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          <Link href="/pump-readings/new" className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-card-hover">
            <Fuel size={14} /> Meter Reading
          </Link>
          <Link href="/pump-readings/new" className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-card-hover">
            <Ruler size={14} /> Dip Reading
          </Link>
          <button
            onClick={() => setAutoOpen(!autoOpen)}
            disabled={!mis.auto_cash.allowed}
            title={mis.auto_cash.allowed ? undefined : "Only on the running business date, for the whole day or a shift with a start time"}
            className="flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          >
            <Banknote size={14} /> Auto Cash Sale
          </button>
        </div>
      </div>

      {autoOpen && <AutoCashPanel mis={mis} token={token} onBilled={onBilled} onClose={() => setAutoOpen(false)} />}

      {mis.meter.length === 0 ? (
        <Empty text="No pumps are set up. Add them in Settings → Pumps & nozzles." />
      ) : (
        <Table>
          <thead className="bg-card-hover">
            <tr>
              <th className={th}>Pump No</th>
              <th className={th}>Item</th>
              <th className={thr}>Meter start</th>
              <th className={thr}>Meter end</th>
              <th className={thr}>Quantity</th>
              <th className={thr}>Test</th>
              <th className={thr}>Sale qty</th>
              <th className={thr}>Rate</th>
              <th className={thr}>Amount</th>
              <th className={th}>{whole ? "Readings" : "Photo"}</th>
            </tr>
          </thead>
          <tbody>
            {mis.meter.map((r) => (
              <tr key={r.nozzle_id} className={cn("border-t border-border/60", r.readings === 0 && "text-fg-muted")}>
                <td className={cn(td, "min-w-36 whitespace-normal")}>
                  {r.pump_name}
                  <span className="text-xs text-fg-muted"> · N{r.nozzle_no}</span>
                </td>
                <td className={cn(td, "min-w-24 whitespace-normal")}>{r.item_name}</td>
                <td className={tdr}>{r.opening !== null ? meter(r.opening) : ""}</td>
                <td className={tdr}>{r.closing !== null ? meter(r.closing) : ""}</td>
                <td className={tdr}>{r.readings ? qty(r.litres + r.testing) : ""}</td>
                <td className={tdr}>{r.readings ? qty(r.testing) : ""}</td>
                <td className={cn(tdr, "font-semibold")}>{r.readings ? qty(r.litres) : <span className="font-sans text-warning">Not read</span>}</td>
                <td className={tdr}>{r.rate !== null ? qty(r.rate) : ""}</td>
                <td className={tdr}>{r.readings ? qty(r.amount) : ""}</td>
                <td className={td}>
                  {r.reading_id !== null && r.has_photo ? (
                    <MeterPhoto token={token} readingId={r.reading_id} caption={`${r.pump_name} · nozzle ${r.nozzle_no} · ${meter(r.closing ?? 0)}`} className="h-8 w-8" />
                  ) : whole && r.readings ? (
                    <span className="text-xs text-fg-muted">{r.readings} shift{r.readings === 1 ? "" : "s"}</span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      {mis.missing.length > 0 && (
        <p className="text-sm text-warning">
          Not read yet: {mis.missing.map((m) => `${m.shift}: ${m.nozzles.map((n) => `${n.pump_name} N${n.nozzle_no}`).join(", ")}`).join(" · ")}
        </p>
      )}

      {mis.fuels.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold">Meter against bills</h3>
          <Table>
            <thead className="bg-card-hover">
              <tr>
                <th className={th}>Fuel</th>
                <th className={thr}>Meter</th>
                <th className={thr}>Billed</th>
                <th className={thr}>Not billed</th>
              </tr>
            </thead>
            <tbody>
              {mis.fuels.map((f) => (
                <tr key={f.item_code} className="border-t border-border/60">
                  <td className={cn(td, "font-medium")}>{f.item_name}</td>
                  <td className={tdr}>
                    {litres(f.meter_litres)}
                    <span className="block text-xs text-fg-muted">{money(f.meter_amount)}</span>
                  </td>
                  <td className={tdr}>
                    {f.billed_litres !== null ? litres(f.billed_litres) : "—"}
                    {f.billed_amount !== null && <span className="block text-xs text-fg-muted">{money(f.billed_amount)}</span>}
                  </td>
                  <td className={cn(tdr, "font-semibold", (f.unbilled_litres ?? 0) < 0 && "text-error")}>
                    {f.unbilled_litres !== null ? litres(f.unbilled_litres) : "—"}
                    {f.unbilled_amount !== null && <span className="block text-xs font-normal text-fg-muted">{money(f.unbilled_amount)}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}

      {mis.auto_cash_sales.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold">Auto cash sales on this date</h3>
          <ul className="flex flex-col gap-1 text-sm">
            {mis.auto_cash_sales.map((a) => (
              <li key={a.bill_no} className={cn(a.status === "cancelled" && "text-fg-muted line-through")}>
                Bill {a.bill_number ?? a.bill_no} · {a.shift ?? "whole day"} · {a.item_name} {litres(a.litres)} · {money(a.amount)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

function AutoCashPanel({ mis, token, onBilled, onClose }: { mis: DailyMis; token: string; onBilled: (text: string) => void; onClose: () => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const plan = mis.auto_cash.plan;
  const lines = plan.flatMap((p) => p.fuels.map((f) => ({ ...f, shift: p.shift })));
  const blocked = plan.filter((p) => p.unread > 0 && p.fuels.length > 0);
  const total = lines.reduce((s, l) => s + l.amount, 0);

  async function run() {
    setSaving(true);
    setError(null);
    try {
      const { bills } = await api.autoCashSale(token, mis.business_date, mis.shift ?? "");
      onBilled(`Made ${bills.length} cash bill${bills.length === 1 ? "" : "s"}: ${bills.map((b) => `${b.bill_number ?? b.bill_no} (${money(b.amount)})`).join(", ")}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not make the bills");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-lg border border-primary/50 bg-primary/5 p-3 text-sm">
      <h3 className="mb-1 font-semibold">Auto Cash Sale</h3>
      <p className="mb-2 text-fg-muted">
        Makes a cash bill for each fuel the meters show but no bill covers, at today&apos;s rate. Stock and GST
        reports include them, and each can be cancelled like any bill.
      </p>
      {lines.length === 0 ? (
        <p>Nothing to bill: the bills already cover what the meters show.</p>
      ) : (
        <Table>
          <thead className="bg-card-hover">
            <tr>
              <th className={th}>Shift</th>
              <th className={th}>Fuel</th>
              <th className={thr}>Litres</th>
              <th className={thr}>Rate</th>
              <th className={thr}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={`${l.shift}|${l.item_code}`} className="border-t border-border/60">
                <td className={td}>{l.shift ?? "Whole day"}</td>
                <td className={td}>{l.item_name}</td>
                <td className={tdr}>{qty(l.litres)}</td>
                <td className={tdr}>{qty(l.rate)}</td>
                <td className={tdr}>{qty(l.amount)}</td>
              </tr>
            ))}
            <tr className="border-t border-border font-semibold">
              <td className={td} colSpan={4}>
                Total
              </td>
              <td className={tdr}>{qty(total)}</td>
            </tr>
          </tbody>
        </Table>
      )}
      {blocked.length > 0 && (
        <p className="mt-2 text-warning">
          Not every nozzle has been read for {blocked.map((b) => b.shift ?? "the day").join(", ")}. Take the missing readings first.
        </p>
      )}
      {error && <p className="mt-2 text-error">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button
          onClick={run}
          disabled={saving || lines.length === 0 || blocked.length > 0}
          className="rounded-lg bg-primary px-3 py-1.5 font-medium text-white disabled:opacity-50"
        >
          {saving ? "Making bills…" : `Make ${lines.length} cash bill${lines.length === 1 ? "" : "s"}`}
        </button>
        <button onClick={onClose} className="rounded-lg border border-border px-3 py-1.5">
          Cancel
        </button>
      </div>
    </div>
  );
}

function DipTab({ mis, token }: { mis: DailyMis; token: string }) {
  if (mis.tanks.length === 0) return <Empty text="No tanks are set up. Add them in Settings → Tanks & dip charts." />;
  return (
    <Card color="teal">
      <p className="mb-3 text-sm text-fg-muted">
        {mis.shift ? `Dips taken for ${mis.shift}.` : "Each tank's last dip of the day."} Book stock against dip is on the Stock tab.
      </p>
      <Table>
        <thead className="bg-card-hover">
          <tr>
            <th className={th}>Tank</th>
            <th className={th}>Item</th>
            <th className={th}>Shift</th>
            <th className={thr}>Dip (cm)</th>
            <th className={thr}>Stock (L)</th>
            <th className={thr}>Capacity</th>
            <th className={thr}>Room left</th>
            <th className={th}>By</th>
            <th className={th}>Photo</th>
          </tr>
        </thead>
        <tbody>
          {mis.tanks.map((t) => (
            <tr key={t.tank_code} className={cn("border-t border-border/60", t.litres === null && "text-fg-muted")}>
              <td className={cn(td, "font-medium")}>{t.tank_name}</td>
              <td className={td}>{t.item_name}</td>
              <td className={td}>{t.shift ?? ""}</td>
              <td className={tdr}>{t.dip_cm !== null ? qty(t.dip_cm) : ""}</td>
              <td className={cn(tdr, "font-semibold")}>{t.litres !== null ? qty(t.litres) : <span className="font-sans text-warning">Not dipped</span>}</td>
              <td className={tdr}>{t.capacity_litres !== null ? qty(t.capacity_litres) : ""}</td>
              <td className={tdr}>{t.ullage !== null ? qty(t.ullage) : ""}</td>
              <td className={td}>{t.entered_by_name ?? ""}</td>
              <td className={td}>
                {t.reading_id !== null && t.has_photo && (
                  <MeterPhoto token={token} kind="dip" readingId={t.reading_id} caption={`${t.tank_name} · ${t.shift}`} className="h-8 w-8" />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

function StockTab({ mis }: { mis: DailyMis }) {
  if (mis.stock.length === 0) return <Empty text="No stock movement for the fuels on this date." />;
  return (
    <Card color="emerald">
      <p className="mb-3 text-sm text-fg-muted">
        Book stock for the whole day against the dip: each tank&apos;s last dip of the day, added up for the fuel. A fuel
        shows a dip only when every one of its tanks was dipped. Dips never change book stock.
      </p>
      <Table>
        <thead className="bg-card-hover">
          <tr>
            <th className={th}>Item</th>
            <th className={thr}>Opening</th>
            <th className={thr}>Receipts</th>
            <th className={thr}>Sales</th>
            <th className={thr}>Book closing</th>
            <th className={thr}>Dip stock</th>
            <th className={thr}>Gain / loss</th>
          </tr>
        </thead>
        <tbody>
          {mis.stock.map((s) => (
            <tr key={s.item_code} className="border-t border-border/60">
              <td className={cn(td, "font-medium")}>{s.item_name}</td>
              <td className={tdr}>{qty(s.opening)}</td>
              <td className={tdr}>{qty(s.receipts)}</td>
              <td className={tdr}>{qty(s.sales)}</td>
              <td className={tdr}>{qty(s.book_closing)}</td>
              <td className={tdr}>{s.dip_stock !== null ? qty(s.dip_stock) : "—"}</td>
              <td className={cn(tdr, "font-semibold", s.variance !== null && (s.variance < 0 ? "text-error" : "text-success"))}>
                {s.variance !== null ? `${s.variance > 0 ? "+" : ""}${qty(s.variance)}` : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

function SalesTab({ mis }: { mis: DailyMis }) {
  if (!mis.sales.available) return <Empty text="Bills can't be split by shift until every reading shift has a start time. Choose Whole day." />;
  if (mis.sales.items.length === 0) return <Empty text="No bills." />;
  const total = mis.sales.items.reduce((s, i) => s + i.amount, 0);
  return (
    <Card color="violet" className="flex flex-col gap-4">
      <Table>
        <thead className="bg-card-hover">
          <tr>
            <th className={th}>Item</th>
            <th className={thr}>Quantity</th>
            <th className={thr}>Bills</th>
            <th className={thr}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {mis.sales.items.map((s) => (
            <tr key={s.item_code} className="border-t border-border/60">
              <td className={td}>{s.item_name}</td>
              <td className={tdr}>{qty(s.qty)}</td>
              <td className={tdr}>{s.bills}</td>
              <td className={tdr}>{qty(s.amount)}</td>
            </tr>
          ))}
          <tr className="border-t border-border font-semibold">
            <td className={td} colSpan={3}>
              Total
            </td>
            <td className={tdr}>{qty(total)}</td>
          </tr>
        </tbody>
      </Table>
      <Table>
        <thead className="bg-card-hover">
          <tr>
            <th className={th}>Payment</th>
            <th className={thr}>Bills</th>
            <th className={thr}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {mis.sales.payments.map((p) => (
            <tr key={p.payment_type} className="border-t border-border/60">
              <td className={td}>{paymentTypeLabel(p.payment_type).toUpperCase()}</td>
              <td className={tdr}>{p.bills}</td>
              <td className={tdr}>{qty(p.amount)}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

function ReceiptsTab({ mis }: { mis: DailyMis }) {
  if (mis.receipts.length === 0) return <Empty text="No receipts from credit customers on this date." />;
  return (
    <Card color="zinc">
      <Table>
        <thead className="bg-card-hover">
          <tr>
            <th className={th}>Receipt</th>
            <th className={th}>Customer</th>
            <th className={th}>Mode</th>
            <th className={th}>Cheque / ref</th>
            <th className={thr}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {mis.receipts.map((r) => (
            <tr key={r.rec_no} className="border-t border-border/60">
              <td className={td}>{r.rec_no}</td>
              <td className={td}>{r.customer_name ?? r.customer_code}</td>
              <td className={td}>{r.mode.toUpperCase()}</td>
              <td className={td}>{[r.cheque_no, r.bank_name].filter(Boolean).join(" · ")}</td>
              <td className={tdr}>{qty(r.amount)}</td>
            </tr>
          ))}
          <tr className="border-t border-border font-semibold">
            <td className={td} colSpan={4}>
              Total
            </td>
            <td className={tdr}>{qty(mis.receipts.reduce((s, r) => s + r.amount, 0))}</td>
          </tr>
        </tbody>
      </Table>
    </Card>
  );
}

function PurchaseTab({ mis }: { mis: DailyMis }) {
  if (mis.purchases.length === 0) return <Empty text="No purchases on this date." />;
  return (
    <Card color="zinc">
      <Table>
        <thead className="bg-card-hover">
          <tr>
            <th className={th}>Item</th>
            <th className={th}>Invoice</th>
            <th className={thr}>Quantity</th>
            <th className={thr}>Value</th>
          </tr>
        </thead>
        <tbody>
          {mis.purchases.map((p) => (
            <tr key={p.id} className="border-t border-border/60">
              <td className={td}>{p.item_name}</td>
              <td className={td}>{p.invoice_no ?? ""}</td>
              <td className={tdr}>{qty(p.qty)}</td>
              <td className={tdr}>{qty(p.value)}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}
