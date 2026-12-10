/** Shared by the Pump Reading entry screen and the readings view. */

export const money = (v: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(v);

export const litres = (v: number) =>
  `${new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v)} L`;

export const meter = (v: number) => v.toFixed(2);

/** A reading's entry time (stored UTC, "YYYY-MM-DD HH:MM:SS") on this device's clock. */
export function enteredTime(utc: string): string {
  const d = new Date(`${utc.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? utc : d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
}

export function longDate(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  return Number.isNaN(d.getTime())
    ? date
    : d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

const MAX_EDGE = 1280;
const QUALITY = 0.7;

async function decode(file: File): Promise<{ source: CanvasImageSource; width: number; height: number }> {
  if (typeof createImageBitmap === "function") {
    try {
      // Browsers apply the camera's EXIF rotation here, so a portrait shot stays upright.
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, width: bitmap.width, height: bitmap.height };
    } catch {
      // Fall through to an <img>, which some older WebViews decode when this can't.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * A camera photo shrunk to at most 1280px on its long side and re-saved as JPEG: a phone's
 * 3–8 MB shot becomes about 150–300 KB, which uploads quickly on the forecourt's mobile data
 * and keeps the meter digits readable. Returns a data: URL, as the API takes it.
 */
export async function compressMeterPhoto(file: File): Promise<string> {
  // Some Android camera apps leave the type blank; decoding below catches a file that isn't a photo.
  if (file.type && !file.type.startsWith("image/")) throw new Error("That file isn't a photo");
  const { source, width, height } = await decode(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This phone couldn't process the photo");
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  if ("close" in source && typeof source.close === "function") source.close();
  return canvas.toDataURL("image/jpeg", QUALITY);
}

/** Litres at a dip off a tank's calibration chart, as the server works it out: exact on a chart
 *  row, a straight line between two rows, and null off the chart or with no chart. */
export function litresAtDip(chart: { dip_cm: number; litres: number }[], dipCm: number): number | null {
  if (chart.length === 0 || !Number.isFinite(dipCm)) return null;
  const points = [...chart].sort((a, b) => a.dip_cm - b.dip_cm);
  if (dipCm < points[0].dip_cm || dipCm > points[points.length - 1].dip_cm) return null;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.dip_cm === dipCm) return Math.round(p.litres * 100) / 100;
    const next = points[i + 1];
    if (next && dipCm > p.dip_cm && dipCm < next.dip_cm) {
      return Math.round((p.litres + ((dipCm - p.dip_cm) * (next.litres - p.litres)) / (next.dip_cm - p.dip_cm)) * 100) / 100;
    }
  }
  return null;
}
