import type { PaperBytes, ReceiptBlock, ReceiptDocument, TerminalPrinterSettings } from "@petropro/shared-types";
import { encodeText } from "./escpos.js";
import { padFor } from "./receipt.js";

/**
 * Dot-matrix output for continuous stationery. Two dialects, chosen per terminal:
 *
 * - "escp": Epson ESC/P, the command set of Epson's LX, FX and LQ printers and of the many 9-pin and
 *   24-pin printers that emulate them. Only commands that 9-pin and 24-pin ESC/P both have are used:
 *   ESC @ (initialise, no paper movement), ESC O (cancel skip-over-perforation, so the printer never
 *   jumps to the next page by itself), ESC E / ESC F (bold on/off) and ESC W 1 / ESC W 0 (double
 *   width, Petbill's CHR(14) for the shop name and total). Alignment is done with spaces, because
 *   ESC a exists on 24-pin ESC/P2 only.
 * - "text": nothing but printable characters, CR and LF, which any line printer prints as it is.
 *
 * There is never a form feed: the paper moves only by the lines printed and the blank lines asked
 * for. Logo and QR blocks are skipped; Printer Settings turns both off for dot-matrix.
 * docs/DOT_MATRIX_PRINTING.md has the printer setup this assumes.
 */

const ESC = 0x1b;
const CRLF = Buffer.from([0x0d, 0x0a]);
/** Lines counted down to 1, the line at the print head, for finding the tear bar. */
export const RULER_LINES = 30;

function init(terminal: TerminalPrinterSettings): Buffer {
  return terminal.dot_matrix_protocol === "escp" ? Buffer.from([ESC, 0x40, ESC, 0x4f]) : Buffer.alloc(0);
}

function blankLines(count: number): Buffer {
  return Buffer.concat(Array.from({ length: Math.max(0, count) }, () => CRLF));
}

function line(block: ReceiptBlock, width: number, terminal: TerminalPrinterSettings): Buffer | null {
  const escp = terminal.dot_matrix_protocol === "escp";
  if (block.kind === "logo" || block.kind === "qr") return null;
  if (block.kind === "rule") return Buffer.concat([encodeText("-".repeat(width), terminal.encoding), CRLF]);
  // Without ESC/P there is no double width, so the line is placed as a normal one.
  const double = escp && Boolean(block.double);
  const text = " ".repeat(padFor({ ...block, double }, width)) + block.text;
  const parts: Buffer[] = [];
  if (escp && block.bold) parts.push(Buffer.from([ESC, 0x45]));
  if (double) parts.push(Buffer.from([ESC, 0x57, 1]));
  parts.push(encodeText(text, terminal.encoding));
  if (double) parts.push(Buffer.from([ESC, 0x57, 0]));
  if (escp && block.bold) parts.push(Buffer.from([ESC, 0x46]));
  parts.push(CRLF);
  return Buffer.concat(parts);
}

function lines(blocks: ReceiptBlock[], width: number, terminal: TerminalPrinterSettings): { bytes: Buffer; count: number } {
  const out = blocks.map((b) => line(b, width, terminal)).filter((b): b is Buffer => b !== null);
  return { bytes: Buffer.concat(out), count: out.length };
}

/** A document split where its static outlet heading ends. */
export function splitDocument(doc: ReceiptDocument): { heading: ReceiptBlock[]; body: ReceiptBlock[] } {
  const end = doc.header_end ?? 0;
  return { heading: doc.blocks.slice(0, end), body: doc.blocks.slice(end) };
}

/**
 * What one print job sends. With continuous paper each copy is the bill without its heading (the
 * heading already on the paper is its heading), the gap, the next bill's heading and the calibrated
 * feed, so each torn-off bill carries exactly one heading. `heading` is what the print bridge puts in
 * front when the paper in the printer has no heading yet. Without continuous paper each copy is the
 * whole bill and the feed.
 */
export function renderDotMatrixJob(doc: ReceiptDocument, terminal: TerminalPrinterSettings, copies: number): { data: Buffer; heading: Buffer | null } {
  const { heading, body } = splitDocument(doc);
  const head = lines(heading, doc.width, terminal).bytes;
  const rest = lines(body, doc.width, terminal).bytes;
  const one = terminal.continuous_paper
    ? Buffer.concat([init(terminal), rest, blankLines(terminal.gap_lines), head, blankLines(terminal.feed_lines)])
    : Buffer.concat([init(terminal), head, rest, blankLines(terminal.feed_lines)]);
  return {
    data: Buffer.concat(Array.from({ length: Math.max(1, copies) }, () => one)),
    heading: terminal.continuous_paper ? Buffer.concat([init(terminal), head]) : null,
  };
}

/** The heading alone, for paper with none on it; the heading and feed, for preparing fresh paper;
 *  and a ruler for calibration. None of them is a bill or touches one. */
export function renderPaperBytes(doc: ReceiptDocument, terminal: TerminalPrinterSettings): PaperBytes {
  const head = lines(splitDocument(doc).heading, doc.width, terminal);
  const ruler: Buffer[] = [init(terminal)];
  ruler.push(encodeText("TEAR-BAR RULER - NOT A BILL", terminal.encoding), CRLF);
  ruler.push(encodeText("Read the number at the tear bar", terminal.encoding), CRLF);
  // Counted down, so the number on the line at the tear bar is how many lines it is above the head.
  for (let n = RULER_LINES; n >= 1; n--) {
    const label = String(n).padStart(2, "0");
    ruler.push(encodeText(`${label} ${"- ".repeat(Math.max(0, Math.floor((doc.width - 6) / 2)))}${label}`.slice(0, doc.width), terminal.encoding), CRLF);
  }
  return {
    heading_base64: Buffer.concat([init(terminal), head.bytes]).toString("base64"),
    prepare_base64: Buffer.concat([init(terminal), head.bytes, blankLines(terminal.feed_lines)]).toString("base64"),
    ruler_base64: Buffer.concat(ruler).toString("base64"),
    heading_lines: head.count,
  };
}
