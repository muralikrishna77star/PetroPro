import zlib from "node:zlib";

/**
 * A stand-in "photo" of a pump's totaliser for the demo station: a PNG of a seven-segment display
 * showing the reading. Demo only (seedDemo.ts); real readings carry a real camera photo.
 */

const W = 560;
const H = 200;
const DIGIT_W = 44;
const DIGIT_H = 92;
const STROKE = 9;
const GAP = 12;
const DOT_W = 14;

// Segments a–g of each digit: top, top-right, bottom-right, bottom, bottom-left, top-left, middle.
const SEGMENTS: Record<string, string> = {
  "0": "abcdef",
  "1": "bc",
  "2": "abged",
  "3": "abgcd",
  "4": "fgbc",
  "5": "afgcd",
  "6": "afgedc",
  "7": "abc",
  "8": "abcdefg",
  "9": "abcdfg",
};

type Rgb = [number, number, number];

function png(pixels: Buffer): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB, no interlace
  // Each row starts with filter byte 0 (none).
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) pixels.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A data: URL of a meter display reading `reading` (two decimals), as the entry screen would send. */
export function sampleMeterPhoto(reading: number): string {
  const pixels = Buffer.alloc(W * H * 3);
  const rect = (x: number, y: number, w: number, h: number, [r, g, b]: Rgb) => {
    for (let yy = Math.max(0, y); yy < Math.min(H, y + h); yy++) {
      for (let xx = Math.max(0, x); xx < Math.min(W, x + w); xx++) {
        const i = (yy * W + xx) * 3;
        pixels[i] = r;
        pixels[i + 1] = g;
        pixels[i + 2] = b;
      }
    }
  };

  rect(0, 0, W, H, [58, 60, 64]); // pump body
  rect(16, 36, W - 32, H - 72, [14, 30, 18]); // display window

  const text = reading.toFixed(2);
  const width = [...text].reduce((sum, ch) => sum + (ch === "." ? DOT_W : DIGIT_W) + GAP, -GAP);
  let x = Math.round((W - width) / 2);
  const y = Math.round((H - DIGIT_H) / 2);
  const lit: Rgb = [120, 255, 150];
  const unlit: Rgb = [24, 52, 30];
  const half = DIGIT_H / 2;

  for (const ch of text) {
    if (ch === ".") {
      rect(x + 2, y + DIGIT_H - STROKE, STROKE, STROKE, lit);
      x += DOT_W + GAP;
      continue;
    }
    const on = SEGMENTS[ch] ?? "";
    const segs: Record<string, [number, number, number, number]> = {
      a: [x + STROKE, y, DIGIT_W - 2 * STROKE, STROKE],
      b: [x + DIGIT_W - STROKE, y + STROKE, STROKE, half - STROKE],
      c: [x + DIGIT_W - STROKE, y + half, STROKE, half - STROKE],
      d: [x + STROKE, y + DIGIT_H - STROKE, DIGIT_W - 2 * STROKE, STROKE],
      e: [x, y + half, STROKE, half - STROKE],
      f: [x, y + STROKE, STROKE, half - STROKE],
      g: [x + STROKE, y + half - Math.floor(STROKE / 2), DIGIT_W - 2 * STROKE, STROKE],
    };
    for (const [seg, [sx, sy, sw, sh]] of Object.entries(segs)) rect(sx, sy, sw, sh, on.includes(seg) ? lit : unlit);
    x += DIGIT_W + GAP;
  }

  return `data:image/png;base64,${png(pixels).toString("base64")}`;
}
