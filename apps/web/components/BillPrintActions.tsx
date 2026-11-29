"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { PrintJob, PrintPayload } from "@petropro/shared-types";
import { api, ApiError, downloadAuthed } from "@/lib/api";
import { getSession } from "@/lib/auth";
import {
  deliver,
  findFailedForBill,
  flushPrintReports,
  forgetFailed,
  getTerminalId,
  jobKeyOf,
  outcomeOf,
  PrintDeliveryError,
  rememberFailed,
  reportJob,
} from "@/lib/printing";
import { Button } from "@/components/ui/Button";
import { ReceiptPreview } from "@/components/ReceiptPreview";

/**
 * What the screen says happened, and no more than it knows. "queued": waiting for the counter's
 * print station. "sent": the printer, its Windows queue or the browser dialog took it, which isn't
 * proof that paper came out. "uncertain": it may or may not have printed, so nothing resends it
 * until the cashier has looked.
 */
type Status =
  | { kind: "idle" }
  | { kind: "working" }
  | { kind: "queued"; text: string }
  | { kind: "sent"; text: string }
  | { kind: "failed"; text: string }
  | { kind: "uncertain"; text: string };

/** A bill sent to a print station that hasn't been collected by now probably won't be soon: the
 *  counter computer is off, or PetroPro isn't open on it. */
const STATION_SLOW_MS = 30_000;
const STATION_CHECK_MS = 2_000;

function errorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof TypeError) return "PetroPro can't be reached right now. The bill is saved. Try printing again once you're back online.";
  // Cancelling a browser's device picker isn't a printer fault, but it did stop the print.
  if (err instanceof DOMException && err.name === "NotFoundError") return "No printer was chosen.";
  return err instanceof Error ? err.message : fallback;
}

/**
 * Print, reprint, preview and PDF for one saved bill. Everything here happens after the bill is final,
 * and the API only records paper against it, so no outcome on this screen can lose or repeat a sale.
 */
export function BillPrintActions({
  billNo,
  token,
  justFinalized = false,
  autoPrint = false,
}: {
  billNo: number;
  token: string;
  /** Lets this terminal's "auto-print" and "print directly" settings apply. */
  justFinalized?: boolean;
  /** The cashier asked for it, with Save and Print. */
  autoPrint?: boolean;
}) {
  const [jobs, setJobs] = useState<PrintJob[] | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  /** The original or duplicate that didn't print, or may not have: what Retry Print sends again. */
  const [failedJob, setFailedJob] = useState<{ id: number; uncertain: boolean } | null>(null);
  /** A job the browser dialog took, which the cashier can say didn't print. */
  const [dialogJob, setDialogJob] = useState<number | null>(null);
  const [preview, setPreview] = useState<PrintPayload | null>(null);
  const [waiting, setWaiting] = useState<{ id: number; station: string; since: number } | null>(null);
  const busy = useRef(false);

  const role = getSession()?.role;
  const canConfigure = role === "super_admin" || role === "owner";
  const printed = jobs?.some((j) => j.status === "sent") ?? false;

  const refreshJobs = useCallback(() => {
    api
      .listBillPrintJobs(token, billNo)
      .then((list) => {
        setJobs(list);
        const unfinished = [...list].reverse().find((j) => j.status === "failed" || j.status === "uncertain");
        if (unfinished && !list.some((j) => j.status === "sent" && j.id > unfinished.id)) {
          setFailedJob({ id: unfinished.id, uncertain: unfinished.status === "uncertain" });
        }
      })
      .catch(() => setJobs((current) => current ?? []));
  }, [billNo, token]);

  const send = useCallback(
    async (payload: PrintPayload) => {
      const job = payload.job!;
      setDialogJob(null);
      // The counter's print station prints this one. This screen follows it until it's done.
      if (payload.station) {
        setFailedJob(null);
        setWaiting({ id: job.id, station: payload.station.name, since: Date.now() });
        setStatus({ kind: "queued", text: `Queued at ${payload.station.name}. Waiting for it to print...` });
        return;
      }
      try {
        const result = await deliver(payload, jobKeyOf(job.id));
        forgetFailed(job.id);
        await reportJob(token, { job_id: job.id, status: "sent", error: null });
        setFailedJob(null);
        if (payload.settings.connection === "browser") {
          // The dialog closes the same way whether it printed or was cancelled.
          setDialogJob(job.id);
          setStatus({
            kind: "sent",
            text:
              "Print dialog closed. The browser can't tell whether it printed, so check the printer." +
              // The bridge didn't see this print, so it can't know the heading has moved on.
              (payload.paper ? " On continuous paper, press Reset paper before the next bill." : ""),
          });
        } else {
          setStatus({
            kind: "sent",
            text: `Submitted to the printer${job.kind === "duplicate" ? " as a duplicate" : ""}${result.lead_heading ? ", with the outlet heading first" : ""}. Check the paper.`,
          });
        }
      } catch (err) {
        const outcome = outcomeOf(err);
        const text = errorText(err, "The printer didn't take this receipt.");
        rememberFailed(payload);
        await reportJob(token, { job_id: job.id, status: outcome, error: text });
        setFailedJob({ id: job.id, uncertain: outcome === "uncertain" });
        if (outcome === "uncertain") {
          setStatus({ kind: "uncertain", text: `Outcome uncertain: ${text} Check the printer before printing again. The bill is saved.` });
        } else if (err instanceof PrintDeliveryError && err.code === "paper_unknown") {
          setStatus({ kind: "failed", text: `${text} Nothing was printed. The bill is saved.` });
        } else {
          setStatus({ kind: "failed", text: `${text} The bill is saved and nothing was charged twice.` });
        }
      }
      refreshJobs();
    },
    [refreshJobs, token],
  );

  const print = useCallback(
    async (requestKey: string) => {
      if (busy.current) return;
      busy.current = true;
      setStatus({ kind: "working" });
      try {
        await flushPrintReports(token);
        const payload = await api.requestPrint(token, billNo, { request_key: requestKey, terminal_id: getTerminalId() });
        // The same request again, such as a remounted screen, must not print it twice.
        if (payload.job?.status === "sent") setStatus({ kind: "sent", text: "Already submitted to the printer." });
        else if (payload.job?.status === "uncertain") {
          setFailedJob({ id: payload.job.id, uncertain: true });
          setStatus({ kind: "uncertain", text: "This bill may already have printed. Check the printer." });
        } else await send(payload);
      } catch (err) {
        setStatus({ kind: "failed", text: errorText(err, "This couldn't be printed.") });
        refreshJobs();
      } finally {
        busy.current = false;
      }
    },
    [billNo, refreshJobs, send, token],
  );

  async function retry(viaBrowser: boolean) {
    if (busy.current || failedJob === null) return;
    // Only someone looking at the printer can say a job that may have printed didn't.
    if (failedJob.uncertain && !window.confirm(`Check the printer first. Print bill ${billNo} again only if it didn't come out. Print it again now?`)) return;
    busy.current = true;
    setStatus({ kind: "working" });
    try {
      let payload: PrintPayload;
      try {
        payload = await api.retryPrintJob(token, failedJob.id, {
          terminal_id: getTerminalId(),
          connection: viaBrowser ? "browser" : undefined,
          confirm_not_printed: failedJob.uncertain || undefined,
        });
      } catch (err) {
        if (err instanceof ApiError) throw err;
        // Offline: a receipt kept on this device can still print. An uncertain one never does
        // without the server knowing, so it isn't printed twice unseen.
        const cached = failedJob.uncertain ? null : findFailedForBill(billNo);
        if (!cached) throw err;
        payload = cached;
      }
      await send(viaBrowser ? { ...payload, settings: { ...payload.settings, connection: "browser" } } : payload);
    } catch (err) {
      setStatus({ kind: "failed", text: errorText(err, "This couldn't be printed.") });
      refreshJobs();
    } finally {
      busy.current = false;
    }
  }

  /** The cashier looked: an uncertain job did print. Another copy is now a duplicate. */
  async function confirmPrinted() {
    if (!failedJob) return;
    try {
      await api.reportPrintJob(token, failedJob.id, "sent", null);
      forgetFailed(failedJob.id);
      setFailedJob(null);
      setStatus({ kind: "sent", text: "Recorded as printed." });
    } catch (err) {
      setStatus({ kind: "failed", text: errorText(err, "That couldn't be recorded.") });
    }
    refreshJobs();
  }

  /** The print dialog was cancelled, or nothing came out of it: it can print again as the original. */
  async function dialogNotPrinted() {
    if (dialogJob === null) return;
    try {
      await api.markNotPrinted(token, dialogJob);
      setFailedJob({ id: dialogJob, uncertain: false });
      setDialogJob(null);
      setStatus({ kind: "failed", text: "Recorded as not printed. Retry Print sends it again, still as the original." });
    } catch (err) {
      setStatus({ kind: "failed", text: errorText(err, "That couldn't be recorded.") });
    }
    refreshJobs();
  }

  useEffect(() => {
    refreshJobs();
  }, [refreshJobs]);

  // Follows a bill sent to a print station until the station says it printed or failed.
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    const check = async () => {
      try {
        const list = await api.listBillPrintJobs(token, billNo);
        if (stopped) return;
        setJobs(list);
        const job = list.find((j) => j.id === waiting.id);
        if (!job) return;
        if (job.status === "sent") {
          setWaiting(null);
          setFailedJob(null);
          setStatus({ kind: "sent", text: `Submitted to the printer at ${waiting.station}. The customer can collect it at the counter.` });
        } else if (job.status === "failed" || job.status === "uncertain") {
          setWaiting(null);
          setFailedJob({ id: job.id, uncertain: job.status === "uncertain" });
          setStatus(
            job.status === "uncertain"
              ? { kind: "uncertain", text: `Outcome uncertain at ${waiting.station}: ${job.error ?? "no reason given"}. Check that printer before printing again.` }
              : { kind: "failed", text: `${waiting.station} couldn't print it: ${job.error ?? "no reason given"}. The bill is saved.` },
          );
        } else if (job.status === "queued" && Date.now() - waiting.since > STATION_SLOW_MS) {
          setFailedJob({ id: job.id, uncertain: false });
          setStatus({
            kind: "queued",
            text: `Still queued: ${waiting.station} hasn't picked this up. Check that PetroPro is open on the counter computer: it prints as soon as it is.`,
          });
        }
      } catch {
        // Offline for a moment. The next check tries again.
      }
    };
    void check();
    const timer = setInterval(check, STATION_CHECK_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [billNo, token, waiting]);

  useEffect(() => {
    if (!justFinalized && !autoPrint) return;
    let cancelled = false;
    const guard = `petropro.print.auto.${billNo}`;
    const start = async () => {
      if (sessionStorage.getItem(guard)) return;
      const wanted =
        autoPrint ||
        (await api.getTerminalPrinter(token, getTerminalId()).then(
          (s) => s.auto_print || s.direct_print,
          () => false,
        ));
      if (!wanted || cancelled || sessionStorage.getItem(guard)) return;
      sessionStorage.setItem(guard, "1");
      // A fixed key, so this can only ever become one job however often the screen is drawn.
      await print(`auto-${billNo}-${getTerminalId()}`);
    };
    void start();
    return () => {
      cancelled = true;
    };
  }, [autoPrint, billNo, justFinalized, print, token]);

  function printOrReprint() {
    if (printed && !window.confirm(`Bill ${billNo} has already been printed. Print a copy marked DUPLICATE BILL? This doesn't create another sale.`)) return;
    void print(crypto.randomUUID());
  }

  async function showPreview() {
    setStatus({ kind: "idle" });
    try {
      setPreview(await api.previewReceipt(token, billNo, getTerminalId()));
    } catch (err) {
      setStatus({ kind: "failed", text: errorText(err, "The preview couldn't be loaded.") });
    }
  }

  async function downloadPdf() {
    try {
      await downloadAuthed(api.billReceiptPdfUrl(billNo, getTerminalId()), token, `receipt-${billNo}.pdf`);
    } catch (err) {
      setStatus({ kind: "failed", text: errorText(err, "The PDF couldn't be downloaded.") });
    }
  }

  const working = status.kind === "working";
  const sentToStation = waiting !== null && failedJob === null;
  const unsettled = failedJob?.uncertain === true;

  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={printOrReprint} disabled={working || sentToStation || unsettled || jobs === null}>
          {working ? "Printing..." : sentToStation ? "Queued at counter..." : printed ? "Reprint Bill" : "Print Bill"}
        </Button>
        <Button size="sm" variant="outline" onClick={showPreview}>
          Print Preview
        </Button>
        <Button size="sm" variant="outline" onClick={downloadPdf}>
          Download PDF
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => downloadAuthed(api.invoicePdfUrl(billNo), token, `invoice-${billNo}.pdf`, "open").catch(() => setStatus({ kind: "failed", text: "The invoice couldn't be opened." }))}
        >
          A5 Invoice
        </Button>
        {canConfigure && (
          <Link href="/printer-settings" className="text-sm text-fg-muted underline">
            Printer Settings
          </Link>
        )}
      </div>

      {status.kind === "queued" && (
        <p role="status" className="text-sm text-fg-muted">
          {status.text}
        </p>
      )}
      {status.kind === "sent" && (
        <p role="status" className="text-sm text-success">
          {status.text}
        </p>
      )}
      {(status.kind === "failed" || status.kind === "uncertain") && (
        <p role="alert" className={`text-sm ${status.kind === "uncertain" ? "text-warning" : "text-error"}`}>
          {status.text}
        </p>
      )}
      {dialogJob !== null && !working && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={dialogNotPrinted}>
            It didn&apos;t print
          </Button>
        </div>
      )}
      {failedJob !== null && !working && (
        <div className="flex flex-wrap gap-2">
          {failedJob.uncertain && (
            <Button size="sm" onClick={confirmPrinted}>
              It printed
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => retry(false)}>
            {failedJob.uncertain ? "It didn't print: Retry Print" : "Retry Print"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => retry(true)}>
            Print Using Dialog
          </Button>
        </div>
      )}

      {preview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Preview of bill ${billNo}`}
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4"
          onClick={() => setPreview(null)}
        >
          <div className="my-4 flex max-w-full flex-col gap-3 rounded-2xl border border-border bg-bg p-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <ReceiptPreview payload={preview} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setPreview(null)} autoFocus>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
