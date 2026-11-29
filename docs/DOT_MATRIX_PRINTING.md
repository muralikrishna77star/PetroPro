# Dot-matrix continuous paper and direct printing

How PetroPro prints bills on a dot-matrix printer loaded with continuous stationery, how it prints
any bill straight to the printer with no dialog, and how to set both up and calibrate them.
Thermal printing is in [THERMAL_PRINTING.md](THERMAL_PRINTING.md). It is unchanged, and it stays the
default for every terminal.

## 1. The problem and what PetroPro does

On a dot-matrix printer the last lines of a bill stop below the tear bar. Staff had to feed the paper
forward to tear the bill off and then roll it back for the next one. Petbill avoided that by printing
the next bill's shop header straight after each bill (`THERMAL_PRINTING.md`, "Header prints after the
bill"). Continuous-paper mode brings that back:

```
  ┌───────────────────────────┐
  │ Sample Fuels              │  ← this bill's outlet heading, printed after the previous bill
  │ 12 Main Road, Chennai     │
  │ GSTIN ...                 │
  │ CASH SALES                │
  │ Bill No. 5   DT:29/11/2026│  ← printed when the bill is issued
  │ items, total, footer      │
  │                           │  ← gap: blank lines (configurable, 0 allowed). Tear here
  ├ ─ ─ ─ tear bar ─ ─ ─ ─ ─ ─┤
  │ Sample Fuels              │  ← the next bill's heading, still in the printer
  │ 12 Main Road ...          │
  │                           │  ← calibrated feed lines
  └── print head ─────────────┘
```

Each torn-off bill carries exactly one heading. Only static outlet details are printed in advance:
the name, tagline, address, the contact and statutory lines from Printer Settings, and the GSTIN. These
come from the same `headerBlocks` renderer as the thermal receipt (`apps/api/src/services/receipt.ts`).
The bill number, date, time, customer, items, totals, greeting and footer print only when the bill is
issued.

## 2. Settings

Utilities › Printer Settings, in the "This terminal" card. Settings are kept per terminal (per browser
and address), as before.

| Setting | Default | Notes |
| ------- | ------- | ----- |
| Printer type | Thermal | Thermal (ESC/POS), Dot-matrix, or A4 sheet printer. Every terminal saved before this release reads as Thermal. |
| Printer language | Epson ESC/P | Dot-matrix only. ESC/P, or plain text with no control codes |
| Dot-matrix continuous-paper mode | No | Dot-matrix only. Needs the print bridge (USB or LAN through the bridge) |
| Gap between bills (blank lines) | 2 | Whole number, 0 to 60. 0 is allowed |
| Feed after the next heading (lines) | 0 | 0 to 60. Without continuous mode it is the feed after each bill |
| Print directly to printer | No | Any printer type. Needs a connection that prints silently |
| Default printer | (existing) | "Printer on this computer" (USB through the bridge), or IP and port (LAN) |
| Test Print, Check connection | (existing) | The bridge status also shows on opening the page |

The continuous-paper settings appear only for dot-matrix printers. When the connection can't support
continuous paper, the checkbox is disabled and the page says why. The API refuses the combination
with the same explanation, so the setting can't be pretended:

- **Browser print dialog, direct USB (WebUSB), Bluetooth:** none of these can tell whether the next
  bill's heading is on the paper, or keep two prints in order. Continuous paper is refused.
- **Counter printer (print station):** continuous paper is set on the counter computer that drives the
  printer. A tablet that sends to it automatically uses that computer's paper and settings.
- **A4 printer:** prints through its Windows driver, so only "USB printer, through the print bridge"
  (no dialog) and the browser dialog are allowed.
- **Print directly to printer:** refused with the browser dialog, because a browser can't pick a
  printer or print without showing its dialog.

The dot-matrix printer gets no logo and no QR code. Those commands aren't portable across dot-matrix
printers, so Printer Settings turns both off.

## 3. How it fits together

```
Billing ─ save bill ─> API (bill final, stock and accounts posted, as before)
   │
   └─ POST /bills/:no/print-jobs ─> API renders: bill bytes = bill + gap + next heading + feed
         │                                   paper.heading_base64 = heading on its own
         └─> print bridge on the counter computer (one queue per computer)
               if this printer has no heading loaded → heading first, then the bill bytes
               after a successful send → paper state "ready"
               ─> Windows RAW spooler (USB) or port 9100 (LAN) ─> printer
```

- **One byte stream per bill.** The bill, its gap and the next heading travel in one job, so no other
  job can land between a bill and its heading.
- **The bridge keeps the paper state**, per physical printer (`usb:<Windows printer name>` or
  `lan:<ip>:<port>`), in `%APPDATA%\PetroProBridge\paper.json`. Every browser and every PetroPro address
  on that computer goes through the same bridge, so they share one paper position and one queue.
  Tablets share it by sending to the counter as a print station. The state survives a restart.
- **The states:** `ready` (a heading is loaded), `none` (no heading: the next bill prints its own
  first), and `unknown` (the last job may not have finished). The bridge refuses to print a continuous
  bill while the state is `unknown`, until the cashier checks the paper.
- **Fresh paper isn't assumed to have a heading.** A printer the bridge has never seen starts as `none`.
- **No form feed is ever sent**, and ESC/P mode sends `ESC O` (cancel skip-over-perforation), so the
  printer doesn't jump to the next perforation by itself. Paper moves only by the lines printed and
  the configured blank lines.

### Printer commands

From the Epson ESC/P reference, using only commands that 9-pin and 24-pin ESC/P printers both have.

| Bytes | Meaning | Used for |
| ----- | ------- | -------- |
| `ESC @` | Initialise. Doesn't move paper | Start of every job |
| `ESC O` | Cancel skip-over-perforation | Start of every job |
| `ESC E` / `ESC F` | Bold on / off | Bold lines |
| `ESC W 1` / `ESC W 0` | Double width on / off (Petbill used `CHR(14)`) | Outlet name, total |
| `CR LF` | New line | Every line, gap and feed |

Alignment uses spaces, because `ESC a` exists only on 24-pin ESC/P2. **Plain text** sends only
printable characters, CR and LF. Characters are CP437 or plain ASCII (the "Character encoding"
setting), and no code page command is sent, so the printer's own table must be PC437 (see setup).

### Paper preparation and recovery

The paper panel shows on Billing, on the Cashier queue and in Printer Settings, only on a terminal
using continuous paper through the bridge.

| Action | What it does |
| ------ | ------------ |
| **Prepare paper / Print outlet heading** | For fresh paper. Prints the heading and the feed, and marks the state `ready`. Asks first if a heading is already loaded |
| **Reset paper** | After new paper, a jam or a failed print: there's no heading on the paper. Marks the state `none`, so the next bill prints its own heading first |
| **Heading is on the paper** | Shown when the state is `unknown`. The cashier has looked and the heading is there |
| **Print tear-bar ruler** | Printer Settings only. Calibration (section 6). Leaves the state `none` |

None of these creates a bill, reserves a bill number or changes stock or accounts. Their bytes come
from `POST /print/paper`, which reads only the outlet heading and writes nothing.

## 4. Print outcomes

What the screen reports, and no more than it knows:

| Shown | Meaning |
| ----- | ------- |
| Queued at Counter 1 | Waiting for the print station |
| Submitted to the printer | The printer or its Windows queue accepted it. **Not** proof that paper came out: Windows holds a job for a printer that's off and prints it later |
| Failed | Nothing reached the printer (bridge not running, printer refused the connection, printer not found, paper position unknown). Retry Print and Print Using Dialog are offered |
| Outcome uncertain | Part or all of it may have printed (connection dropped mid-job, Windows didn't finish in time, no answer from the bridge in 40 s). Nothing resends it |

After an uncertain outcome the cashier checks the printer and chooses one of two buttons:

- **It printed** records the job as submitted. Another copy will then be a DUPLICATE.
- **It didn't print: Retry Print** asks for confirmation, then resends the same job as the original.
  The server refuses a retry of an uncertain job without that confirmation, refuses a fresh Print
  Bill for the same bill, and audits the confirmed retry as `retry_uncertain_print`.

If the bridge's reply was lost after the job printed, the retry is caught by the bridge's 10-minute
job memory, and nothing prints twice.

**The browser dialog** closes the same way whether it printed or was cancelled. The job is recorded as
submitted, as before, and the screen offers **It didn't print**. That records it as not printed
(audited as `print_not_printed`), and Retry Print sends it again, still as the original. This works
only for dialog jobs, within 10 minutes. A silent printer's bill can only be reprinted as a duplicate.

**Reprints** work as before (DUPLICATE banner, audited, a second reprint within 10 seconds refused).
On continuous paper a reprint uses the heading already loaded and leaves the next one, so the next
normal bill still finds a heading waiting.

No print action writes to bills, stock or accounts. Print jobs are keyed by request key, auto and
direct prints use a fixed key per bill and terminal, and the bridge remembers each job it has sent.
Double clicks, network retries and remounted screens therefore can't make a second job or a second
sale.

## 5. Windows setup on the billing computer

1. **Update the print bridge to 1.1.0.** Copy the whole `apps/print-bridge` folder (including the new
   `windows-text-print.ps1`) over the old one and restart it. On the counter laptop it starts hidden at
   sign-in via `PetroPro Print Bridge.vbs` in the Startup folder. Sign out and back in, or end the
   `node` process and run the `.vbs`. Check `http://127.0.0.1:9147/health` shows `"version":"1.1.0"`.
   An older bridge is detected: continuous bills refuse to print and say the bridge needs updating.
2. **Install the printer in Windows.** Use the maker's driver (for example "EPSON LX-310 ESC/P") or
   **Generic / Text Only**. The bridge sends RAW data, so the driver adds no margins or form feeds.
   Note the exact printer name in Settings › Printers.
3. **Printer's own settings** (front-panel "default setting" mode or DIP switches, see its manual):
   - **Auto tear-off: Off.** Otherwise the printer moves the paper itself after each job, which
     fights this scheme.
   - **Auto line feed (Auto LF): Off.** PetroPro sends CR LF. With Auto LF on, every line double-spaces.
   - **Skip-over-perforation: Off** (PetroPro also sends `ESC O`).
   - **Character table: PC437.**
   - **Emulation: Epson ESC/P** for non-Epson printers, or choose "Plain text" in PetroPro.
4. In PetroPro, open Utilities › Printer Settings on that computer:
   1. Printer type **Dot-matrix**.
   2. Connection **USB printer, through the print bridge**, and pick the printer.
   3. Paste the pairing token and press **Check connection**.
   4. Set **Characters per line**: 40 on 4-inch stationery, 80 on 8-inch, at 10 cpi.
   5. Tick **Dot-matrix continuous-paper mode**, set the **Gap**, then Save.
   6. Calibrate (section 6).
   7. Tick **Print directly to printer** if every bill should print on save, and Save.
5. Chrome 158+ still needs **Local network access** and **Apps on device** allowed for the PetroPro
   address (as for thermal). The "bridge isn't answering" message now says so.
6. **Tablets** keep "Counter printer" as their connection. Their bills print on the counter's
   continuous paper in the same queue.

A4 printers: Printer type **A4**, connection **USB printer, through the print bridge**, and the
printer's Windows name. The bill prints in Courier New through the driver with no dialog, one sheet
per copy.

## 6. Calibration (needs the printer)

1. Load paper so that the top of the paper is at the print head, then press **Reset paper**.
2. Press **Print tear-bar ruler**. It prints lines numbered down to `01`, the line just above the print
   head. Without tearing, read the number on the line level with the tear bar. That's the
   **lines to the tear bar**.
3. Type it into **Lines to the tear bar** and press **Work out feed**. PetroPro measures the heading
   and sets **Feed** = tear-bar lines − heading lines − half the gap, so the tear bar falls in the
   middle of the gap. If the heading is taller than the distance to the tear bar, it says so. The
   next heading would then be torn off: shorten the heading (fewer contact lines, no tagline) or raise
   the gap.
4. Save, tear off the ruler, press **Prepare paper / Print outlet heading**, then **Test Print**. The
   test page uses the loaded heading like a bill and leaves the next one. Tear at the tear bar: the cut
   should fall in the gap, with the next heading whole on the paper still in the printer. Adjust
   **Feed** by one line at a time if needed. Finer adjustment than a line is done with the printer's
   own micro-feed or tear-off position setting.

## 7. Physical test checklist

Run these on the real printer. They can't be automated.

- [ ] Fresh paper with **Prepare paper**, then three bills of different lengths (1, 4 and 8 items):
      each torn bill has exactly one heading, and the tear falls in the gap
- [ ] Fresh paper without preparing: the first bill prints its own heading first
- [ ] Gap 0, 2 and 8: tear position still right (recalibrate the feed after changing the gap)
- [ ] A reprint: DUPLICATE banner, one heading, and the next normal bill still finds its heading
- [ ] Two copies: each copy has one heading
- [ ] Printer switched off or unplugged: the bill stays saved, Failed or Outcome uncertain shows (see
      section 8), and recovery with Reset paper, Prepare paper and Retry Print works
- [ ] Print bridge stopped: Failed, "bridge isn't answering", and Print Using Dialog works
- [ ] Paper jam mid-bill: Outcome uncertain if detected. Clear it, **Reset paper**, **Prepare paper**,
      then **It didn't print: Retry Print** or **It printed**
- [ ] A tablet bill and a counter bill printed at the same moment don't interleave, and each has one
      heading
- [ ] Two browsers (or two PetroPro addresses) on the counter computer share the paper state
- [ ] Direct printing on: Save prints at once with no dialog, and the billing screen stays usable
- [ ] Direct printing off and both new options off: printing behaves exactly as before
- [ ] Thermal POS80: unchanged (cut, logo, QR)
- [ ] A4 via the bridge: one sheet per copy, text fits

## 8. Limitations

- **Physical completion can't be verified.** A USB printer behind the Windows spooler accepts the job
  into its queue. If the printer is off, Windows usually holds the job and prints it when the printer
  comes back, so the screen honestly says "Submitted". Clear stale jobs from the Windows print queue
  before choosing Retry Print. LAN printers report only that they took the bytes, and a paper-out
  query is answered by some printers only.
- **One computer per physical printer.** Two computers driving the same LAN printer directly would
  each keep their own paper state. Printer Settings warns about it. Make one computer the print
  station and send the other's bills to it.
- **Whole lines only.** The feed is in lines, at the printer's default line spacing (1/6 inch). Finer
  alignment uses the printer's own micro-feed or tear-off adjustment.
- **The heading must fit below the tear bar.** If it's taller than the head-to-tear-bar distance, the
  next heading can't stay in the printer. Calibration detects this.
- **Text only on dot-matrix:** no logo and no QR. Bold and double width need ESC/P.
- **ESC/P and plain text only.** Other dot-matrix languages (IBM ProPrinter, OKI Microline) aren't
  implemented. Use the printer's Epson emulation, or Plain text.
- **WebUSB, Bluetooth and the browser dialog** can't do continuous paper. The browser dialog can't
  print directly. If a continuous-paper bill falls back to **Print Using Dialog**, the bridge doesn't
  see that print. It prints the whole bill with its own heading, so the screen asks for **Reset paper**
  before the next bill.
- **A4 via the bridge prints plain text** in Courier New. The A5 invoice PDF is unchanged and still
  opens in the browser.

## 9. Verification

**Automated** (no printer; run with `npm run test` and `npm test` in `apps/print-bridge`):

- `apps/api/src/routes/dotMatrixPrinting.test.ts`:
  - old and unsaved terminals still get identical thermal ESC/POS
  - setting validation and explanations
  - gap 0, 2 and 12 byte layout, with no form feed
  - a simulated roll of bills of 1, 3 and 7 lines with exactly one heading each
  - copies and reprints, plain text with no control codes, and the non-continuous feed
  - paper bytes creating no bill, number, job, stock or account change
  - uncertain jobs refused until confirmed, "It printed" and "It didn't print" for dialogs
  - a tablet through a dot-matrix station, A4 text, and a test page on continuous paper
- `apps/print-bridge/bridge.test.mjs`:
  - lead heading only on paper with none
  - prepare, reset, mark and ruler
  - not-sent failures keep the state, uncertain ones mark it unknown and block the next bill
  - two concurrent browsers get one heading, and spellings of a printer name share one state
  - repeated job keys, thermal jobs not touching the state, A4 to the driver
  - a refused LAN connection is not sent, and the state persists
- A scratch end-to-end run sent real API payloads through the real bridge to a fake LAN printer, with
  the exact request body the web client sends. It covered gaps of 0, 2 and 10, three bills each, a
  tablet through the station and the printer switched off. Every torn bill had one heading.

**Not verified on a physical printer.** Everything in section 7, plus the following:

- ESC/P on a real Epson or compatible printer
- `windows-raw-print.ps1` with a dot-matrix driver
- `windows-text-print.ps1` printing to a real A4 printer (only its "printer not found" path was run)
- the tear position, and the Billing and Printer Settings screens in a browser
