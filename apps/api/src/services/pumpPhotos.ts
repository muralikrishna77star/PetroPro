import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "../config.js";

/** The entry screen shrinks a phone photo to 1280px before sending, about 150–300 KB. */
export const MAX_PHOTO_BYTES = 3 * 1024 * 1024;

const FORMATS = {
  jpg: { mime: "image/jpeg", magic: (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  png: { mime: "image/png", magic: (b: Buffer) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) },
  webp: {
    mime: "image/webp",
    magic: (b: Buffer) => b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP",
  },
} as const;

type Ext = keyof typeof FORMATS;

const MIME_TO_EXT: Record<string, Ext> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

export class PhotoError extends Error {}

export interface SavedPhoto {
  /** Relative to the photo folder, e.g. "2026-12/3f2c….jpg". What pump_readings.photo_file holds. */
  file: string;
  bytes: number;
}

/** Decodes a data: URL from the entry screen, checks it really is an image, and writes it out. */
export function savePhoto(dataUrl: string, businessDate: string): SavedPhoto {
  const match = /^data:([a-z/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl ?? "");
  if (!match) throw new PhotoError("The meter photo is missing or not an image");
  const ext = MIME_TO_EXT[match[1].toLowerCase()];
  if (!ext) throw new PhotoError("The meter photo must be a JPEG, PNG or WebP image");
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length === 0) throw new PhotoError("The meter photo is empty");
  if (bytes.length > MAX_PHOTO_BYTES) throw new PhotoError("The meter photo is too large (3 MB at most)");
  if (!FORMATS[ext].magic(bytes)) throw new PhotoError("The meter photo is not a valid image");

  const folder = businessDate.slice(0, 7);
  const file = `${folder}/${randomUUID()}.${ext}`;
  fs.mkdirSync(path.join(config.pumpPhotoDir, folder), { recursive: true });
  fs.writeFileSync(path.join(config.pumpPhotoDir, file), bytes, { flag: "wx" });
  return { file, bytes: bytes.length };
}

/** The photo's path on disk and its content type. `file` comes from the database, but it is still
 *  kept inside the photo folder. */
export function photoLocation(file: string): { filePath: string; mime: string } | null {
  const root = path.resolve(config.pumpPhotoDir);
  const filePath = path.resolve(root, file);
  if (!filePath.startsWith(root + path.sep)) return null;
  const ext = path.extname(filePath).slice(1) as Ext;
  if (!(ext in FORMATS) || !fs.existsSync(filePath)) return null;
  return { filePath, mime: FORMATS[ext].mime };
}

/** Removes a photo whose reading was never saved. */
export function discardPhoto(file: string): void {
  const location = photoLocation(file);
  if (location) fs.rmSync(location.filePath, { force: true });
}
