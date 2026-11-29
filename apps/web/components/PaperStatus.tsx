"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PaperState, TerminalPrinterSettings } from "@petropro/shared-types";
import { api, ApiError } from "@/lib/api";
import { bridgeTarget, getTerminalId, isContinuous, PAPER_CHANGED, paperAction, paperStatus } from "@/lib/printing";
import { PRINT_SETTINGS_CHANGED } from "@/components/PrintStationRunner";
import { Button } from "@/components/ui/Button";

const REFRESH_MS = 30_000;

const STATES: Record<PaperState, { text: string; tone: string }> = {
  ready: { text: "Next bill's outlet heading is on the paper.", tone: "text-success" },
  none: { text: "No outlet heading on the paper. Prepare paper now, or the next bill prints its own heading first.", tone: "text-fg-muted" },
  unknown: { text: "Paper position unknown: the last print may not have finished. Check the printer, then say what's on the paper.", tone: "text-warning" },
};

function messageOf(err: unknown, fallback: string): string {
  return err instanceof ApiError || err instanceof Error ? err.message : fallback;
}

/**
 * Continuous dot-matrix paper on this terminal: whether the outlet heading for the next bill is
 * loaded, and the controls to prepare or correct it. The print bridge driving the printer keeps the
 * state, so every browser on this computer sees the same. Nothing here makes or changes a bill.
 * Renders nothing unless this terminal prints on continuous paper through the bridge.
 *
 * `settings` shows a form's unsaved settings (Printer Settings, admins only); without it, this
 * terminal's saved settings are used. `calibrate` adds the tear-bar ruler.
 */
export function PaperStatus({ token, settings: formSettings, calibrate = false }: { token: string; settings?: TerminalPrinterSettings; calibrate?: boolean }) {
  const [saved, setSaved] = useState<TerminalPrinterSettings | null>(null);
  const [paper, setPaper] = useState<PaperState | null>(null);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [working, setWorking] = useState(false);

  const settings = formSettings ?? saved;
  const shown = settings !== null && isContinuous(settings);
  // Which physical printer this is. The bridge is asked again only when that changes, not on every
  // keystroke in Printer Settings.
  const printerKey = shown ? JSON.stringify(bridgeTarget(settings)) : null;
  const latest = useRef(settings);
  useEffect(() => {
    latest.current = settings;
  });

  useEffect(() => {
    if (formSettings) return;
    let cancelled = false;
    const load = () =>
      api.getTerminalPrinter(token, getTerminalId()).then(
        (s) => !cancelled && setSaved(s),
        () => undefined,
      );
    void load();
    window.addEventListener(PRINT_SETTINGS_CHANGED, load);
    return () => {
      cancelled = true;
      window.removeEventListener(PRINT_SETTINGS_CHANGED, load);
    };
  }, [formSettings, token]);

  const refresh = useCallback(async () => {
    const current = latest.current;
    if (!printerKey || !current) return;
    try {
      setPaper(await paperStatus(current));
      setBridgeError(null);
    } catch (err) {
      setPaper(null);
      setBridgeError(messageOf(err, "The print bridge didn't answer"));
    }
  }, [printerKey]);

  useEffect(() => {
    if (!printerKey) return;
    void refresh();
    const onChange = () => void refresh();
    window.addEventListener(PAPER_CHANGED, onChange);
    window.addEventListener("focus", onChange);
    const timer = setInterval(onChange, REFRESH_MS);
    return () => {
      window.removeEventListener(PAPER_CHANGED, onChange);
      window.removeEventListener("focus", onChange);
      clearInterval(timer);
    };
  }, [refresh, printerKey]);

  if (!shown || !settings) return null;

  async function bytes() {
    return api.getPaperBytes(token, formSettings ? { settings: formSettings } : { terminal_id: getTerminalId() });
  }

  async function run(label: string, action: () => Promise<PaperState>, done: string) {
    setWorking(true);
    setMessage(null);
    try {
      setPaper(await action());
      setBridgeError(null);
      setMessage({ ok: true, text: done });
    } catch (err) {
      setMessage({ ok: false, text: `${label}: ${messageOf(err, "it didn't work")}` });
      void refresh();
    } finally {
      setWorking(false);
    }
  }

  function prepare() {
    if (paper === "ready" && !window.confirm("A heading is already on the paper. Print another one? Only do this if it isn't there.")) return;
    void run("Prepare paper", async () => paperAction(settings!, "prepare", (await bytes()).prepare_base64), "Outlet heading submitted to the printer. Check it's on the paper.");
  }

  function reset() {
    if (!window.confirm("Reset paper: the paper in the printer has no heading for the next bill (new paper, a jam, or a failed print). The next bill will print its own heading first. Continue?")) return;
    void run("Reset paper", () => paperAction(settings!, "reset"), "Reset. Prepare paper now, or the next bill prints its own heading.");
  }

  function confirmHeading() {
    void run("Heading is on the paper", () => paperAction(settings!, "mark_ready"), "Recorded: the next bill uses the heading on the paper.");
  }

  function ruler() {
    void run("Tear-bar ruler", async () => paperAction(settings!, "ruler", (await bytes()).ruler_base64), "Ruler submitted. Read the number at the tear bar; the paper now has no heading.");
  }

  const state = paper ? STATES[paper] : null;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-3 text-sm" data-testid="paper-status">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">Continuous paper</span>
        {bridgeError ? (
          <span role="alert" className="text-error">
            {bridgeError}
          </span>
        ) : state ? (
          <span role="status" className={state.tone}>
            <span className="text-fg-muted">Print bridge connected. </span>
            {state.text}
          </span>
        ) : (
          <span className="text-fg-muted">Checking the print bridge...</span>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={paper === "ready" ? "outline" : "primary"} onClick={prepare} disabled={working}>
          Prepare paper / Print outlet heading
        </Button>
        {paper === "unknown" && (
          <Button size="sm" variant="outline" onClick={confirmHeading} disabled={working}>
            Heading is on the paper
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={reset} disabled={working}>
          Reset paper
        </Button>
        {calibrate && (
          <Button size="sm" variant="outline" onClick={ruler} disabled={working}>
            Print tear-bar ruler
          </Button>
        )}
        {bridgeError && (
          <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={working}>
            Check again
          </Button>
        )}
      </div>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={message.ok ? "text-success" : "text-error"}>
          {message.text}
        </p>
      )}
    </div>
  );
}
