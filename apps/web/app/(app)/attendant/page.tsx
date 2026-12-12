"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type Pump, type SettleResponse, type Tenant } from "@/lib/api";
import { useRequireSession } from "@/lib/useSession";
import { useLiveItems } from "@/lib/useLiveItems";
import { shownBillNo } from "@/lib/billNumber";
import { Card } from "@/components/Card";
import { Combobox } from "@/components/ui/Combobox";
import { PaymentQrPanel } from "@/components/PaymentQrPanel";
import { queueEntry, getQueuedEntries, flushQueue } from "@/lib/offlineQueue";
import { round2 } from "@/lib/upi";
import { printReferenceSlip } from "@/lib/printSlip";
import { BillPrintActions } from "@/components/BillPrintActions";

type Mode = "queue" | "settle";
type SettlePaymentType = "cash" | "upi" | "card";

const SETTLE_PAYMENT_LABELS: Record<SettlePaymentType, string> = {
  cash: "Cash",
  upi: "UPI",
  card: "Card",
};

interface LastEntry {
  vehicleNo: string;
  itemName: string;
  qty: number;
  rate: number;
  time: string;
  /** What the customer's UPI QR code asks for. 0 when they're paying at the counter. */
  upiAmount: number;
}

function printPumpSlip(entry: LastEntry, tenantName: string) {
  printReferenceSlip({
    tenantName,
    heading: "PUMP SLIP — not a tax invoice",
    vehicleNo: entry.vehicleNo,
    lines: [{ itemName: entry.itemName, qty: entry.qty, rate: entry.rate }],
    time: entry.time,
    footer: "Pay at cashier to receive invoice",
  });
}

export default function AttendantPage() {
  const session = useRequireSession(["super_admin", "owner", "field_operator"]);
  const { items, refreshItems, priceChange, clearPriceChange } = useLiveItems(session?.token, {
    onFirstLoad: (loaded) => {
      if (loaded.length > 0) setItemCode(loaded[0].code);
    },
    onFirstFailure: () => setMessage({ kind: "error", text: "Could not load items" }),
  });
  const [pumps, setPumps] = useState<Pump[]>([]);
  const [mode, setMode] = useState<Mode>("queue");
  const [settlePaymentType, setSettlePaymentType] = useState<SettlePaymentType>("cash");
  // The amount confirmed as received by UPI: changing the entry needs a new check.
  const [upiConfirmedFor, setUpiConfirmedFor] = useState<number | null>(null);
  // Send to cashier: the customer pays by UPI here at the pump, and the cashier confirms it.
  const [queueUpi, setQueueUpi] = useState(false);
  const [printOnSettle, setPrintOnSettle] = useState(false);
  const [vehicleNo, setVehicleNo] = useState("");
  const [pumpCode, setPumpCode] = useState("");
  const [itemCode, setItemCode] = useState("");
  // Amount and litres are two views of the same fill: what was typed, and in which box. The other
  // is worked out from the current rate.
  const [typed, setTyped] = useState("");
  const [enteredBy, setEnteredBy] = useState<"qty" | "amount">("amount");
  const [odometer, setOdometer] = useState("");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [lastEntry, setLastEntry] = useState<LastEntry | null>(null);
  const [settledInvoice, setSettledInvoice] = useState<SettleResponse | null>(null);
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const tenantName = tenant?.name ?? "PetroPro";
  const [submitting, setSubmitting] = useState(false);
  const [queuedCount, setQueuedCount] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const refreshQueuedCount = useCallback(() => {
    getQueuedEntries()
      .then((entries) => setQueuedCount(entries.length))
      .catch(() => undefined);
  }, []);

  const sync = useCallback(async () => {
    if (!session) return;
    setSyncing(true);
    try {
      await flushQueue(session.token);
    } finally {
      setSyncing(false);
      refreshQueuedCount();
    }
  }, [session, refreshQueuedCount]);

  useEffect(() => {
    if (!session) return;
    api.listPumps(session.token).then(setPumps).catch(() => undefined);
    api.getTenant(session.token).then(setTenant).catch(() => undefined);

    refreshQueuedCount();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing against the network, an external system
    sync();

    window.addEventListener("online", sync);
    const interval = setInterval(sync, 20_000);
    return () => {
      window.removeEventListener("online", sync);
      clearInterval(interval);
    };
  }, [session, sync, refreshQueuedCount]);

  function selectMode(next: Mode) {
    setMode(next);
    setMessage(null);
    setLastEntry(null);
    setSettledInvoice(null);
    setUpiConfirmedFor(null);
  }

  function selectSettlePaymentType(next: SettlePaymentType) {
    setSettlePaymentType(next);
    setUpiConfirmedFor(null);
  }

  const rateOf = (code: string) => items.find((i) => i.code === code)?.price_retail ?? 0;

  function fillFrom(by: "qty" | "amount", value: string) {
    setEnteredBy(by);
    setTyped(value);
  }

  const rate = rateOf(itemCode);
  const canConvert = rate > 0 && Number(typed) > 0;
  const qty = enteredBy === "qty" ? typed : canConvert ? (Number(typed) / rate).toFixed(3) : "";
  const amount = enteredBy === "amount" ? typed : canConvert ? (Number(typed) * rate).toFixed(2) : "";

  function clearEntry() {
    setVehicleNo("");
    setTyped("");
    setOdometer("");
    clearPriceChange();
    setUpiConfirmedFor(null);
  }

  // What the fill costs, and so what a UPI QR code asks for and the bill comes to.
  const payable = round2(enteredBy === "amount" ? Number(amount) : Number(qty) * rate);
  const upiConfirmed = payable > 0 && upiConfirmedFor === payable;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    const print = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "print";
    if (mode === "settle" && settlePaymentType === "upi" && !upiConfirmed) return;
    if (!(payable > 0)) {
      setMessage({ kind: "error", text: "Enter the amount or litres. If both are filled in, this item has no rate set." });
      return;
    }
    setMessage(null);
    setSettledInvoice(null);
    setSubmitting(true);

    const vehicle = vehicleNo.trim().toUpperCase();
    const qtyNum = qty ? Number(qty) : undefined;
    const odometerNum = odometer ? Number(odometer) : undefined;
    const item = items.find((i) => i.code === itemCode);

    if (mode === "settle") {
      try {
        const result = await api.createWalkInBill(session.token, {
          paymentType: settlePaymentType,
          vehicleNo: vehicle,
          pumpCode: pumpCode || undefined,
          expectedTotal: payable,
          lines: [
            {
              item_code: itemCode,
              qty: qtyNum ?? 0,
              // By rupees, or by UPI: the bill comes to exactly what was typed or paid.
              amount: enteredBy === "amount" || settlePaymentType === "upi" ? payable : undefined,
              odometer: odometerNum,
            },
          ],
        });
        setPrintOnSettle(print);
        setSettledInvoice(result);
        setMessage({ kind: "ok", text: `Bill #${shownBillNo(result.bill)} settled — ₹${result.bill.grand_total.toFixed(2)}` });
        clearEntry();
      } catch (err) {
        setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not settle bill — check connectivity and try again, or switch to “Send to cashier”" });
        void refreshItems(); // a refusal can mean a price changed
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const clientRef = crypto.randomUUID();
    const byAmount = enteredBy === "amount" || queueUpi;
    const entry = {
      vehicle_no: vehicle,
      item_code: itemCode,
      qty: byAmount ? undefined : qtyNum,
      amount: byAmount ? payable : undefined,
      odometer: odometerNum,
      pump_code: pumpCode || undefined,
      payment_type: queueUpi ? ("upi" as const) : undefined,
    };
    const newLastEntry: LastEntry | null =
      item && qtyNum
        ? {
            vehicleNo: entry.vehicle_no,
            itemName: item.name,
            qty: qtyNum,
            rate: item.price_retail,
            time: new Date().toLocaleTimeString(),
            upiAmount: queueUpi ? payable : 0,
          }
        : null;

    try {
      await api.createPendingTransaction(session.token, { ...entry, client_ref: clientRef });
      setMessage({ kind: "ok", text: `Sent to cashier queue: ${entry.vehicle_no}` });
      setLastEntry(newLastEntry);
      clearEntry();
    } catch (err) {
      if (err instanceof ApiError) {
        setMessage({ kind: "error", text: err.message });
      } else {
        // Network unreachable (offline) rather than a rejected request — queue it locally.
        await queueEntry({ ...entry, clientRef, queuedAt: new Date().toISOString() });
        setMessage({ kind: "ok", text: `Offline — queued for ${entry.vehicle_no}, will sync automatically` });
        setLastEntry(newLastEntry);
        clearEntry();
        refreshQueuedCount();
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (!session) return null;

  return (
    <div className="flex flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 py-8">
        <div className="mb-6 flex items-center justify-between">
          <h1 className="text-xl font-semibold text-primary">Attendant Entry</h1>
          {queuedCount > 0 && (
            <button
              onClick={sync}
              disabled={syncing}
              className="rounded-full border border-warning px-3 py-1 text-xs text-warning disabled:opacity-50 "
            >
              {syncing ? "Syncing..." : `${queuedCount} queued — sync now`}
            </button>
          )}
        </div>

        <div className="mb-4 flex gap-1 rounded-lg border border-border p-1">
          <button
            type="button"
            onClick={() => selectMode("queue")}
            className={`flex-1 rounded-md py-2 text-sm font-medium transition-colors ${
              mode === "queue" ? "bg-primary text-white" : "text-fg-muted hover:bg-card-hover"
            }`}
          >
            Send to cashier
          </button>
          <button
            type="button"
            onClick={() => selectMode("settle")}
            className={`flex-1 rounded-md py-2 text-sm font-medium transition-colors ${
              mode === "settle" ? "bg-primary text-white" : "text-fg-muted hover:bg-card-hover"
            }`}
          >
            Settle now
          </button>
        </div>

        <Card color="orange" as="form" onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div>
            <label className="mb-1 block text-sm font-medium">Vehicle number</label>
            <input
              className="w-full rounded-lg border border-border px-3 py-2 text-sm uppercase  bg-bg-elevated"
              value={vehicleNo}
              onChange={(e) => setVehicleNo(e.target.value)}
              placeholder="KA01AB1234"
              required
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium">Pump (optional)</label>
            <Combobox
              options={pumps.filter((p) => p.active !== 0).map((p) => ({ value: p.code, label: p.name }))}
              value={pumpCode}
              onChange={setPumpCode}
              placeholder="Select pump..."
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium">Fuel / item</label>
            <Combobox
              options={items.map((item) => ({ value: item.code, label: item.name }))}
              value={itemCode}
              onChange={setItemCode}
              placeholder="Type to search items..."
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="fill-amount" className="mb-1 block text-sm font-medium">Amount (₹)</label>
              <input
                id="fill-amount"
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                className="w-full rounded-lg border border-border px-3 py-2 text-sm bg-bg-elevated"
                value={amount}
                onChange={(e) => fillFrom("amount", e.target.value)}
                required
              />
            </div>
            <div>
              <label htmlFor="fill-qty" className="mb-1 block text-sm font-medium">or Litres</label>
              <input
                id="fill-qty"
                type="number"
                inputMode="decimal"
                step="0.001"
                min="0"
                className="w-full rounded-lg border border-border px-3 py-2 text-sm bg-bg-elevated"
                value={qty}
                onChange={(e) => fillFrom("qty", e.target.value)}
                required
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium">Odometer (optional)</label>
            <input
              type="number"
              min="0"
              className="w-full rounded-lg border border-border px-3 py-2 text-sm  bg-bg-elevated"
              value={odometer}
              onChange={(e) => setOdometer(e.target.value)}
            />
          </div>

          {mode === "queue" && (
            <div>
              <label className="mb-1 block text-sm font-medium">Payment</label>
              <div className="flex gap-1 rounded-lg border border-border p-1">
                {[false, true].map((upi) => (
                  <button
                    key={String(upi)}
                    type="button"
                    aria-pressed={queueUpi === upi}
                    onClick={() => setQueueUpi(upi)}
                    className={`flex-1 rounded-md py-2 text-sm font-medium transition-colors ${
                      queueUpi === upi ? "bg-primary text-white" : "text-fg-muted hover:bg-card-hover"
                    }`}
                  >
                    {upi ? "UPI here" : "At the counter"}
                  </button>
                ))}
              </div>
              {queueUpi && (
                <div className="mt-2">
                  <PaymentQrPanel tenant={tenant} amount={payable} note={vehicleNo} />
                  <p className="text-xs text-fg-muted">The cashier checks that the money arrived, then makes the bill.</p>
                </div>
              )}
            </div>
          )}

          {mode === "settle" && (
            <div>
              <label className="mb-1 block text-sm font-medium">Payment</label>
              <div className="flex gap-1 rounded-lg border border-border p-1">
                {(["cash", "upi", "card"] as SettlePaymentType[]).map((type) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => selectSettlePaymentType(type)}
                    className={`flex-1 rounded-md py-2 text-sm font-medium transition-colors ${
                      settlePaymentType === type ? "bg-primary text-white" : "text-fg-muted hover:bg-card-hover"
                    }`}
                  >
                    {SETTLE_PAYMENT_LABELS[type]}
                  </button>
                ))}
              </div>
              <p className="mt-1 text-xs text-fg-muted">
                Credit sales aren&apos;t available here — use the cashier/billing screen for those.
              </p>
              {settlePaymentType === "upi" && (
                <PaymentQrPanel
                  tenant={tenant}
                  amount={payable}
                  note={vehicleNo}
                  confirmed={upiConfirmed}
                  onConfirmChange={(received) => setUpiConfirmedFor(received ? payable : null)}
                />
              )}
            </div>
          )}

          {priceChange && <p role="status" className="text-sm font-medium text-warning">{priceChange}</p>}
          {message && (
            <div className={`text-sm ${message.kind === "ok" ? "text-success" : "text-error"}`}>
              <p>{message.text}</p>
              {message.kind === "ok" && mode === "queue" && lastEntry && lastEntry.upiAmount > 0 && !(payable > 0) && (
                <div className="mt-2 text-fg">
                  <p className="mb-1">If {lastEntry.vehicleNo} hasn&apos;t paid yet, the QR code is still here:</p>
                  <PaymentQrPanel tenant={tenant} amount={lastEntry.upiAmount} note={lastEntry.vehicleNo} />
                </div>
              )}
              {message.kind === "ok" && mode === "queue" && lastEntry && (
                <button
                  type="button"
                  onClick={() => printPumpSlip(lastEntry, tenantName)}
                  className="mt-2 rounded-lg border border-success px-3 py-1.5 text-sm text-success"
                >
                  Print pump slip
                </button>
              )}
              {message.kind === "ok" && mode === "settle" && settledInvoice && (
                <BillPrintActions key={settledInvoice.bill.bill_no} billNo={settledInvoice.bill.bill_no} token={session.token} justFinalized autoPrint={printOnSettle} />
              )}
            </div>
          )}

          <div className="flex gap-2">
            {mode === "settle" && (
              <button
                type="submit"
                value="save"
                disabled={submitting || (settlePaymentType === "upi" && !upiConfirmed)}
                className="flex-1 rounded-lg border border-primary px-4 py-2 text-sm font-medium text-primary transition-colors hover:bg-primary/10 disabled:opacity-50"
              >
                Settle
              </button>
            )}
            <button
              type="submit"
              value={mode === "settle" ? "print" : "send"}
              disabled={submitting || (mode === "settle" && settlePaymentType === "upi" && !upiConfirmed)}
              className="flex-1 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary/90 disabled:opacity-50"
            >
              {submitting ? "Sending..." : mode === "settle" ? "Settle & print" : "Send to cashier"}
            </button>
          </div>
        </Card>
      </div>
    </div>
  );
}
