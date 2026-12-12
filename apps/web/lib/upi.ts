/**
 * UPI payment QR codes (the NPCI deep link every UPI app reads: upi://pay?...). The station's UPI ID
 * is set once in Settings and each sale gets its own code with the amount filled in. There's no
 * payment gateway: the money goes straight to the station, and staff check that it arrived.
 */

const UPI_ID = /^[a-z0-9._-]{2,256}@[a-z][a-z0-9.-]{1,63}$/i;

export function isUpiId(value: string): boolean {
  return UPI_ID.test(value);
}

/** To the paisa, exactly as the server does it (services/tax.ts), so both reach the same total. */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** What goes in the QR code. `note` shows in the customer's UPI app, e.g. the vehicle number. */
export function upiPayUrl({ upiId, name, amount, note }: { upiId: string; name: string; amount: number; note?: string }): string {
  // The @ stays as it is: some UPI apps don't decode %40.
  const parts = [`pa=${upiId}`, `pn=${encodeURIComponent(name)}`, `am=${amount.toFixed(2)}`, "cu=INR"];
  const tidy = note?.replace(/[^a-z0-9 -]/gi, " ").trim().slice(0, 50);
  if (tidy) parts.push(`tn=${encodeURIComponent(tidy)}`);
  return `upi://pay?${parts.join("&")}`;
}

/** Splits an EMV QR string (Bharat QR) into its tag → value pairs; empty if it isn't one. */
function emvTags(text: string): Map<string, string> {
  const tags = new Map<string, string>();
  for (let i = 0; i < text.length; ) {
    const header = /^(\d{2})(\d{2})/.exec(text.slice(i, i + 4));
    if (!header) return new Map();
    const length = Number(header[2]);
    const value = text.slice(i + 4, i + 4 + length);
    if (value.length !== length) return new Map();
    tags.set(header[1], value);
    i += 4 + length;
  }
  return tags;
}

/** The UPI ID in a scanned payment QR code: a upi:// link, or a Bharat QR sticker. Null if none. */
export function upiIdFromQr(text: string): string | null {
  if (/^upi:\/\//i.test(text)) {
    const pa = new URLSearchParams(text.slice(text.indexOf("?") + 1)).get("pa")?.trim();
    return pa && isUpiId(pa) ? pa : null;
  }
  if (!text.startsWith("000201")) return null;
  // Merchant account templates are tags 26 to 51; UPI's holds the ID in one of its sub-tags.
  for (const [tag, value] of emvTags(text)) {
    if (Number(tag) < 26 || Number(tag) > 51) continue;
    for (const inner of emvTags(value).values()) if (isUpiId(inner)) return inner;
  }
  return null;
}

/** Reads the QR code in an image (a data URL) and returns its UPI ID. Null if there's none to read. */
export async function readUpiId(imageUrl: string): Promise<string | null> {
  const image = new Image();
  image.src = imageUrl;
  await image.decode();
  const { default: jsQR } = await import("jsqr");
  // A phone photo is far larger than needed, and a small code can read better at another size.
  for (const size of [1000, 600, 1600]) {
    const scale = Math.min(1, size / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.fillStyle = "#fff"; // a transparent PNG would otherwise read as black on black
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const found = jsQR(pixels.data, pixels.width, pixels.height);
    if (found) return upiIdFromQr(found.data);
  }
  return null;
}
