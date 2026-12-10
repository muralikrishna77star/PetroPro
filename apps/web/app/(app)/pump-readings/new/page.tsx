"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Camera, Check, RotateCcw } from "lucide-react";
import { api, ApiError, type PumpReading, type PumpReadingContext } from "@/lib/api";
import { useRequireSession } from "@/lib/useSession";
import { Card } from "@/components/Card";
import { MeterPhoto } from "@/components/MeterPhoto";
import { cn } from "@/lib/cn";
import { compressMeterPhoto, enteredTime, litres, longDate, meter, money } from "@/lib/pumpReadings";

const choiceClass = (selected: boolean) =>
  cn(
    "rounded-lg border px-3 py-3 text-sm font-medium transition-colors",
    selected ? "border-primary bg-primary text-white" : "border-border bg-bg-elevated hover:bg-card-hover",
  );

/**
 * Pump Reading: an attendant picks the shift, pump and nozzle, types the closing meter reading and
 * photographs the meter. Litres and amount are worked out as they type; the server works them out
 * again from the same opening and rate when the reading is saved.
 */
export default function PumpReadingEntryPage() {
  const session = useRequireSession(["super_admin", "owner", "operator", "field_operator"]);
  const [ctx, setCtx] = useState<PumpReadingContext | null>(null);
  const [readings, setReadings] = useState<PumpReading[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [shift, setShift] = useState("");
  const [pumpCode, setPumpCode] = useState("");
  const [nozzleId, setNozzleId] = useState<number | null>(null);
  const [closing, setClosing] = useState("");
  const [testing, setTesting] = useState("");
  const [notes, setNotes] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [saved, setSaved] = useState<PumpReading | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    if (!session) return;
    try {
      const context = await api.getPumpReadingContext(session.token);
      const day = await api.getPumpReadingDay(session.token, context.business_date);
      setCtx(context);
      setReadings(day.readings);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : "Could not load the pumps. Check the connection and try again.");
    }
  }, [session]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading from the API, an external system
    load();
  }, [load]);

  const pump = ctx?.pumps.find((p) => p.code === pumpCode);
  // One nozzle on the pump: it's the one, no need to ask.
  const nozzle = pump?.nozzles.length === 1 ? pump.nozzles[0] : pump?.nozzles.find((n) => n.id === nozzleId);

  const done = useMemo(
    () => new Set(readings.filter((r) => r.status === "active").map((r) => `${r.nozzle_id}|${r.shift}`)),
    [readings],
  );
  const isDone = (id: number) => shift !== "" && done.has(`${id}|${shift}`);
  const alreadyRead = nozzle ? isDone(nozzle.id) : false;

  const closingNum = closing === "" ? NaN : Number(closing);
  const testingNum = testing === "" ? 0 : Number(testing);
  const computedLitres = nozzle && Number.isFinite(closingNum) ? Math.round((closingNum - nozzle.next_opening - testingNum) * 100) / 100 : null;
  const belowOpening = nozzle !== undefined && Number.isFinite(closingNum) && closingNum < nozzle.next_opening;
  const litresInvalid = computedLitres !== null && computedLitres < 0;

  const canSubmit =
    !!nozzle && shift !== "" && Number.isFinite(closingNum) && !belowOpening && !litresInvalid && testingNum >= 0 && !!photo && !alreadyRead;

  function choosePump(code: string) {
    setPumpCode(code);
    setNozzleId(null);
    setClosing("");
    setMessage(null);
    setSaved(null);
  }

  async function handlePhoto(file: File | undefined) {
    if (!file) return;
    setPhotoBusy(true);
    setMessage(null);
    try {
      setPhoto(await compressMeterPhoto(file));
    } catch (err) {
      setMessage({ kind: "error", text: (err as Error).message || "Could not use that photo. Try again." });
    } finally {
      setPhotoBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !nozzle || !photo || !canSubmit) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const reading = await api.recordPumpReading(session.token, {
        nozzle_id: nozzle.id,
        shift,
        closing_reading: closingNum,
        testing_litres: testingNum || undefined,
        notes: notes.trim() || undefined,
        photo,
      });
      setSaved(reading);
      setClosing("");
      setTesting("");
      setNotes("");
      setPhoto(null);
      setPumpCode("");
      setNozzleId(null);
      await load();
    } catch (err) {
      setMessage({
        kind: "error",
        text: err instanceof ApiError ? err.message : "Not saved: no connection. Check the network and press Save again.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVoid(reading: PumpReading) {
    if (!session) return;
    const reason = window.prompt(`Void ${reading.pump_name} nozzle ${reading.nozzle_no}, ${reading.shift}? Why?`);
    if (reason === null) return;
    try {
      await api.voidPumpReading(session.token, reading.id, reason);
      setSaved(null);
      setMessage({ kind: "ok", text: "Reading voided. You can take it again." });
      await load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not void the reading" });
    }
  }

  if (!session) return null;

  const myReadings = readings.filter((r) => r.status === "active" && (session.role !== "field_operator" || r.entered_by === session.userId));
  const canVoid = (r: PumpReading) => r.is_latest && (session.role !== "field_operator" || r.entered_by === session.userId);

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-primary">Pump Reading</h1>
        {session.role !== "field_operator" && (
          <Link href="/pump-readings" className="text-sm text-fg-muted underline">
            All readings
          </Link>
        )}
      </div>

      {loadError && (
        <Card color="error">
          <p className="text-sm text-error">{loadError}</p>
          <button onClick={load} className="mt-2 rounded-lg border border-border px-3 py-1.5 text-sm">
            Try again
          </button>
        </Card>
      )}

      {ctx && (
        <div className="rounded-lg border border-border bg-card px-3 py-2 text-sm">
          <p className="font-semibold">{ctx.station_name}</p>
          <p className="text-fg-muted">Business date: {longDate(ctx.business_date)}</p>
        </div>
      )}

      {saved && (
        <Card color="emerald">
          <p className="flex items-center gap-2 font-semibold text-success">
            <Check size={18} /> Saved: {saved.pump_name}, nozzle {saved.nozzle_no}, {saved.shift}
          </p>
          <dl className="mt-2 grid grid-cols-2 gap-1 text-sm">
            <dt className="text-fg-muted">Opening</dt>
            <dd className="text-right font-mono">{meter(saved.opening_reading)}</dd>
            <dt className="text-fg-muted">Closing</dt>
            <dd className="text-right font-mono">{meter(saved.closing_reading)}</dd>
            <dt className="text-fg-muted">Litres</dt>
            <dd className="text-right font-semibold">{litres(saved.litres)}</dd>
            <dt className="text-fg-muted">Amount @ {money(saved.rate)}</dt>
            <dd className="text-right font-semibold">{money(saved.amount)}</dd>
          </dl>
        </Card>
      )}

      {ctx && ctx.pumps.length === 0 && (
        <Card color="amber">
          <p className="text-sm">
            No pumps are set up with nozzles yet. The owner adds them in Settings → Pumps &amp; nozzles.
          </p>
        </Card>
      )}

      {ctx && ctx.pumps.length > 0 && (
        <Card color="orange" as="form" onSubmit={handleSubmit} className="flex flex-col gap-5">
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Shift</legend>
            <div className="grid grid-cols-3 gap-2">
              {ctx.shifts.map((s) => (
                <button key={s} type="button" onClick={() => setShift(s)} className={choiceClass(shift === s)} aria-pressed={shift === s}>
                  {s}
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend className="mb-2 text-sm font-medium">Pump number</legend>
            <div className="grid grid-cols-3 gap-2">
              {ctx.pumps.map((p) => {
                const allDone = shift !== "" && p.nozzles.every((n) => isDone(n.id));
                return (
                  <button
                    key={p.code}
                    type="button"
                    onClick={() => choosePump(p.code)}
                    className={cn(choiceClass(pumpCode === p.code), "relative")}
                    aria-pressed={pumpCode === p.code}
                  >
                    {p.name}
                    {allDone && <Check size={14} className="absolute right-1 top-1 text-success" aria-label="read" />}
                  </button>
                );
              })}
            </div>
          </fieldset>

          {pump && pump.nozzles.length > 1 && (
            <fieldset>
              <legend className="mb-2 text-sm font-medium">Nozzle</legend>
              <div className="grid grid-cols-2 gap-2">
                {pump.nozzles.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => {
                      setNozzleId(n.id);
                      setClosing("");
                    }}
                    className={cn(choiceClass(nozzle?.id === n.id), "relative text-left")}
                    aria-pressed={nozzle?.id === n.id}
                  >
                    Nozzle {n.nozzle_no}
                    <span className="block text-xs font-normal opacity-80">{n.item_name}</span>
                    {isDone(n.id) && <Check size={14} className="absolute right-1 top-1 text-success" aria-label="read" />}
                  </button>
                ))}
              </div>
            </fieldset>
          )}

          {nozzle && (
            <>
              <div className="rounded-lg bg-card-hover px-3 py-2 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="shrink-0 text-fg-muted">Nozzle {nozzle.nozzle_no}</span>
                  <span className="text-right font-medium">
                    {nozzle.item_name} @ {money(nozzle.rate)}/L
                  </span>
                </div>
                <div className="mt-1 flex justify-between">
                  <span className="text-fg-muted">Opening reading</span>
                  <span className="font-mono font-semibold">{meter(nozzle.next_opening)}</span>
                </div>
              </div>

              {alreadyRead && (
                <p className="text-sm text-warning">
                  This nozzle already has a {shift} reading today. Void it below to take it again.
                </p>
              )}

              <div>
                <label htmlFor="closing" className="mb-1 block text-sm font-medium">
                  Closing meter reading
                </label>
                <input
                  id="closing"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  className="w-full rounded-lg border border-border bg-bg-elevated px-3 py-3 font-mono text-2xl"
                  value={closing}
                  onChange={(e) => setClosing(e.target.value)}
                  placeholder={meter(nozzle.next_opening)}
                  required
                />
                {belowOpening && (
                  <p className="mt-1 text-sm text-error">
                    Lower than the opening {meter(nozzle.next_opening)}. Check the meter again.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="testing" className="mb-1 block text-sm font-medium">
                  Test litres <span className="font-normal text-fg-muted">(fuel drawn for a pump test and put back)</span>
                </label>
                <input
                  id="testing"
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  className="w-32 rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm"
                  value={testing}
                  onChange={(e) => setTesting(e.target.value)}
                  placeholder="0"
                />
              </div>

              {computedLitres !== null && !belowOpening && (
                <div
                  className={cn(
                    "grid grid-cols-2 gap-2 rounded-lg px-3 py-3",
                    litresInvalid ? "bg-error/10 text-error" : "bg-primary/10",
                  )}
                >
                  <div>
                    <p className="text-xs text-fg-muted">Litres sold</p>
                    <p className="text-xl font-semibold">{litres(computedLitres)}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-fg-muted">Sales amount</p>
                    <p className="text-xl font-semibold">{litresInvalid ? "—" : money(computedLitres * nozzle.rate)}</p>
                  </div>
                  {litresInvalid && <p className="col-span-2 text-sm">Test litres are more than the meter shows.</p>}
                </div>
              )}

              <div>
                <p className="mb-1 text-sm font-medium">Meter photo</p>
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => handlePhoto(e.target.files?.[0])}
                />
                {photo ? (
                  <div className="flex items-end gap-3">
                    {/* eslint-disable-next-line @next/next/no-img-element -- a data URL from the camera */}
                    <img src={photo} alt="Meter photo to send" className="h-32 w-32 rounded-lg border border-border object-cover" />
                    <button
                      type="button"
                      onClick={() => fileInput.current?.click()}
                      className="flex items-center gap-1 rounded-lg border border-border px-3 py-2 text-sm"
                    >
                      <RotateCcw size={14} /> Retake
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => fileInput.current?.click()}
                    disabled={photoBusy}
                    className="flex w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed border-border py-6 text-sm font-medium text-fg-muted hover:bg-card-hover disabled:opacity-50"
                  >
                    <Camera size={20} /> {photoBusy ? "Preparing photo…" : "Take meter photo"}
                  </button>
                )}
              </div>

              <div>
                <label htmlFor="notes" className="mb-1 block text-sm font-medium">
                  Notes <span className="font-normal text-fg-muted">(optional)</span>
                </label>
                <input
                  id="notes"
                  className="w-full rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  maxLength={500}
                />
              </div>
            </>
          )}

          {message && <p className={cn("text-sm", message.kind === "ok" ? "text-success" : "text-error")}>{message.text}</p>}

          <button
            type="submit"
            disabled={!canSubmit || submitting}
            className="rounded-lg bg-primary px-4 py-3 text-base font-medium text-white transition-colors hover:bg-primary/90 disabled:opacity-50"
          >
            {submitting ? "Saving…" : "Save reading"}
          </button>
          {!canSubmit && nozzle && shift !== "" && !photo && !alreadyRead && (
            <p className="-mt-3 text-center text-xs text-fg-muted">Take the meter photo to save.</p>
          )}
          {!shift && <p className="-mt-3 text-center text-xs text-fg-muted">Choose the shift first.</p>}
        </Card>
      )}

      {myReadings.length > 0 && (
        <Card color="zinc">
          <h2 className="mb-2 text-sm font-semibold">
            {session.role === "field_operator" ? "Your readings today" : "Today's readings"}
          </h2>
          <ul className="flex flex-col gap-2">
            {myReadings.map((r) => (
              <li key={r.id} className="flex items-center gap-3 text-sm">
                <MeterPhoto
                  token={session.token}
                  readingId={r.id}
                  caption={`${r.pump_name} · nozzle ${r.nozzle_no} · ${r.shift} · ${meter(r.closing_reading)}`}
                  className="h-12 w-12 shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {r.pump_name} · N{r.nozzle_no} · {r.shift}
                  </p>
                  <p className="text-xs text-fg-muted">
                    {litres(r.litres)} · {money(r.amount)} · {enteredTime(r.entered_at)}
                  </p>
                </div>
                {canVoid(r) && (
                  <button onClick={() => handleVoid(r)} className="text-xs text-error underline">
                    Void
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
