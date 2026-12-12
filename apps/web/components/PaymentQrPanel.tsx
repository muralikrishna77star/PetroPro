"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import type { Tenant } from "@/lib/api";
import { round2, upiPayUrl } from "@/lib/upi";

/** The QR code for one payment. With a UPI ID in Settings it's made here with the amount in it, so
 *  the customer only approves it. Without one, it's the station's own uploaded QR code and the
 *  customer types the amount. Made in the browser, so it works offline too. */
function PaymentQr({ tenant, amount, note }: { tenant: Tenant | null; amount: number; note?: string }) {
  const url =
    tenant?.upi_id && amount > 0 ? upiPayUrl({ upiId: tenant.upi_id, name: tenant.name, amount, note }) : null;
  const [made, setMade] = useState<{ url: string; image: string } | null>(null);

  useEffect(() => {
    if (!url) return;
    let current = true;
    QRCode.toDataURL(url, { margin: 2, width: 448 })
      .then((image) => {
        if (current) setMade({ url, image });
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [url]);

  if (!(amount > 0)) {
    return <p className="text-center text-sm text-fg-muted">Enter the amount or litres to get the QR code.</p>;
  }
  // Only the code made for this exact amount is shown, never the one before it.
  const image = url ? (made?.url === url ? made.image : null) : (tenant?.payment_qr_code ?? null);
  return (
    <div className="text-center">
      <p className="mb-2 text-2xl font-semibold">₹{amount.toFixed(2)}</p>
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element -- a data: URL, not an optimizable remote image
        <img src={image} alt={`UPI QR code for ₹${amount.toFixed(2)}`} className="mx-auto h-56 w-56 rounded-lg bg-white object-contain" />
      ) : url ? (
        <div className="mx-auto h-56 w-56" />
      ) : (
        <p className="text-sm text-fg-muted">No UPI ID or QR code set up yet. The owner adds it in Settings → UPI payments.</p>
      )}
      {url ? (
        <p className="mt-2 text-xs text-fg-muted">
          Scan with any UPI app. Pays {tenant?.name} ({tenant?.upi_id})
        </p>
      ) : (
        image && <p className="mt-2 text-xs text-fg-muted">The customer types in ₹{amount.toFixed(2)} after scanning.</p>
      )}
    </div>
  );
}

/** Shown wherever a screen takes UPI. There's no payment gateway behind it: PetroPro can't see the
 *  money arrive, so whoever makes the bill checks the station's UPI app or sound box and ticks the
 *  confirmation first. Leave `onConfirmChange` out where someone else confirms (the attendant
 *  sending to the cashier). */
export function PaymentQrPanel({
  tenant,
  amount,
  note,
  shownAtPump = 0,
  confirmed = false,
  onConfirmChange,
}: {
  tenant: Tenant | null;
  amount: number;
  note?: string;
  /** What the attendant's QR code at the pump asked for, when this sale had one. */
  shownAtPump?: number;
  confirmed?: boolean;
  onConfirmChange?: (confirmed: boolean) => void;
}) {
  const more = round2(amount - shownAtPump);
  return (
    <div className="mb-3 rounded-lg border border-border bg-bg-elevated p-4">
      {shownAtPump > 0 ? (
        <div className="flex flex-col gap-3 text-sm">
          <p>
            The customer was shown a QR code for <strong>₹{shownAtPump.toFixed(2)}</strong> at the pump. Check that it has arrived.
          </p>
          {more > 0 && (
            <div>
              <p className="mb-2 text-center">With the added items, collect this much more:</p>
              <PaymentQr tenant={tenant} amount={more} note={note} />
            </div>
          )}
          <details>
            <summary className="cursor-pointer text-fg-muted">Nothing paid yet? Show a QR code for the full ₹{amount.toFixed(2)}</summary>
            <div className="mt-3">
              <PaymentQr tenant={tenant} amount={amount} note={note} />
            </div>
          </details>
        </div>
      ) : (
        <PaymentQr tenant={tenant} amount={amount} note={note} />
      )}
      {onConfirmChange && amount > 0 && (
        <label className="mt-3 flex items-center justify-center gap-2 text-sm">
          <input type="checkbox" checked={confirmed} onChange={(e) => onConfirmChange(e.target.checked)} />
          <span>₹{amount.toFixed(2)} received in the station&apos;s account</span>
        </label>
      )}
    </div>
  );
}
