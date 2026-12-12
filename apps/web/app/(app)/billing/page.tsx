"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import {
  api,
  ApiError,
  type Bill,
  type Customer,
  type DailyCreditStatus,
  type Item,
  type Order,
  type OrderLine,
  type Pump,
  type SettleResponse,
  type Tenant,
  type Vehicle,
} from "@/lib/api";
import { vehicleKey } from "@/lib/vehicles";
import { saleTypeLabel } from "@/lib/saleTypes";
import { billSeriesName, shownBillNo } from "@/lib/billNumber";
import { useRequireSession } from "@/lib/useSession";
import { useLiveItems } from "@/lib/useLiveItems";
import { BillPrintActions } from "@/components/BillPrintActions";
import { PaperStatus } from "@/components/PaperStatus";
import { Card } from "@/components/Card";
import { SectionLabel } from "@/components/SectionLabel";
import { Combobox } from "@/components/ui/Combobox";
import { PaymentQrPanel } from "@/components/PaymentQrPanel";
import { SendInvoiceButton } from "@/components/SendInvoiceButton";
import { deleteDraft, listDrafts, saveDraft, type BillingDraft, type BillingDraftLine } from "@/lib/billingDrafts";
import { round2 } from "@/lib/upi";
import { queueBill, getQueuedBills, flushBillQueue, protectOfflineStorage, removeQueuedBill, type QueuedBill } from "@/lib/offlineQueue";

type PaymentType = "cash" | "daily_credit" | "upi" | "card" | "credit";

/** The Sale Type buttons. Daily Credit isn't one: it's a sub type picked under Cash. */
type MainSaleType = "cash" | "credit" | "card" | "upi";

const PAYMENT_TYPE_LABELS: Record<MainSaleType, string> = {
  cash: "Cash",
  upi: "UPI",
  card: "Card",
  credit: "Credit",
};

/** Credit and Daily Credit bills go on a customer's account, so they need a customer. */
const isAccountSale = (type: PaymentType) => type === "credit" || type === "daily_credit";
/** The customers each takes: Daily Creditors only on Daily Credit, never on Credit. */
const categoryFor = (type: PaymentType) => (type === "daily_credit" ? "daily" : "credit");
/** Which Sale Type button is lit: Daily Credit sits under Cash. */
const mainTypeOf = (type: PaymentType): MainSaleType => (type === "daily_credit" ? "cash" : type);

const QTY_DECIMALS = 3;

/** What's still to be served on a purchase-order line (0 for an unknown line). */
function pendingQty(line: OrderLine | undefined): number {
  if (!line) return 0;
  return Math.max(Number((line.qty_ordered - line.qty_served).toFixed(QTY_DECIMALS)), 0);
}

export default function BillingPage() {
  const session = useRequireSession(["super_admin", "owner", "operator"]);
  const [printOnSave, setPrintOnSave] = useState(false);
  const { items, refreshItems, priceChange, clearPriceChange } = useLiveItems(session?.token, {
    onFirstLoad: (loaded) => {
      if (loaded.length > 0) setLineItemCode(loaded[0].code);
    },
  });
  const [customers, setCustomers] = useState<Customer[]>([]);
  // The vehicle box asks the server as you type — the vehicle master (100,000+ numbers) is far
  // too big to load. `vehicleLookedUpFor` is the number the on-file answer belongs to.
  const [vehicleMatches, setVehicleMatches] = useState<Vehicle[]>([]);
  const [vehicleOnFileFor, setVehicleOnFileFor] = useState<{ typed: string; match: Vehicle | null; similar: Vehicle[] }>({
    typed: "",
    match: null,
    similar: [],
  });
  const vehicleLookupSeq = useRef(0);
  const [pumps, setPumps] = useState<Pump[]>([]);
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [paymentType, setPaymentType] = useState<PaymentType>("cash");
  // The total the cashier confirmed as received by UPI: a change to the bill needs a new check.
  const [upiConfirmedFor, setUpiConfirmedFor] = useState<number | null>(null);
  const [customerCode, setCustomerCode] = useState("");
  const [customerInfo, setCustomerInfo] = useState<Customer | null>(null);
  const [vehicleNo, setVehicleNo] = useState("");
  const [pumpCode, setPumpCode] = useState("");
  const [orderNo, setOrderNo] = useState("");
  const [lineItemCode, setLineItemCode] = useState("");
  const lineItemCodeRef = useRef<HTMLInputElement>(null);
  const [lineQty, setLineQty] = useState("");
  const [lineAmount, setLineAmount] = useState("");
  // Whether the line was entered by rupees rather than quantity.
  const [lineByAmount, setLineByAmount] = useState(false);
  const [lineTrackMileage, setLineTrackMileage] = useState(false);
  const [lineOdoOpening, setLineOdoOpening] = useState("");
  const [lineOdoClosing, setLineOdoClosing] = useState("");
  const [pendingOrders, setPendingOrders] = useState<Order[]>([]);
  // The customer purchase order this bill is drawing on (picked from pendingOrders), if any.
  const [selectedOrderNo, setSelectedOrderNo] = useState<number | null>(null);
  const [storedLines, setLines] = useState<BillingDraftLine[]>([]);
  // A line typed in rupees stays that many rupees if its price changes before the bill is saved.
  const lines = storedLines.map((l) => {
    const rate = items.find((i) => i.code === l.item_code)?.price_retail ?? 0;
    return l.amount !== undefined && rate > 0 ? { ...l, qty: Number((l.amount / rate).toFixed(QTY_DECIMALS)) } : l;
  });
  const [invoice, setInvoice] = useState<SettleResponse | null>(null);
  // Snapshot of who the bill was for, captured before resetForm() clears customerCode/
  // customerInfo — SendInvoiceButton (WhatsApp Invoice Module) needs it after the form resets.
  const [invoiceCustomer, setInvoiceCustomer] = useState<Customer | null>(null);
  // undefined = still resolving (or nothing looked up yet), null = resolved: no customer on this
  // bill. Distinguishing the two matters for SendInvoiceButton below — it shouldn't mount with a
  // stale/empty customerPhone while the async lookup for a *known* customer_code is in flight.
  const [lookupCustomer, setLookupCustomer] = useState<Customer | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [queuedNotice, setQueuedNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [lookupBillNo, setLookupBillNo] = useState("");
  const [lookupResult, setLookupResult] = useState<SettleResponse | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  // When the number typed is printed on more than one bill (Cash and Credit, or another year).
  const [lookupMatches, setLookupMatches] = useState<Bill[]>([]);
  const [cancelling, setCancelling] = useState(false);
  // Moving the looked-up bill between Cash and Daily Credit.
  const [moveCustomer, setMoveCustomer] = useState("");
  const [moving, setMoving] = useState(false);
  const [moveMessage, setMoveMessage] = useState<string | null>(null);

  const [recentBills, setRecentBills] = useState<Bill[]>([]);
  const [drafts, setDrafts] = useState<BillingDraft[]>([]);

  const [businessDate, setBusinessDate] = useState<string | null>(null);

  const [offlineModeAllowed, setOfflineModeAllowed] = useState(false);
  // A Daily Creditor's position for this bill: owed, limit, open bills (services/dailyCredit.ts).
  const [dailyStatus, setDailyStatus] = useState<DailyCreditStatus | null>(null);
  const [queuedBills, setQueuedBills] = useState<QueuedBill[]>([]);
  const waitingBills = queuedBills.filter((b) => b.rejected === undefined);
  const rejectedBills = queuedBills.filter((b) => b.rejected !== undefined);
  // The reference this bill was last sent with. A dropped connection can hide a bill that did save,
  // so sending the same bill again, now or from the offline queue, must carry the same reference.
  const lastAttempt = useRef<{ bill: string; clientRef: string } | null>(null);
  const [syncingBills, setSyncingBills] = useState(false);

  // Full-screen mode for tablets: hides the app menu and top bar (CSS keyed off
  // html[data-full-screen], see globals.css) and, where the browser allows it, also asks for real
  // browser full screen so the address bar goes too. Browsers without element full screen (iPhone
  // Safari) still get the menu-less layout.
  const [fullScreen, setFullScreen] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    if (fullScreen) root.dataset.fullScreen = "";
    else delete root.dataset.fullScreen;
    return () => {
      delete root.dataset.fullScreen;
    };
  }, [fullScreen]);

  useEffect(() => {
    // Leaving browser full screen another way (Esc, Android back) also brings the menu back.
    function onFullscreenChange() {
      if (!document.fullscreenElement) setFullScreen(false);
    }
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      // Navigating away from Billing shouldn't leave the browser stuck in full screen.
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => undefined);
    };
  }, []);

  function toggleFullScreen() {
    if (!fullScreen) {
      setFullScreen(true);
      document.documentElement.requestFullscreen?.().catch(() => undefined);
    } else {
      setFullScreen(false);
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => undefined);
    }
  }

  const refreshQueuedBills = useCallback(() => {
    getQueuedBills()
      .then(setQueuedBills)
      .catch(() => undefined);
  }, []);

  const syncQueuedBills = useCallback(async () => {
    if (!session) return;
    setSyncingBills(true);
    try {
      await flushBillQueue(session.token);
    } finally {
      setSyncingBills(false);
      refreshQueuedBills();
      refreshRecentBills();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, refreshQueuedBills]);

  useEffect(() => {
    if (!session) return;
    api.listCustomers(session.token).then(setCustomers).catch(() => undefined);
    api.listPumps(session.token).then(setPumps).catch(() => undefined);
    api.getTenant(session.token).then(setTenant).catch(() => undefined);
    api
      .getSettings(session.token)
      .then((s) => {
        setOfflineModeAllowed(s.OFFLINEMODE === "YES");
        if (s.OFFLINEMODE === "YES") void protectOfflineStorage();
      })
      .catch(() => undefined);
    refreshBusinessDate();
    refreshRecentBills();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- bridging from localStorage, an external system
    setDrafts(listDrafts());

    refreshQueuedBills();
    syncQueuedBills();
    window.addEventListener("online", syncQueuedBills);
    const interval = setInterval(syncQueuedBills, 20_000);
    return () => {
      window.removeEventListener("online", syncQueuedBills);
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  function refreshBusinessDate() {
    if (!session) return;
    api.getBusinessDate(session.token).then((r) => setBusinessDate(r.date)).catch(() => undefined);
  }

  function refreshRecentBills() {
    if (!session) return;
    api
      .getRecentBills(session.token, 10)
      .then((bills) => setRecentBills(bills.filter((b) => b.status !== "cancelled").slice(0, 5)))
      .catch(() => undefined);
  }

  // Credit bills require a known customer — look theirs up (due/credit-limit) as soon as the
  // code matches one on file, mirroring BILLEN.BAK's "Credit Limit: Rs. X" on-screen display.
  // Daily Credit bills the same, with Daily Creditors only.
  useEffect(() => {
    const known =
      session && isAccountSale(paymentType) && customerCode
        ? customers.find((c) => c.code.toUpperCase() === customerCode.trim().toUpperCase())
        : undefined;

    if (!known || !session) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- resetting derived UI state (not credit / no match yet), not a subscription
      setCustomerInfo(null);
      setPendingOrders([]);
      setSelectedOrderNo(null);
      return;
    }
    api.getCustomer(session.token, known.code).then(setCustomerInfo).catch(() => setCustomerInfo(null));
    if (paymentType !== "credit") {
      // Purchase orders are credit-only.
      setPendingOrders([]);
      setSelectedOrderNo(null);
      return;
    }
    api
      .listCustomerOrders(session.token, known.code)
      .then(setPendingOrders)
      .catch(() => setPendingOrders([]));
  }, [session, paymentType, customerCode, customers]);

  // As the vehicle number is typed (after a short pause): the box's suggestions — a Credit
  // customer's own vehicles once one is chosen — whose vehicle it is, and "Did you mean" for a
  // number not on file. Vehicle entered first fills in its owner as the Credit customer, and a
  // Credit customer with just one vehicle gets it filled in.
  const creditCustomerCode = isAccountSale(paymentType) ? customerCode.trim().toUpperCase() : "";
  const knownCreditCustomer = creditCustomerCode && customers.some((c) => c.code === creditCustomerCode) ? creditCustomerCode : "";
  useEffect(() => {
    if (!session) return;
    const seq = ++vehicleLookupSeq.current;
    const typed = vehicleNo.trim();
    const timer = setTimeout(async () => {
      try {
        const [found, lookup] = await Promise.all([
          api.searchVehicles(session.token, { q: typed, customerCode: knownCreditCustomer || undefined, limit: 50 }),
          vehicleKey(typed).length >= 2
            ? api.lookupVehicle(session.token, typed)
            : Promise.resolve({ match: null, similar: [] as Vehicle[] }),
        ]);
        if (seq !== vehicleLookupSeq.current) return;
        setVehicleMatches(found.vehicles);
        setVehicleOnFileFor({ typed, match: lookup.match, similar: lookup.similar });
        if (
          lookup.match?.customer_code &&
          isAccountSale(paymentType) &&
          !customerCode.trim() &&
          ownerFits(lookup.match.customer_code, paymentType)
        ) {
          setCustomerCode(lookup.match.customer_code);
        }
        if (!typed && knownCreditCustomer && found.total === 1) setVehicleNo(found.vehicles[0].vehicle_no);
      } catch {
        // Offline or a hiccup: the box just offers nothing this time.
      }
    }, 200);
    return () => clearTimeout(timer);
    // Re-runs on what's typed and the chosen customer; the rest is read as it is when the answer lands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, vehicleNo, knownCreditCustomer]);

  /** Whether this customer may be billed on this sale type: Daily Creditors on Daily Credit only. */
  function ownerFits(code: string, type: PaymentType): boolean {
    const customer = customers.find((c) => c.code === code);
    return (customer?.customer_category ?? "credit") === categoryFor(type);
  }

  function selectPaymentType(next: PaymentType) {
    const previous = paymentType;
    setPaymentType(next);
    setUpiConfirmedFor(null);
    if (next !== "credit") {
      setOrderNo("");
      // Purchase orders are credit-only, so their lines go with the credit sale type.
      dropOrderLines();
    }
    if (!isAccountSale(next) || next !== previous) {
      // Credit customers and Daily Creditors never mix, so the customer goes with the sale type.
      setCustomerCode("");
      setCustomerInfo(null);
      setDailyStatus(null);
    }
    if (isAccountSale(next) && (next !== previous || !customerCode.trim())) {
      // Vehicle entered before choosing Credit or Daily Credit: its owner becomes the customer.
      const owner = vehicleOnFileFor.typed === vehicleNo.trim() ? vehicleOnFileFor.match?.customer_code : undefined;
      if (owner && ownerFits(owner, next)) setCustomerCode(owner);
    }
  }

  // A purchase order belongs to one customer — changing the customer code takes its lines off the bill.
  function handleCustomerChange(code: string) {
    setCustomerCode(code);
    if (selectedOrderNo !== null) dropOrderLines();
  }

  function handleVehicleChange(value: string) {
    setVehicleNo(value);
  }

  function rateFor(itemCode: string): number {
    return items.find((i) => i.code === itemCode)?.price_retail ?? 0;
  }

  // Amount and Qty are two views of the same line — editing either recalculates the other from
  // the selected item's rate, so a cashier can enter "₹500 of petrol" just as easily as a litre count.
  function handleQtyChange(value: string) {
    setLineQty(value);
    setLineByAmount(false);
    const rate = rateFor(lineItemCode);
    setLineAmount(rate > 0 && value ? (Number(value) * rate).toFixed(2) : "");
  }

  function handleAmountChange(value: string) {
    setLineAmount(value);
    setLineByAmount(value !== "");
    const rate = rateFor(lineItemCode);
    setLineQty(rate > 0 && value ? (Number(value) / rate).toFixed(QTY_DECIMALS) : "");
  }

  function handleItemChange(code: string) {
    setLineItemCode(code);
    const rate = rateFor(code);
    if (lineQty) {
      setLineByAmount(false);
      setLineAmount(rate > 0 ? (Number(lineQty) * rate).toFixed(2) : "");
    } else if (lineAmount) {
      setLineQty(rate > 0 ? (Number(lineAmount) / rate).toFixed(QTY_DECIMALS) : "");
    }
    setLineTrackMileage(false);
    setLineOdoOpening("");
    setLineOdoClosing("");
  }

  function orderLineFor(line: OrderLine): BillingDraftLine {
    return { item_code: line.item_code, qty: pendingQty(line), orderLineId: line.id };
  }

  // Picking a purchase order brings its still-pending items onto the bill, each tagged with its
  // order line so the server draws the quantity off the order. Lines already on the bill that
  // aren't from an order stay only if this order allows extra items.
  function applyOrder(order: Order) {
    const otherLines = lines.filter((l) => l.orderLineId === undefined);
    if (otherLines.length > 0 && !order.allow_extra_items) {
      if (
        !window.confirm(
          `PO #${order.order_no} allows only its own items. Remove the ${otherLines.length} other line(s) already on this bill?`,
        )
      )
        return;
    }
    const orderLines = order.lines.filter((l) => pendingQty(l) > 0).map(orderLineFor);
    setLines([...orderLines, ...(order.allow_extra_items ? otherLines : [])]);
    setSelectedOrderNo(order.order_no);
    if (!vehicleNo && order.vehicle_no) setVehicleNo(order.vehicle_no);
    // The free-text order number is what prints on the invoice, so it carries the PO number.
    if (!orderNo || orderNo === String(selectedOrderNo)) setOrderNo(String(order.order_no));
  }

  function dropOrderLines() {
    setLines((prev) => prev.filter((l) => l.orderLineId === undefined));
    if (selectedOrderNo !== null && orderNo === String(selectedOrderNo)) setOrderNo("");
    setSelectedOrderNo(null);
  }

  // Brings back an order line the biller removed from this bill.
  function addBackOrderLine(line: OrderLine) {
    setLines((prev) => [...prev, orderLineFor(line)]);
  }

  // Serving part of an order line today (e.g. 60 of 100 L): the biller edits the line's qty.
  function setLineQtyAt(index: number, value: string) {
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, qty: Number(value) || 0 } : l)));
  }

  function addLine() {
    if (strictOrder) return;
    if (!lineItemCode || !lineQty || Number(lineQty) <= 0) return;
    if (lineTrackMileage) {
      if (lines.some((l) => l.odometerOpening !== undefined)) return;
      if (!lineOdoOpening || !lineOdoClosing || Number(lineOdoClosing) <= Number(lineOdoOpening)) return;
    }
    setLines((prev) => [
      ...prev,
      {
        item_code: lineItemCode,
        qty: Number(lineQty),
        ...(lineByAmount ? { amount: Number(lineAmount) } : {}),
        ...(lineTrackMileage
          ? { odometerOpening: Number(lineOdoOpening), odometerClosing: Number(lineOdoClosing) }
          : {}),
      },
    ]);
    resetEntryRow();
    // Ready for the next line: cursor back on Item Code with the last code selected, so typing
    // the next code replaces it.
    lineItemCodeRef.current?.focus();
    lineItemCodeRef.current?.select();
  }

  // Enter in Qty or Amount adds the line, so a bill can be keyed in without the mouse.
  function addLineOnEnter(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    addLine();
  }

  function removeLine(index: number) {
    setLines((prev) => prev.filter((_, i) => i !== index));
  }

  function resetForm() {
    lastAttempt.current = null;
    clearPriceChange();
    setLines([]);
    setPaymentType("cash");
    setCustomerCode("");
    setCustomerInfo(null);
    setVehicleNo("");
    setOrderNo("");
    setUpiConfirmedFor(null);
    setPendingOrders([]);
    setSelectedOrderNo(null);
  }

  function resetEntryRow() {
    setLineQty("");
    setLineAmount("");
    setLineByAmount(false);
    setLineTrackMileage(false);
    setLineOdoOpening("");
    setLineOdoClosing("");
  }

  function handleCancelEntry() {
    const hasWork = lines.length > 0 || vehicleNo || customerCode || orderNo || lineQty || lineAmount;
    if (!hasWork) return;
    if (!window.confirm("Discard this bill and start over? Any added lines will be lost.")) return;
    resetForm();
    resetEntryRow();
    setError(null);
  }

  // A line entered by rupees is billed at exactly that on a UPI sale, so the QR code asks for the
  // amount the cashier typed and not a few paise off it.
  const exactAmount = (l: BillingDraftLine) => (paymentType === "upi" && l.orderLineId === undefined ? l.amount : undefined);
  const lineAmountOf = (l: BillingDraftLine) => exactAmount(l) ?? round2(rateFor(l.item_code) * l.qty);
  const grandTotal = round2(lines.reduce((sum, l) => sum + lineAmountOf(l), 0));
  const upiConfirmed = grandTotal > 0 && upiConfirmedFor === grandTotal;

  // A Daily Creditor's position for this bill, checked again by the server when it's saved.
  // Asked again as the bill's total changes.
  const dailyCustomerCode =
    paymentType === "daily_credit"
      ? customers.find((c) => c.code === customerCode.trim().toUpperCase() && c.customer_category === "daily")?.code ?? ""
      : "";
  const dailyAmount = Math.round(grandTotal * 100) / 100;
  useEffect(() => {
    if (!session || !dailyCustomerCode) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- resetting derived UI state when there's no Daily Creditor
      setDailyStatus(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      api
        .getDailyCreditStatus(session.token, dailyCustomerCode, dailyAmount)
        .then((status) => current && setDailyStatus(status))
        .catch(() => current && setDailyStatus(null));
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [session, dailyCustomerCode, dailyAmount]);
  const selectedOrder =
    paymentType === "credit" ? pendingOrders.find((o) => o.order_no === selectedOrderNo) : undefined;
  // A purchase order the customer placed without "allow other items": only its own lines can be billed.
  const strictOrder = selectedOrder !== undefined && !selectedOrder.allow_extra_items;
  const orderLineById = new Map((selectedOrder?.lines ?? []).map((l) => [l.id, l]));
  // Total of each order line already on this bill, to catch serving more than is pending.
  const billedPerOrderLine = new Map<number, number>();
  for (const l of lines) {
    if (l.orderLineId !== undefined) billedPerOrderLine.set(l.orderLineId, (billedPerOrderLine.get(l.orderLineId) ?? 0) + l.qty);
  }
  const overServedLineIds = new Set(
    [...billedPerOrderLine].filter(([id, qty]) => qty > pendingQty(orderLineById.get(id)) + 1e-9).map(([id]) => id),
  );
  // Order lines the biller took off this bill, offered back in the Purchase Orders card.
  const removedOrderLines = (selectedOrder?.lines ?? []).filter(
    (l) => pendingQty(l) > 0 && !lines.some((bl) => bl.orderLineId === l.id),
  );
  const canSubmit =
    lines.length > 0 &&
    lines.every((l) => l.qty > 0) &&
    overServedLineIds.size === 0 &&
    (!strictOrder || lines.every((l) => l.orderLineId !== undefined)) &&
    (paymentType !== "credit" || (customerCode.trim().length > 0 && vehicleNo.trim().length > 0)) &&
    (paymentType !== "daily_credit" || (dailyStatus !== null && !dailyStatus.blocked)) &&
    (paymentType !== "upi" || upiConfirmed);
  const selectedItemName = items.find((i) => i.code === lineItemCode)?.name ?? "";
  const customerNameFor = (code: string) => customers.find((c) => c.code === code)?.name ?? "";
  const vehicleOptions = vehicleMatches.map((v) => ({
    value: v.vehicle_no,
    label: v.customer_code ? `${v.vehicle_no} — ${v.customer_code} ${customerNameFor(v.customer_code)}` : v.vehicle_no,
  }));
  // Only an answer for the number now in the box counts; until it arrives nothing is claimed.
  const vehicleLookedUp = vehicleKey(vehicleNo).length >= 2 && vehicleOnFileFor.typed === vehicleNo.trim();
  const vehicleOnFile = vehicleLookedUp ? vehicleOnFileFor.match : null;
  const vehicleSuggestions = vehicleLookedUp ? vehicleOnFileFor.similar : [];
  const selectedItemTracksMileage = items.find((i) => i.code === lineItemCode)?.track_mileage === 1;
  // Legacy MAGE only ever tracked one odometer pair per bill (one tank, one fill) — so once a
  // line carries mileage, the option is withdrawn for every other line in this sale.
  const mileageLineIndex = lines.findIndex((l) => l.odometerOpening !== undefined);
  const hasMileageLine = mileageLineIndex !== -1;
  const mileageLine = hasMileageLine ? lines[mileageLineIndex] : undefined;
  const mileageLineItemName = mileageLine ? items.find((i) => i.code === mileageLine.item_code)?.name ?? mileageLine.item_code : "";
  async function submitBill(autoPrint: boolean) {
    if (!session || !canSubmit) return;
    setError(null);
    setQueuedNotice(null);
    setSubmitting(true);

    const billLines = lines.map((l) => ({
      item_code: l.item_code,
      qty: l.qty,
      amount: exactAmount(l),
      odometer: l.odometerClosing,
      odometerOpening: l.odometerOpening,
      orderLineId: l.orderLineId,
    }));

    const bill = {
      paymentType,
      customerCode: isAccountSale(paymentType) ? customerCode : undefined,
      vehicleNo: vehicleNo || undefined,
      orderNo: paymentType === "credit" && orderNo ? orderNo : undefined,
      fulfillOrderNo: selectedOrder?.order_no,
      pumpCode: pumpCode || undefined,
      lines: billLines,
    };
    const content = JSON.stringify(bill);
    if (lastAttempt.current?.bill !== content) lastAttempt.current = { bill: content, clientRef: crypto.randomUUID() };
    const { clientRef } = lastAttempt.current;

    try {
      const result = await api.createWalkInBill(session.token, { ...bill, clientRef, expectedTotal: grandTotal });
      setInvoice(result);
      setPrintOnSave(autoPrint);
      setInvoiceCustomer(isAccountSale(paymentType) ? customerInfo : null);
      resetForm();
      refreshRecentBills();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        void refreshItems(); // a refusal can mean a price changed
      } else if (offlineModeAllowed) {
        // Network unreachable (server rejected nothing — never got there) rather than a
        // validation failure, and the admin has allowed offline billing — queue it locally.
        // The rate goes with it: the customer pays what's on screen now, whatever it is by the sync.
        const soldLines = billLines.map((l) => ({ ...l, rate: rateFor(l.item_code) || undefined }));
        await queueBill({ ...bill, lines: soldLines, clientRef, queuedAt: new Date().toISOString() });
        setQueuedNotice("Offline — bill queued, will sync automatically once back online.");
        resetForm();
        refreshQueuedBills();
      } else {
        setError("Bill creation failed — check connectivity and try again");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function retryRejectedBill(bill: QueuedBill) {
    await queueBill({ ...bill, rejected: undefined });
    await syncQueuedBills();
  }

  async function discardRejectedBill(bill: QueuedBill) {
    if (!window.confirm("Discard this bill? It was never saved, so only do this if it's billed another way.")) return;
    await removeQueuedBill(bill.clientRef);
    refreshQueuedBills();
  }

  function handleSaveDraft() {
    if (lines.length === 0) return;
    saveDraft({ paymentType, customerCode, vehicleNo, orderNo, fulfillOrderNo: selectedOrder?.order_no, pumpCode, lines });
    setDrafts(listDrafts());
    resetForm();
  }

  function handleResumeDraft(draft: BillingDraft) {
    setPaymentType(draft.paymentType);
    setCustomerCode(draft.customerCode);
    setVehicleNo(draft.vehicleNo);
    setOrderNo(draft.orderNo);
    setSelectedOrderNo(draft.fulfillOrderNo ?? null);
    setPumpCode(draft.pumpCode);
    setLines(draft.lines);
    setUpiConfirmedFor(null);
    deleteDraft(draft.id);
    setDrafts(listDrafts());
  }

  function handleDeleteDraft(id: string) {
    deleteDraft(id);
    setDrafts(listDrafts());
  }

  // Loads one bill by its internal id, plus its customer for SendInvoiceButton (WhatsApp Invoice
  // Module), which needs the phone/name the bill doesn't carry. No customer resolves at once (null);
  // a real customer_code resolves once the fetch completes.
  async function loadLookup(billNo: number) {
    if (!session) return;
    setLookupMatches([]);
    setLookupCustomer(undefined);
    const result = await api.getBill(session.token, billNo);
    setLookupResult(result);
    if (result.bill.customer_code) {
      api
        .getCustomer(session.token, result.bill.customer_code)
        .then(setLookupCustomer)
        .catch(() => setLookupCustomer(null));
    } else {
      setLookupCustomer(null);
    }
  }

  // Looks a bill up by the number printed on it. Cash and Credit bills (and each financial year)
  // are numbered separately, so a number can lead to more than one bill — then the cashier picks.
  async function handleLookup() {
    if (!session || !lookupBillNo) return;
    setLookupError(null);
    setLookupResult(null);
    setMoveMessage(null);
    setLookupMatches([]);
    try {
      const matches = await api.findBillsByNumber(session.token, Number(lookupBillNo));
      if (matches.length === 0) setLookupError(`No bill numbered ${lookupBillNo}`);
      else if (matches.length === 1) await loadLookup(matches[0].bill_no);
      else setLookupMatches(matches);
    } catch (err) {
      setLookupError(err instanceof ApiError ? err.message : "Bill not found");
    }
  }

  async function handleMove(to: "daily_credit" | "cash") {
    if (!session || !lookupResult) return;
    setMoving(true);
    setLookupError(null);
    setMoveMessage(null);
    try {
      const bill = await api.moveBillSaleType(session.token, lookupResult.bill.bill_no, to, to === "daily_credit" ? moveCustomer : undefined);
      await loadLookup(bill.bill_no);
      setMoveCustomer("");
      setMoveMessage(
        to === "daily_credit" ? `Moved to Daily Credit under ${bill.customer_code}. It still prints as a Cash bill.` : "Moved back to Cash.",
      );
      refreshRecentBills();
    } catch (err) {
      setLookupError(err instanceof ApiError ? err.message : "Couldn't move the bill");
    } finally {
      setMoving(false);
    }
  }

  async function handleCancel() {
    if (!session || !lookupResult) return;
    setCancelling(true);
    try {
      await api.cancelBill(session.token, lookupResult.bill.bill_no);
      await loadLookup(lookupResult.bill.bill_no);
      refreshRecentBills();
    } catch (err) {
      setLookupError(err instanceof ApiError ? err.message : "Cancel failed");
    } finally {
      setCancelling(false);
    }
  }

  if (!session) return null;
  const canCancel = session.role === "super_admin" || session.role === "owner";
  // A cashier moves bills of the open business day only; the owner and super admin any day's.
  const canMoveLookup =
    !!lookupResult &&
    lookupResult.bill.status !== "cancelled" &&
    (canCancel || (businessDate !== null && lookupResult.bill.bill_date.slice(0, 10) === businessDate));

  return (
    <div className="flex flex-1 flex-col">
      <div className={`mx-auto flex w-full flex-1 flex-col gap-6 px-4 ${fullScreen ? "py-2" : "max-w-6xl py-8"}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold text-primary">Just Billing</h1>
          <div className="flex items-center gap-3">
            {businessDate && (
              <span className="rounded-lg border border-border bg-bg-elevated px-3 py-1.5 text-sm">
                Billing date: <span className="font-medium">{businessDate}</span>
              </span>
            )}
            {waitingBills.length > 0 && (
              <button
                onClick={syncQueuedBills}
                disabled={syncingBills}
                className="rounded-full border border-warning px-3 py-1 text-xs text-warning disabled:opacity-50"
              >
                {syncingBills ? "Syncing..." : `${waitingBills.length} bill(s) queued — sync now`}
              </button>
            )}
            <button
              onClick={toggleFullScreen}
              aria-label={fullScreen ? "Exit full screen" : "Full screen"}
              title={fullScreen ? "Exit full screen and show the menu again" : "Full screen — hide the menu so Billing fills the screen"}
              className="rounded-lg border border-border p-2 text-fg-muted hover:bg-card-hover hover:text-fg"
            >
              {fullScreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
          </div>
        </div>

        {rejectedBills.length > 0 && (
          <div role="alert" className="rounded-lg border border-error/50 bg-error/10 p-3 text-sm">
            <p className="mb-2 font-medium text-error">
              {rejectedBills.length}{" "}
              bill(s) made offline couldn&apos;t be saved. Fix the reason and try again.
            </p>
            <ul className="flex flex-col gap-2">
              {rejectedBills.map((b) => (
                <li key={b.clientRef} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {new Date(b.queuedAt).toLocaleString()} · {saleTypeLabel(b.paymentType)}
                    {b.customerCode && ` · ${b.customerCode}`}
                    {b.vehicleNo && ` · ${b.vehicleNo}`} ·{" "}
                    {b.lines.map((l) => `${l.qty} × ${l.item_code}${l.rate ? ` at ₹${l.rate.toFixed(2)}` : ""}`).join(", ")}
                    <span className="block text-error">{b.rejected}</span>
                  </span>
                  <span className="flex gap-3">
                    <button onClick={() => retryRejectedBill(b)} disabled={syncingBills} className="text-primary underline disabled:opacity-50">
                      Try again
                    </button>
                    <button onClick={() => discardRejectedBill(b)} disabled={syncingBills} className="text-error underline disabled:opacity-50">
                      Discard
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Continuous dot-matrix paper only: whether the next bill's heading is loaded. */}
        <PaperStatus token={session.token} />

        <DraftsQueueTable drafts={drafts} items={items} onResume={handleResumeDraft} onDelete={handleDeleteDraft} />

        {/* Master: bill header — fields shown depend on the payment type chosen */}
        <Card color="orange" className="flex flex-col gap-4">
          <div>
            <SectionLabel>Sale Type</SectionLabel>
            <div className="flex gap-1 rounded-lg border border-border p-1 ">
              {(["cash", "credit", "card", "upi"] as MainSaleType[]).map((type) => (
                <button
                  key={type}
                  onClick={() => {
                    if (mainTypeOf(paymentType) !== type) selectPaymentType(type);
                  }}
                  className={`flex-1 rounded-md py-1.5 text-sm font-medium transition-colors ${
                    mainTypeOf(paymentType) === type
                      ? "bg-primary text-white"
                      : "text-fg-muted hover:bg-card-hover dark:text-zinc-400 "
                  }`}
                >
                  {PAYMENT_TYPE_LABELS[type]}
                </button>
              ))}
            </div>

            {mainTypeOf(paymentType) === "cash" && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                <span className="text-xs font-medium text-fg-muted">Cash type</span>
                <div className="flex gap-1 rounded-lg border border-border p-0.5">
                  {(["cash", "daily_credit"] as PaymentType[]).map((type) => (
                    <button
                      key={type}
                      onClick={() => selectPaymentType(type)}
                      className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                        paymentType === type ? "bg-primary text-white" : "text-fg-muted hover:bg-card-hover"
                      }`}
                    >
                      {type === "cash" ? "Cash" : "Daily Credit"}
                    </button>
                  ))}
                </div>
                {paymentType === "daily_credit" && (
                  <span className="text-xs text-fg-muted">
                    Prints as a Cash bill with a Cash number; tracked on the Daily Creditor&apos;s account
                  </span>
                )}
              </div>
            )}

            {paymentType === "upi" && (
              <PaymentQrPanel
                tenant={tenant}
                amount={grandTotal}
                note={vehicleNo}
                confirmed={upiConfirmed}
                onConfirmChange={(received) => setUpiConfirmedFor(received ? grandTotal : null)}
              />
            )}
          </div>

          <div>
            <SectionLabel>Vehicle Details</SectionLabel>
            <div className="flex flex-wrap gap-2">
              <div className="flex-1">
                <Combobox
                  options={vehicleOptions}
                  value={vehicleNo}
                  onChange={handleVehicleChange}
                  normalize={vehicleKey}
                  placeholder="Vehicle no."
                  aria-label="Vehicle no."
                  className="uppercase"
                />
              </div>
              {isAccountSale(paymentType) && (
                <div className="flex-1">
                  <Combobox
                    options={customers
                      .filter((c) => (c.customer_category ?? "credit") === categoryFor(paymentType))
                      .map((c) => ({ value: c.code, label: `${c.code} — ${c.name}` }))}
                    value={customerCode}
                    onChange={handleCustomerChange}
                    placeholder={paymentType === "daily_credit" ? "Daily Creditor code" : "Customer code"}
                    aria-label={paymentType === "daily_credit" ? "Daily Creditor code" : "Customer code"}
                    className="uppercase"
                  />
                </div>
              )}
            </div>

            {vehicleNo.trim() && vehicleOnFile?.customer_code && (
              <p className="mt-2 text-sm text-fg-muted">
                {vehicleOnFile.vehicle_no} belongs to{" "}
                <span className="font-medium text-fg">
                  {vehicleOnFile.customer_code} {customerNameFor(vehicleOnFile.customer_code)}
                </span>
                {isAccountSale(paymentType) &&
                  customerCode.trim() &&
                  customerCode.trim().toUpperCase() !== vehicleOnFile.customer_code && (
                    <span className="text-warning"> — not the customer on this bill</span>
                  )}
              </p>
            )}
            {vehicleLookedUp && !vehicleOnFile && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                {vehicleSuggestions.length > 0 ? (
                  <>
                    <span className="text-warning">Not on file. Did you mean</span>
                    {vehicleSuggestions.map((v) => (
                      <button
                        key={v.vehicle_no}
                        onClick={() => handleVehicleChange(v.vehicle_no)}
                        className="rounded-lg border border-border px-2 py-0.5 font-mono hover:bg-card-hover"
                      >
                        {v.vehicle_no}
                        {v.customer_code ? ` (${v.customer_code})` : ""}
                      </button>
                    ))}
                  </>
                ) : (
                  <span className="text-fg-muted">
                    New vehicle {vehicleKey(vehicleNo)} — it will be added to the vehicle master
                    {isAccountSale(paymentType) && customerCode.trim() ? ` under ${customerCode.trim().toUpperCase()}` : ""}.
                  </span>
                )}
              </div>
            )}

            {paymentType === "credit" && (
              <div className="mt-2">
                <input
                  placeholder="Order number (optional)"
                  className="w-full rounded-lg border border-border px-3 py-2 text-sm bg-bg-elevated"
                  value={orderNo}
                  onChange={(e) => setOrderNo(e.target.value)}
                />
              </div>
            )}

            {paymentType === "credit" && customerInfo && (
              <div className="mt-3 rounded-lg bg-card-hover px-3 py-2 text-sm bg-bg-elevated">
                <span className="font-medium">{customerInfo.name}</span> — due ₹
                {customerInfo.due_amount.toFixed(2)} · credit limit{" "}
                <span
                  className={
                    customerInfo.credit_limit > 0 && customerInfo.due_amount + grandTotal > customerInfo.credit_limit
                      ? "font-medium text-error"
                      : ""
                  }
                >
                  ₹{customerInfo.credit_limit.toFixed(2)}
                </span>
              </div>
            )}

            {paymentType === "daily_credit" && customerCode.trim() && !dailyCustomerCode && (
              <p className="mt-2 text-sm text-warning">
                {customerCode.trim().toUpperCase()}{" "}
                isn&apos;t a Daily Creditor. Mark them as one in Customers first.
              </p>
            )}
            {paymentType === "daily_credit" && dailyStatus && (
              <div className="mt-3 rounded-lg bg-bg-elevated px-3 py-2 text-sm">
                <span className="font-medium">{dailyStatus.name}</span> — owes ₹{dailyStatus.due_amount.toFixed(2)}
                {dailyStatus.limit > 0 && <> · limit ₹{dailyStatus.limit.toFixed(2)}</>}
                {dailyStatus.open_bills > 0 && (
                  <span className="block text-xs text-fg-muted">
                    {dailyStatus.open_bills} open bill{dailyStatus.open_bills === 1 ? "" : "s"}
                    {dailyStatus.oldest_open &&
                      `; oldest #${dailyStatus.oldest_open.bill_number ?? dailyStatus.oldest_open.bill_no} of ${dailyStatus.oldest_open.date} (₹${dailyStatus.oldest_open.balance.toFixed(2)} due)`}
                  </span>
                )}
                {dailyStatus.blocked && <span className="block font-medium text-error">{dailyStatus.blocked}</span>}
              </div>
            )}
          </div>

          <div>
            <SectionLabel>Pump Details</SectionLabel>
            <Combobox
              options={pumps.filter((p) => p.active !== 0).map((p) => ({ value: p.code, label: p.name }))}
              value={pumpCode}
              onChange={setPumpCode}
              placeholder="Pump (optional)"
            />
          </div>
        </Card>

        {/* Credit sales only — the customer's open purchase orders (placed from the customer
            portal). Picking one loads its pending items onto the bill below. */}
        {paymentType === "credit" && pendingOrders.length > 0 && (
          <Card color="orange" className="overflow-x-auto">
            <SectionLabel>Purchase Orders</SectionLabel>
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-border text-fg-muted">
                  <th className="py-1 pr-3 font-normal">PO #</th>
                  <th className="py-1 pr-3 font-normal">Placed</th>
                  <th className="py-1 pr-3 font-normal">Vehicle</th>
                  <th className="py-1 pr-3 font-normal">Pending items</th>
                  <th className="py-1 pr-3 font-normal">Other items</th>
                  <th className="py-1 pr-3" />
                </tr>
              </thead>
              <tbody>
                {pendingOrders.map((order) => {
                  const selected = selectedOrder?.order_no === order.order_no;
                  const pendingLines = order.lines.filter((l) => pendingQty(l) > 0);
                  return (
                    <tr key={order.order_no} className={`border-b border-border ${selected ? "bg-primary/10" : ""}`}>
                      <td className="py-1.5 pr-3 font-mono">#{order.order_no}</td>
                      <td className="py-1.5 pr-3 text-fg-muted">{order.created_at.slice(0, 10)}</td>
                      <td className="py-1.5 pr-3">{order.vehicle_no ?? "—"}</td>
                      <td className="py-1.5 pr-3">
                        {pendingLines
                          .map((l) => `${items.find((i) => i.code === l.item_code)?.name ?? l.item_code} × ${pendingQty(l)}`)
                          .join(", ")}
                      </td>
                      <td className="py-1.5 pr-3">{order.allow_extra_items ? "Allowed" : "Not allowed"}</td>
                      <td className="py-1.5 pr-3 text-right">
                        {selected ? (
                          <button onClick={dropOrderLines} className="whitespace-nowrap text-error hover:underline">
                            Stop using
                          </button>
                        ) : (
                          <button
                            onClick={() => applyOrder(order)}
                            className="whitespace-nowrap font-medium text-primary hover:underline"
                          >
                            Bill this order
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {removedOrderLines.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                <span className="text-fg-muted">Not on this bill:</span>
                {removedOrderLines.map((l) => (
                  <button
                    key={l.id}
                    onClick={() => addBackOrderLine(l)}
                    className="rounded-lg border border-border px-2 py-1 hover:bg-card-hover"
                  >
                    + {items.find((i) => i.code === l.item_code)?.name ?? l.item_code} × {pendingQty(l)}
                  </button>
                ))}
              </div>
            )}
          </Card>
        )}

        {/* Detail: line items */}
        <Card color="orange" className="overflow-x-auto">
          <table className="w-full min-w-[640px] table-fixed text-left text-sm">
            <colgroup>
              <col className="w-[15%]" />
              <col className="w-[29%]" />
              <col className="w-[13%]" />
              <col className="w-[12%]" />
              <col className="w-[15%]" />
              <col className="w-[16%]" />
            </colgroup>
            <thead>
              <tr className="border-b border-border ">
                <th className="py-2 pr-4">Item Code</th>
                <th className="py-2 pr-4">Item Name</th>
                <th className="py-2 pr-4">Qty</th>
                <th className="py-2 pr-4">Rate</th>
                <th className="py-2 pr-4">Amount</th>
                <th className="py-2 pr-4" />
              </tr>
            </thead>
            <tbody>
              {lines.map((line, i) => {
                const item = items.find((it) => it.code === line.item_code);
                const rate = rateFor(line.item_code);
                return (
                  <tr key={i} className="border-b border-border ">
                    <td className="truncate py-2 pr-4 font-mono text-fg">{line.item_code}</td>
                    <td className="py-2 pr-4 font-medium text-fg">
                      {item?.name ?? "—"}
                      {line.odometerOpening !== undefined && line.odometerClosing !== undefined && (
                        <div className="text-xs font-normal text-fg-muted">
                          {line.odometerOpening} → {line.odometerClosing} km
                          {line.qty > 0 &&
                            ` · ${((line.odometerClosing - line.odometerOpening) / line.qty).toFixed(2)} km/l`}
                        </div>
                      )}
                      {line.orderLineId !== undefined && (
                        <div className="text-xs font-normal text-fg-muted">
                          From PO #{selectedOrder?.order_no ?? "?"} · {pendingQty(orderLineById.get(line.orderLineId))} pending
                        </div>
                      )}
                      {line.orderLineId !== undefined && overServedLineIds.has(line.orderLineId) && (
                        <div className="text-xs font-normal text-error">More than is pending on the order</div>
                      )}
                    </td>
                    <td className="py-2 pr-4">
                      {line.orderLineId !== undefined ? (
                        <input
                          // Uncontrolled so typing "12." isn't reformatted mid-entry.
                          key={`${line.orderLineId}-${i}`}
                          type="number"
                          min="0"
                          max={pendingQty(orderLineById.get(line.orderLineId))}
                          step="0.001"
                          aria-label={`Qty of ${item?.name ?? line.item_code}`}
                          title="Serving less than the order today? Change the quantity."
                          className="w-20 rounded-lg border border-border bg-bg-elevated px-2 py-1 text-sm"
                          defaultValue={line.qty}
                          onChange={(e) => setLineQtyAt(i, e.target.value)}
                        />
                      ) : (
                        line.qty
                      )}
                    </td>
                    <td className="py-2 pr-4">₹{rate.toFixed(2)}</td>
                    <td className="py-2 pr-4">₹{lineAmountOf(line).toFixed(2)}</td>
                    <td className="py-2 pr-4">
                      <button onClick={() => removeLine(i)} className="text-error hover:underline">
                        Remove
                      </button>
                    </td>
                  </tr>
                );
              })}
              <tr>
                <td className="py-2 pr-4">
                  <Combobox
                    ref={lineItemCodeRef}
                    options={items.map((item) => ({ value: item.code, label: item.name }))}
                    value={lineItemCode}
                    onChange={handleItemChange}
                    className="w-full"
                    placeholder="Code..."
                    disabled={strictOrder}
                  />
                </td>
                <td className="truncate py-2 pr-4 font-medium text-fg">
                  {selectedItemName || <span className="font-normal text-fg-muted">—</span>}
                </td>
                <td className="py-2 pr-4">
                  <input
                    type="number"
                    min="0"
                    step="0.001"
                    placeholder="Qty"
                    className="w-20 rounded-lg border border-border px-2 py-1.5 text-sm  bg-bg-elevated"
                    value={lineQty}
                    onChange={(e) => handleQtyChange(e.target.value)}
                    onKeyDown={addLineOnEnter}
                    disabled={strictOrder}
                  />
                </td>
                <td className="py-2 pr-4 text-fg-muted">₹{rateFor(lineItemCode).toFixed(2)}</td>
                <td className="py-2 pr-4">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Amount"
                    title="Enter an amount to auto-calculate quantity from the rate"
                    className="w-24 rounded-lg border border-border px-2 py-1.5 text-sm bg-bg-elevated"
                    value={lineAmount}
                    onChange={(e) => handleAmountChange(e.target.value)}
                    onKeyDown={addLineOnEnter}
                    disabled={strictOrder}
                  />
                </td>
                <td className="py-2 pr-4">
                  <div className="flex gap-1">
                    <button
                      onClick={addLine}
                      disabled={strictOrder}
                      className="rounded-lg border border-border px-3 py-1 text-sm disabled:opacity-50"
                    >
                      Add
                    </button>
                    <button
                      onClick={resetEntryRow}
                      title="Clear the qty/amount you've typed for this line"
                      className="rounded-lg px-2 py-1 text-sm text-fg-muted hover:bg-card-hover"
                    >
                      Reset
                    </button>
                  </div>
                </td>
              </tr>
              {strictOrder && (
                <tr>
                  <td colSpan={6} className="pb-2 pr-4 text-xs text-fg-muted">
                    PO #{selectedOrder.order_no}{" "}
                    allows only its own items — the customer didn&apos;t allow other items
                    on this order.
                  </td>
                </tr>
              )}
            </tbody>
            {lines.length > 0 && (
              <tfoot>
                <tr className="border-t-2 border-border font-semibold ">
                  <td className="py-2 pr-4" colSpan={4}>
                    Grand total
                  </td>
                  <td className="py-2 pr-4" colSpan={2}>
                    ₹{grandTotal.toFixed(2)}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>

          {error && <p className="mt-3 text-sm text-error">{error}</p>}
          {priceChange && <p role="status" className="mt-3 text-sm font-medium text-warning">{priceChange}</p>}
          {queuedNotice && waitingBills.length > 0 && <p className="mt-3 text-sm text-warning">{queuedNotice}</p>}

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              onClick={() => submitBill(false)}
              disabled={submitting || !canSubmit}
              className="flex-1 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary/90 disabled:opacity-50"
            >
              {submitting ? "Saving..." : "Save"}
            </button>
            <button
              onClick={() => submitBill(true)}
              disabled={submitting || !canSubmit}
              className="flex-1 rounded-lg bg-primary/90 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary disabled:opacity-50"
            >
              {submitting ? "Saving..." : "Save and Print"}
            </button>
            <button
              onClick={handleSaveDraft}
              disabled={lines.length === 0}
              title="Set this bill aside and start a fresh one — resume it later from the drafts queue above"
              className="rounded-lg border border-border px-4 py-2 text-sm font-medium disabled:opacity-50"
            >
              Save as draft
            </button>
            <button
              onClick={handleCancelEntry}
              title="Discard everything entered so far and start over"
              className="rounded-lg border border-error px-4 py-2 text-sm font-medium text-error"
            >
              Cancel
            </button>
          </div>
        </Card>

        {/* Below Item Add: mileage capture for a tank-fill line. Legacy MAGE only ever tracked
            one odometer pair per bill, so this is capped to a single mileage line per sale. */}
        {(selectedItemTracksMileage || hasMileageLine) && (
          <Card color="orange">
            <SectionLabel>Mileage Check</SectionLabel>
            {hasMileageLine && mileageLine ? (
              <p className="text-sm text-fg-muted">
                Mileage recorded for this sale — <span className="font-medium text-fg">{mileageLineItemName}</span>{" "}
                {mileageLine.odometerOpening} → {mileageLine.odometerClosing} km. Only one mileage entry is allowed
                per sale.
              </p>
            ) : (
              <>
                <label className="mb-2 flex items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    checked={lineTrackMileage}
                    onChange={(e) => setLineTrackMileage(e.target.checked)}
                  />
                  Record mileage for this fill ({selectedItemName})
                </label>
                {lineTrackMileage && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="number"
                      min="0"
                      step="0.1"
                      placeholder="Opening km"
                      className="w-32 rounded-lg border border-border px-2 py-1.5 text-sm bg-bg-elevated"
                      value={lineOdoOpening}
                      onChange={(e) => setLineOdoOpening(e.target.value)}
                    />
                    <input
                      type="number"
                      min="0"
                      step="0.1"
                      placeholder="Closing km"
                      className="w-32 rounded-lg border border-border px-2 py-1.5 text-sm bg-bg-elevated"
                      value={lineOdoClosing}
                      onChange={(e) => setLineOdoClosing(e.target.value)}
                    />
                    {lineOdoOpening && lineOdoClosing && Number(lineOdoClosing) > Number(lineOdoOpening) && (
                      <span className="text-sm text-fg-muted">
                        Mileage:{" "}
                        {lineQty
                          ? ((Number(lineOdoClosing) - Number(lineOdoOpening)) / Number(lineQty)).toFixed(2)
                          : "—"}{" "}
                        km/l
                      </span>
                    )}
                    {lineOdoOpening && lineOdoClosing && Number(lineOdoClosing) <= Number(lineOdoOpening) && (
                      <span className="text-sm text-error">Closing km must be greater than opening km</span>
                    )}
                  </div>
                )}
              </>
            )}
          </Card>
        )}

        {invoice && (
          <div className="rounded-2xl border border-success/40 bg-success/10 p-4 text-sm  ">
            <h2 className="mb-2 font-medium text-success ">
              {billSeriesName(invoice.bill.bill_series) ?? ""} Invoice #{shownBillNo(invoice.bill)}
            </h2>
            <p className="font-semibold">Grand total: ₹{invoice.bill.grand_total.toFixed(2)}</p>
            <p className="mt-1 italic">{invoice.amountInWords}</p>
            <BillPrintActions key={invoice.bill.bill_no} billNo={invoice.bill.bill_no} token={session.token} justFinalized autoPrint={printOnSave} />
            <SendInvoiceButton
              key={invoice.bill.bill_no}
              token={session.token}
              billNo={invoice.bill.bill_no}
              shownBillNo={shownBillNo(invoice.bill)}
              amount={invoice.bill.grand_total}
              tenantName={tenant?.name ?? "PetroPro"}
              customerCode={invoiceCustomer?.code}
              customerName={invoiceCustomer?.name}
              customerPhone={invoiceCustomer?.phone}
              className="mt-3 ml-2"
            />
          </div>
        )}

        <Card color="orange">
          <h2 className="mb-4 text-lg font-semibold">Look up / cancel a bill</h2>
          <div className="mb-4 flex gap-2">
            <input
              type="number"
              placeholder="Bill number"
              className="flex-1 rounded-lg border border-border px-3 py-2 text-sm  bg-bg-elevated"
              value={lookupBillNo}
              onChange={(e) => setLookupBillNo(e.target.value)}
            />
            <button onClick={handleLookup} className="rounded-lg border border-border px-4 py-2 text-sm ">
              Look up
            </button>
          </div>

          {lookupError && <p className="mb-3 text-sm text-error">{lookupError}</p>}
          {lookupMatches.length > 1 && (
            <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-fg-muted">More than one bill has that number:</span>
              {lookupMatches.map((b) => (
                <button
                  key={b.bill_no}
                  onClick={() => void loadLookup(b.bill_no).catch(() => setLookupError("Bill not found"))}
                  className="rounded-lg border border-border px-3 py-1 hover:bg-card-hover"
                >
                  {billSeriesName(b.bill_series) ?? "Bill"} #{shownBillNo(b)} · {b.bill_date.slice(0, 10)} · ₹
                  {b.grand_total.toFixed(2)}
                </button>
              ))}
            </div>
          )}

          {lookupResult && (
            <div className="rounded-2xl border border-border p-4 text-sm ">
              <p>
                Status: <span className="font-medium">{lookupResult.bill.status}</span>
                {lookupResult.bill.status === "cancelled" && lookupResult.bill.cancelled_by && (
                  <span className="text-fg-muted">
                    {" "}
                    (by {lookupResult.bill.cancelled_by} at {lookupResult.bill.cancelled_at})
                  </span>
                )}
              </p>
              <p>
                {billSeriesName(lookupResult.bill.bill_series) ?? "Bill"} #{shownBillNo(lookupResult.bill)} ·{" "}
                {lookupResult.bill.bill_date.slice(0, 16)}
              </p>
              {lookupResult.bill.order_no && <p>Order No: {lookupResult.bill.order_no}</p>}
              <p>
                Sale type: {saleTypeLabel(lookupResult.bill.payment_type)}
                {lookupResult.bill.customer_code && <> · {lookupResult.bill.customer_code}</>}
              </p>
              <p>Grand total: ₹{lookupResult.bill.grand_total.toFixed(2)}</p>
              <ul className="my-2">
                {lookupResult.lines.map((line) => (
                  <li key={line.id}>
                    {line.qty} × {line.item_code} = ₹{line.amount.toFixed(2)}
                  </li>
                ))}
              </ul>
              <BillPrintActions key={lookupResult.bill.bill_no} billNo={lookupResult.bill.bill_no} token={session.token} />
              <div className="mt-2 flex gap-2">
                {lookupResult.bill.status !== "cancelled" && lookupCustomer !== undefined && (
                  <SendInvoiceButton
                    key={lookupResult.bill.bill_no}
                    token={session.token}
                    billNo={lookupResult.bill.bill_no}
                    shownBillNo={shownBillNo(lookupResult.bill)}
                    amount={lookupResult.bill.grand_total}
                    tenantName={tenant?.name ?? "PetroPro"}
                    customerCode={lookupCustomer?.code}
                    customerName={lookupCustomer?.name}
                    customerPhone={lookupCustomer?.phone}
                  />
                )}
                {canMoveLookup && lookupResult.bill.payment_type === "daily_credit" && (
                  <button
                    onClick={() => handleMove("cash")}
                    disabled={moving}
                    className="rounded-lg border border-border px-3 py-1.5 text-sm disabled:opacity-50"
                  >
                    {moving ? "Moving..." : "Move back to Cash"}
                  </button>
                )}
                {canCancel && lookupResult.bill.status !== "cancelled" && (
                  <button
                    onClick={handleCancel}
                    disabled={cancelling}
                    className="rounded-lg border border-error px-3 py-1.5 text-sm text-error disabled:opacity-50"
                  >
                    {cancelling ? "Cancelling..." : "Cancel bill"}
                  </button>
                )}
              </div>
              {canMoveLookup && lookupResult.bill.payment_type === "cash" && (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-border p-2">
                  <span className="text-xs font-medium text-fg-muted">Move to Daily Credit</span>
                  <div className="min-w-48 flex-1">
                    <Combobox
                      options={customers
                        .filter((c) => c.customer_category === "daily")
                        .map((c) => ({ value: c.code, label: `${c.code} — ${c.name}` }))}
                      value={moveCustomer}
                      onChange={setMoveCustomer}
                      placeholder="Daily Creditor code"
                      aria-label="Daily Creditor to move the bill to"
                      className="uppercase"
                    />
                  </div>
                  <button
                    onClick={() => handleMove("daily_credit")}
                    disabled={moving || !moveCustomer.trim()}
                    className="rounded-lg bg-primary px-3 py-1.5 text-sm text-white disabled:opacity-50"
                  >
                    {moving ? "Moving..." : "Move"}
                  </button>
                  <span className="w-full text-xs text-fg-muted">
                    Keeps its Cash bill number; the amount goes on the creditor&apos;s account and out of the cash in hand.
                  </span>
                </div>
              )}
              {moveMessage && <p className="mt-2 text-sm text-success">{moveMessage}</p>}
            </div>
          )}
        </Card>

        {/* Reference tables — deliberately at the bottom, no PDF actions here (that lives in the
            lookup panel above); this is just "what's recently happened", read-only. */}
        <LastCompletedTable bills={recentBills.slice(0, 3)} />
        <RecentBillsTable bills={recentBills} />
      </div>
    </div>
  );
}

function billLabel(b: Bill): string {
  return b.customer_code ?? b.vehicle_no ?? "—";
}

/** Drafts saved via "Save as draft" — a table so the cashier can scan payment type/customer/
 *  total at a glance and pick the right one to resume. Client-side only (localStorage). */
function DraftsQueueTable({
  drafts,
  items,
  onResume,
  onDelete,
}: {
  drafts: BillingDraft[];
  items: Item[];
  onResume: (draft: BillingDraft) => void;
  onDelete: (id: string) => void;
}) {
  if (drafts.length === 0) return null;

  function totalFor(draft: BillingDraft): number {
    return draft.lines.reduce((sum, l) => sum + (items.find((i) => i.code === l.item_code)?.price_retail ?? 0) * l.qty, 0);
  }

  return (
    <Card color="amber" className="overflow-x-auto">
      <h2 className="mb-3 text-lg font-semibold">
        Draft queue <span className="text-sm font-normal text-fg-muted">({drafts.length})</span>
      </h2>
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-border">
            <th className="py-2 pr-4">Saved</th>
            <th className="py-2 pr-4">Payment</th>
            <th className="py-2 pr-4">Customer / Vehicle</th>
            <th className="py-2 pr-4">Items</th>
            <th className="py-2 pr-4">Total</th>
            <th className="py-2 pr-4" />
          </tr>
        </thead>
        <tbody>
          {drafts.map((draft) => (
            <tr key={draft.id} className="border-b border-border">
              <td className="py-2 pr-4 text-fg-muted">{draft.savedAt.slice(0, 16).replace("T", " ")}</td>
              <td className="py-2 pr-4">{saleTypeLabel(draft.paymentType)}</td>
              <td className="py-2 pr-4">{draft.customerCode || draft.vehicleNo || "—"}</td>
              <td className="py-2 pr-4">{draft.lines.length}</td>
              <td className="py-2 pr-4">₹{totalFor(draft).toFixed(2)}</td>
              <td className="py-2 pr-4">
                <div className="flex gap-3">
                  <button onClick={() => onResume(draft)} className="font-medium text-primary hover:underline">
                    Resume
                  </button>
                  <button onClick={() => onDelete(draft.id)} className="text-error hover:underline">
                    Delete
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

/** Quick-glance table of the last 3 completed bills. */
function LastCompletedTable({ bills }: { bills: Bill[] }) {
  if (bills.length === 0) return null;
  return (
    <Card color="zinc" className="overflow-x-auto">
      <h2 className="mb-3 text-lg font-semibold">Last 3 bills</h2>
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-border">
            <th className="py-2 pr-4">Bill #</th>
            <th className="py-2 pr-4">Time</th>
            <th className="py-2 pr-4">Payment</th>
            <th className="py-2 pr-4">Total</th>
          </tr>
        </thead>
        <tbody>
          {bills.map((b) => (
            <tr key={b.bill_no} className="border-b border-border">
              <td className="py-2 pr-4 font-mono">#{shownBillNo(b)}</td>
              <td className="py-2 pr-4 text-fg-muted">{b.bill_date.slice(11, 16)}</td>
              <td className="py-2 pr-4">{saleTypeLabel(b.payment_type)}</td>
              <td className="py-2 pr-4">₹{b.grand_total.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

/** Last 5 completed bills — a fuller reference table (date, counterparty, order no, status) for
 *  a cashier scanning back through what just happened. Read-only, no PDF action (see the lookup
 *  panel above for that). */
function RecentBillsTable({ bills }: { bills: Bill[] }) {
  if (bills.length === 0) return null;
  return (
    <Card color="zinc" className="overflow-x-auto">
      <h2 className="mb-3 text-lg font-semibold">Recent bills</h2>
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-border">
            <th className="py-2 pr-4">Bill #</th>
            <th className="py-2 pr-4">Date</th>
            <th className="py-2 pr-4">Payment</th>
            <th className="py-2 pr-4">Customer / Vehicle</th>
            <th className="py-2 pr-4">Order No</th>
            <th className="py-2 pr-4">Total</th>
          </tr>
        </thead>
        <tbody>
          {bills.map((b) => (
            <tr key={b.bill_no} className="border-b border-border">
              <td className="py-2 pr-4 font-mono">#{shownBillNo(b)}</td>
              <td className="py-2 pr-4 text-fg-muted">{b.bill_date}</td>
              <td className="py-2 pr-4">{saleTypeLabel(b.payment_type)}</td>
              <td className="py-2 pr-4">{billLabel(b)}</td>
              <td className="py-2 pr-4 text-fg-muted">{b.order_no ?? "—"}</td>
              <td className="py-2 pr-4">₹{b.grand_total.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
