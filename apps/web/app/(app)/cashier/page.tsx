"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type PendingTransaction, type SettleResponse, type Tenant } from "@/lib/api";
import { useRequireSession } from "@/lib/useSession";
import { useLiveItems } from "@/lib/useLiveItems";
import { billSeriesName, shownBillNo } from "@/lib/billNumber";
import { Card } from "@/components/Card";
import { Combobox } from "@/components/ui/Combobox";
import { PaymentQrPanel } from "@/components/PaymentQrPanel";
import { printReferenceSlip } from "@/lib/printSlip";
import { BillPrintActions } from "@/components/BillPrintActions";
import { round2 } from "@/lib/upi";
import { PaperStatus } from "@/components/PaperStatus";

export default function CashierPage() {
  const session = useRequireSession(["super_admin", "owner", "operator"]);
  const [queue, setQueue] = useState<PendingTransaction[]>([]);
  const { items, refreshItems, priceChange, clearPriceChange } = useLiveItems(session?.token);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [extraItemCode, setExtraItemCode] = useState("");
  const [extraQty, setExtraQty] = useState("");
  const [extraLines, setExtraLines] = useState<{ item_code: string; qty: number }[]>([]);
  const [paymentType, setPaymentType] = useState("cash");
  // The total the cashier confirmed as received by UPI: adding an item needs a new check.
  const [upiConfirmedFor, setUpiConfirmedFor] = useState<number | null>(null);
  const [printOnSettle, setPrintOnSettle] = useState(false);
  const [invoice, setInvoice] = useState<SettleResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settling, setSettling] = useState(false);
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const tenantName = tenant?.name ?? "PetroPro";

  const refreshQueue = useCallback(() => {
    if (!session) return;
    api.listPendingTransactions(session.token).then(setQueue).catch(() => undefined);
  }, [session]);

  useEffect(() => {
    if (!session) return;
    api.getTenant(session.token).then(setTenant).catch(() => undefined);
    refreshQueue();
    const interval = setInterval(refreshQueue, 5000);
    return () => clearInterval(interval);
  }, [session, refreshQueue]);

  function printPendingSlip(tx: PendingTransaction) {
    const item = items.find((i) => i.code === tx.item_code);
    const qty = tx.qty ?? (tx.amount && item ? tx.amount / item.price_retail : 0);
    printReferenceSlip({
      tenantName,
      heading: "PENDING — awaiting payment, not a tax invoice",
      vehicleNo: tx.vehicle_no,
      lines: [{ itemName: item?.name ?? tx.item_code, qty, rate: item?.price_retail ?? 0 }],
      time: new Date(tx.created_at).toLocaleTimeString(),
      footer: "Present at cashier to pay and receive invoice",
    });
  }

  function addExtraLine() {
    if (!extraItemCode || !extraQty) return;
    setExtraLines((prev) => [...prev, { item_code: extraItemCode, qty: Number(extraQty) }]);
    setExtraQty("");
  }

  function selectPaymentType(next: string) {
    setPaymentType(next);
    setUpiConfirmedFor(null);
  }

  // Worked out as the server will bill it: the fuel, then each added item.
  const rateOf = (code: string) => items.find((i) => i.code === code)?.price_retail ?? 0;
  const selected = queue.find((tx) => tx.id === selectedId);
  const fuelAmount = selected ? (selected.qty ? round2(selected.qty * rateOf(selected.item_code)) : (selected.amount ?? 0)) : 0;
  const total = round2(extraLines.reduce((sum, l) => sum + round2(l.qty * rateOf(l.item_code)), fuelAmount));
  const upiConfirmed = total > 0 && upiConfirmedFor === total;

  function selectTransaction(tx: PendingTransaction) {
    setSelectedId(tx.id);
    // Items added for one customer mustn't carry over to the next one's bill.
    if (tx.id !== selectedId) setExtraLines([]);
    selectPaymentType(tx.payment_type ?? "cash");
  }

  async function handleSettle(print: boolean) {
    if (!session || selectedId === null) return;
    if (paymentType === "upi" && !upiConfirmed) return;
    setError(null);
    setSettling(true);
    try {
      const result = await api.settleBill(session.token, {
        pendingId: selectedId,
        paymentType,
        extraLines: extraLines.length > 0 ? extraLines : undefined,
        expectedTotal: total,
      });
      clearPriceChange();
      setInvoice(result);
      setPrintOnSettle(print);
      setSelectedId(null);
      setExtraLines([]);
      setUpiConfirmedFor(null);
      refreshQueue();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Settlement failed");
      void refreshItems(); // a refusal can mean a price changed
    } finally {
      setSettling(false);
    }
  }

  if (!session) return null;

  return (
    <div className="flex flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-4 py-8">
      <h1 className="mb-6 text-xl font-semibold text-primary">Cashier — Pending Queue</h1>
      <div className="mb-6 empty:hidden">
        <PaperStatus token={session.token} />
      </div>

      <ul className="mb-6 flex flex-col gap-2">
        {queue.length === 0 && <li className="text-sm text-fg-muted">No pending transactions.</li>}
        {queue.map((tx) => (
          <li key={tx.id} className="flex items-stretch gap-2">
            <button
              onClick={() => selectTransaction(tx)}
              className={`flex-1 rounded-lg border px-4 py-3 text-left text-sm transition-colors ${
                selectedId === tx.id
                  ? "border-primary bg-primary/10 "
                  : "border-border hover:bg-card-hover  "
              }`}
            >
              <span className="font-medium">{tx.vehicle_no}</span> — {tx.item_code} —{" "}
              {tx.qty ? `${tx.qty} L` : `₹${tx.amount}`}
              {tx.odometer ? ` — odo ${tx.odometer}` : ""}
              {tx.payment_type === "upi" && (
                <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">UPI at the pump</span>
              )}
            </button>
            <button
              onClick={() => printPendingSlip(tx)}
              title="Print a reference slip (not a tax invoice — this entry hasn't been paid yet)"
              className="shrink-0 rounded-lg border border-border px-3 text-sm text-fg-muted hover:bg-card-hover"
            >
              Print
            </button>
          </li>
        ))}
      </ul>

      {selectedId !== null && (
        <Card color="orange" className="mb-6">
          <h2 className="mb-3 font-medium">Add lubricants / accessories (optional)</h2>
          <div className="mb-3 flex gap-2">
            <Combobox
              options={items.map((item) => ({ value: item.code, label: item.name }))}
              value={extraItemCode}
              onChange={setExtraItemCode}
              placeholder="Select item"
              className="flex-1"
            />
            <input
              type="number"
              min="0"
              step="1"
              placeholder="Qty"
              className="w-20 rounded-lg border border-border px-3 py-2 text-sm  bg-bg-elevated"
              value={extraQty}
              onChange={(e) => setExtraQty(e.target.value)}
            />
            <button
              onClick={addExtraLine}
              className="rounded-lg border border-border px-3 py-2 text-sm "
            >
              Add
            </button>
          </div>
          {extraLines.length > 0 && (
            <ul className="mb-3 text-sm text-fg-muted dark:text-zinc-400">
              {extraLines.map((l, i) => (
                <li key={i}>
                  {l.qty} × {l.item_code}
                </li>
              ))}
            </ul>
          )}

          <label className="mb-1 block text-sm font-medium">Payment type</label>
          <select
            className="mb-4 w-full rounded-lg border border-border px-3 py-2 text-sm  bg-bg-elevated"
            value={paymentType}
            onChange={(e) => selectPaymentType(e.target.value)}
          >
            <option value="cash">Cash</option>
            <option value="upi">UPI</option>
            <option value="card">Card</option>
            <option value="credit">Credit</option>
          </select>

          {paymentType === "upi" && (
            <PaymentQrPanel
              tenant={tenant}
              amount={total}
              note={selected?.vehicle_no}
              shownAtPump={selected?.payment_type === "upi" ? fuelAmount : 0}
              confirmed={upiConfirmed}
              onConfirmChange={(received) => setUpiConfirmedFor(received ? total : null)}
            />
          )}

          {priceChange && <p role="status" className="mb-3 text-sm font-medium text-warning">{priceChange}</p>}
          {error && <p className="mb-3 text-sm text-error">{error}</p>}

          <p className="mb-3 text-sm font-medium">Total: ₹{total.toFixed(2)}</p>
          <div className="flex gap-2">
            <button
              onClick={() => handleSettle(false)}
              disabled={settling || (paymentType === "upi" && !upiConfirmed)}
              className="flex-1 rounded-lg border border-primary px-4 py-2 text-sm font-medium text-primary transition-colors hover:bg-primary/10 disabled:opacity-50"
            >
              Accept payment
            </button>
            <button
              onClick={() => handleSettle(true)}
              disabled={settling || (paymentType === "upi" && !upiConfirmed)}
              className="flex-1 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary/90 disabled:opacity-50"
            >
              {settling ? "Settling..." : "Accept payment & print bill"}
            </button>
          </div>
        </Card>
      )}

      {invoice && (
        <div className="rounded-2xl border border-success/40 bg-success/10 p-4 text-sm  ">
          <h2 className="mb-2 font-medium text-success ">
            {billSeriesName(invoice.bill.bill_series) ?? ""} Invoice #{shownBillNo(invoice.bill)}
          </h2>
          <ul className="mb-2">
            {invoice.lines.map((line) => (
              <li key={line.id}>
                {line.qty} × {line.item_code} = ₹{line.amount.toFixed(2)}
              </li>
            ))}
          </ul>
          <p>Sub total: ₹{invoice.bill.sub_total.toFixed(2)}</p>
          <p>Tax: ₹{invoice.bill.tax_total.toFixed(2)}</p>
          <p className="font-semibold">Grand total: ₹{invoice.bill.grand_total.toFixed(2)}</p>
          <p className="mt-2 italic">{invoice.amountInWords}</p>
          <BillPrintActions key={invoice.bill.bill_no} billNo={invoice.bill.bill_no} token={session.token} justFinalized autoPrint={printOnSettle} />
        </div>
      )}
      </div>
    </div>
  );
}
