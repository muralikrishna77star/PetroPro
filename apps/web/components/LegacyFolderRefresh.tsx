"use client";

import { useState } from "react";
import type { LegacyRefreshReport } from "@petropro/shared-types";
import { api, ApiError } from "@/lib/api";
import { Card } from "@/components/Card";
import { SectionLabel } from "@/components/SectionLabel";

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const MASTERS = ["GROUP.DBF", "ITEM.DBF", "CUSTOMER.DBF", "VEH_DET.DBF", "USERTAB.DBF", "DATESTAT.DBF", "HEADINGS.DBF", "SETTINGS.DBF", "BILLNO.DBF"];
const TRANSACTION = /^(?:(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(BIL|STK)|(PURCH|RECPT|MAGE))(\d{2})\.DBF$/;
const money = (amount: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(amount);

/** Whether the refresh needs this file: the masters, and dated files that can reach `from` or
 *  later (the server works out the exact window from Petbill's own business date). */
function needed(name: string, from: string): boolean {
  const upper = name.toUpperCase();
  if (MASTERS.includes(upper)) return true;
  const match = TRANSACTION.exec(upper);
  if (!match) return false;
  const year = 2000 + Number(match[4]);
  const fromYear = Number(from.slice(0, 4));
  const fromMonth = Number(from.slice(5, 7));
  if (match[1]) return year * 12 + MONTHS.indexOf(match[1]) >= fromYear * 12 + fromMonth - 1;
  // MAGE<yy> is a financial year starting April of 20yy; PURCH/RECPT a calendar year.
  if (match[3] === "MAGE") return year + 1 >= fromYear + (fromMonth >= 4 ? 1 : 0);
  return year >= fromYear;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Legacy Import → Refresh from a Petbill folder: masters brought up to date and every
 *  transaction from a date replaced with Petbill's (apps/api services/legacyRefresh.ts). */
export function LegacyFolderRefresh({ token }: { token: string }) {
  const [from, setFrom] = useState("2026-04-01");
  const [session, setSession] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [preview, setPreview] = useState<LegacyRefreshReport | null>(null);
  const [done, setDone] = useState<LegacyRefreshReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = progress !== null;

  async function runJob(id: string, kind: "preview" | "commit"): Promise<LegacyRefreshReport> {
    await api.startLegacyRefresh(token, id, kind, from);
    // The server works through it in one go and answers once it can; a check that fails while it's
    // busy is simply tried again.
    for (;;) {
      await wait(2000);
      try {
        const job = await api.getLegacyRefresh(token, id);
        if (job.state === "done" && job.report) return job.report;
        if (job.state === "failed") throw new ApiError(job.error ?? "The refresh failed", 400);
      } catch (err) {
        // The server forgets a job when it restarts; its transaction never committed.
        if (err instanceof ApiError && err.status === 404) {
          throw new ApiError("The server restarted before this finished, so nothing was changed. Choose the folder again.", 404);
        }
        if (err instanceof ApiError && err.status !== 401 && err.status < 500) throw err;
      }
    }
  }

  async function chooseFolder(list: FileList | null) {
    if (!list || list.length === 0) return;
    const files = [...list].filter((f) => needed(f.name, from));
    setPreview(null);
    setDone(null);
    setError(null);
    if (!files.some((f) => f.name.toUpperCase() === "DATESTAT.DBF")) {
      setError("That folder has no DATESTAT.DBF. Choose Petbill's work folder (the one with ITEM.DBF, CUSTOMER.DBF and the BIL/STK files).");
      return;
    }
    const id = crypto.randomUUID();
    setSession(id);
    try {
      for (let i = 0; i < files.length; i++) {
        setProgress(`Uploading ${files[i].name} (${i + 1} of ${files.length})`);
        await api.uploadRefreshFile(token, id, files[i]);
      }
      setProgress("Working out what would change — this takes about a minute, and billing pauses meanwhile");
      setPreview(await runJob(id, "preview"));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The upload or preview failed");
    } finally {
      setProgress(null);
    }
  }

  async function commit() {
    if (!session || !preview) return;
    if (
      !window.confirm(
        `Replace everything in PetroPro from ${preview.from} to ${preview.to} with Petbill's data, and update the masters and users? ` +
          `${preview.removed.bills} PetroPro bill(s) in that period are removed first. A backup is taken before anything changes.`,
      )
    )
      return;
    setError(null);
    setProgress("Refreshing PetroPro — about a minute; billing pauses meanwhile");
    try {
      setDone(await runJob(session, "commit"));
      setPreview(null);
      setSession(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The refresh failed. Nothing was changed.");
    } finally {
      setProgress(null);
    }
  }

  async function discard() {
    if (session) await api.discardLegacyRefresh(token, session).catch(() => undefined);
    setSession(null);
    setPreview(null);
  }

  const report = done ?? preview;
  const blockingMissing = preview?.missing_files.filter((f) => !f.startsWith("MAGE")) ?? [];

  return (
    <Card color="teal" className="flex flex-col gap-4">
      <SectionLabel>Refresh from a Petbill Folder</SectionLabel>
      <div className="flex flex-col gap-1 text-sm">
        <p>
          Choose Petbill&apos;s whole work folder. PetroPro then brings its <b>masters</b> up to date (groups, items,
          customers and their dues, vehicles, fleet cards, the station&apos;s details), and <b>replaces</b> every bill,
          stock day, purchase, receipt and mileage reading from the date below up to Petbill&apos;s business date with
          Petbill&apos;s.
        </p>
        <p>
          <b>Users</b> in Petbill sign in with their Petbill password and become Operators — change their roles on the
          Users screen. The person running this keeps their role.
        </p>
        <p className="text-fg-muted">
          You see exactly what would change before anything is written, and a backup is taken first. Anything entered in
          PetroPro in that period (bills, receipts, stock) is removed and replaced.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Replace from</span>
          <input
            type="date"
            value={from}
            disabled={busy || session !== null}
            onChange={(e) => setFrom(e.target.value)}
            className="rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm disabled:opacity-60"
          />
        </label>
        <label
          className={`rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white ${busy ? "pointer-events-none opacity-50" : "cursor-pointer hover:bg-primary/90"}`}
        >
          Choose Petbill folder…
          <input
            type="file"
            multiple
            className="hidden"
            disabled={busy}
            onChange={(e) => {
              void chooseFolder(e.target.files);
              e.target.value = "";
            }}
            {...{ webkitdirectory: "", directory: "" }}
          />
        </label>
      </div>

      {progress && <p className="text-sm text-fg-muted">{progress}…</p>}
      {error && <p className="text-sm text-error">{error}</p>}

      {report && (
        <div className="flex flex-col gap-3 text-sm">
          <p className={done ? "font-medium text-success" : "font-medium"}>
            {done
              ? `Done. PetroPro now holds Petbill's data from ${report.from} to ${report.to}. Backup: ${report.backup}.`
              : `Preview — Petbill's business date is ${report.to}, so ${report.from} to ${report.to} would be replaced.`}
          </p>
          <p>
            {done ? "Billing date is now " : "Billing date will be set to "}
            <b>{report.business_date}</b>, Petbill&apos;s current bill date (DATESTAT.DBF). Its stock ({report.open_day_stock}{" "}
            item{report.open_day_stock === 1 ? "" : "s"}) comes in open, so that day shows Petbill&apos;s sales so far and new
            PetroPro bills add to them. Next bill numbers ({report.next_bill_numbers.fin_year}): Cash{" "}
            <b>{report.next_bill_numbers.cash}</b>, Credit <b>{report.next_bill_numbers.credit}</b>, continuing Petbill&apos;s.
          </p>
          {blockingMissing.length > 0 && (
            <p className="text-error">
              The folder is missing {blockingMissing.join(", ")}. Those months would be left empty, so the refresh can&apos;t
              run until they&apos;re included.
            </p>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-border text-fg-muted">
                  <th className="py-1 pr-3 font-normal">From {report.from}</th>
                  <th className="py-1 pr-3 text-right font-normal">Bills</th>
                  <th className="py-1 pr-3 text-right font-normal">Bill lines</th>
                  <th className="py-1 pr-3 text-right font-normal">Stock days</th>
                  <th className="py-1 pr-3 text-right font-normal">Purchases</th>
                  <th className="py-1 pr-3 text-right font-normal">Receipts</th>
                  <th className="py-1 text-right font-normal">Mileage</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {([
                  [done ? "Removed" : "To be removed", report.removed],
                  [done ? "Now in PetroPro" : "After the refresh", report.after],
                ] as const).map(([label, c]) => (
                  <tr key={label} className="border-b border-border">
                    <td className="py-1 pr-3">{label}</td>
                    <td className="py-1 pr-3 text-right">{c.bills}</td>
                    <td className="py-1 pr-3 text-right">{c.bill_lines}</td>
                    <td className="py-1 pr-3 text-right">{c.stock_days}</td>
                    <td className="py-1 pr-3 text-right">{c.purchases}</td>
                    <td className="py-1 pr-3 text-right">{c.receipts}</td>
                    <td className="py-1 text-right">{c.mileage}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-border text-fg-muted">
                  <th className="py-1 pr-3 font-normal">Masters</th>
                  <th className="py-1 pr-3 text-right font-normal">Added</th>
                  <th className="py-1 pr-3 text-right font-normal">Updated</th>
                  <th className="py-1 text-right font-normal">Unchanged</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {report.masters.map((m) => (
                  <tr key={m.table} className="border-b border-border">
                    <td className="py-1 pr-3">{m.table}</td>
                    <td className="py-1 pr-3 text-right">{m.added}</td>
                    <td className="py-1 pr-3 text-right">{m.updated}</td>
                    <td className="py-1 text-right">{m.unchanged}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div>
            <p className="mb-1 font-medium">Users</p>
            <ul className="list-inside list-disc text-fg-muted">
              {report.users.map((u) => (
                <li key={u.user_id}>
                  <span className="font-mono text-fg">{u.user_id}</span> ({u.name}) — {u.action === "added" ? "added" : "updated"} as{" "}
                  {u.role}
                  {u.password === "legacy" ? ", signs in with their Petbill password" : u.password === "temporary" ? ", no Petbill password: reset it on Users" : ""}
                </li>
              ))}
            </ul>
            {report.user_notes.map((note) => (
              <p key={note} className="text-warning">
                {note}
              </p>
            ))}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-border text-fg-muted">
                  <th className="py-1 pr-3 font-normal">File</th>
                  <th className="py-1 pr-3 text-right font-normal">Imported</th>
                  <th className="py-1 pr-3 text-right font-normal">Value</th>
                  <th className="py-1 font-normal">Left out / notes</th>
                </tr>
              </thead>
              <tbody>
                {report.files.map((f) => (
                  <tr key={f.filename} className="border-b border-border align-top">
                    <td className="py-1 pr-3 font-mono">{f.filename}</td>
                    <td className="py-1 pr-3 text-right tabular-nums">
                      {f.imported}
                      {f.kind === "sales" ? ` bills (${f.lines} lines)` : ""}
                    </td>
                    <td className="py-1 pr-3 text-right tabular-nums">{f.amount ? money(f.amount) : "—"}</td>
                    <td className="py-1 text-fg-muted">
                      {[...f.skipped.map((s) => `${s.reason}: ${s.count}${s.examples.length ? ` (${s.examples.slice(0, 3).join(", ")})` : ""}`), ...f.notes].join(" · ") || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {preview && !done && (
            <div className="flex flex-wrap gap-2">
              <button
                onClick={commit}
                disabled={busy || blockingMissing.length > 0}
                className="rounded-lg bg-error px-4 py-2 text-sm font-medium text-white hover:bg-error/90 disabled:opacity-50"
              >
                Refresh PetroPro now
              </button>
              <button onClick={discard} disabled={busy} className="rounded-lg border border-border px-4 py-2 text-sm disabled:opacity-50">
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
