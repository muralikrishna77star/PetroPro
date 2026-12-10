"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Camera, Check, ChevronDown, Fuel, RotateCcw, Ruler } from "lucide-react";
import { api, ApiError, type DipReading, type PumpNozzle, type PumpReading, type PumpReadingContext } from "@/lib/api";
import { useRequireSession } from "@/lib/useSession";
import { Card } from "@/components/Card";
import { MeterPhoto } from "@/components/MeterPhoto";
import { cn } from "@/lib/cn";
import { compressMeterPhoto, enteredTime, litres, litresAtDip, longDate, meter, money } from "@/lib/pumpReadings";

type Tank = PumpReadingContext["tanks"][number];
type Message = { kind: "ok" | "error"; text: string } | null;

const choiceClass = (selected: boolean) =>
  cn(
    "rounded-lg border px-3 py-3 text-sm font-medium transition-colors",
    selected ? "border-primary bg-primary text-white" : "border-border bg-bg-elevated hover:bg-card-hover",
  );
const inputClass = "w-full rounded-lg border border-border bg-bg-elevated px-3 py-3 font-mono text-2xl";

/**
 * Shift readings on one screen: the attendant picks the shift once, then works down every nozzle
 * and tank. Each nozzle takes its closing meter reading and a meter photo; each tank its dip (cm,
 * or litres for a tank without a chart) and an optional photo. Each one saves on its own, so a
 * dropped connection loses one entry, not the round. The next unread one opens after each save.
 */
export default function ShiftReadingsPage() {
  const session = useRequireSession(["super_admin", "owner", "operator", "field_operator"]);
  const [ctx, setCtx] = useState<PumpReadingContext | null>(null);
  const [readings, setReadings] = useState<PumpReading[]>([]);
  const [dips, setDips] = useState<DipReading[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [shift, setShift] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [message, setMessage] = useState<Message>(null);

  const load = useCallback(async () => {
    if (!session) return;
    try {
      const context = await api.getPumpReadingContext(session.token);
      const day = await api.getPumpReadingDay(session.token, context.business_date);
      setCtx(context);
      setReadings(day.readings);
      setDips(day.dips);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : "Could not load the pumps. Check the connection and try again.");
    }
  }, [session]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading from the API, an external system
    load();
  }, [load]);

  const nozzles = useMemo(
    () => (ctx?.pumps ?? []).flatMap((p) => p.nozzles.map((n) => ({ ...n, pump_name: p.name, single: p.nozzles.length === 1 }))),
    [ctx],
  );
  const tanks = ctx?.tanks ?? [];
  const readNozzle = (id: number) => readings.find((r) => r.status === "active" && r.nozzle_id === id && r.shift === shift);
  const readTank = (code: string) => dips.find((d) => d.status === "active" && d.tank_code === code && d.shift === shift);

  // The order the attendant walks: every nozzle, then every tank.
  const keys = [...nozzles.map((n) => `n${n.id}`), ...tanks.map((t) => `t${t.code}`)];
  const isRead = (key: string) => (key.startsWith("n") ? !!readNozzle(Number(key.slice(1))) : !!readTank(key.slice(1)));
  const nextUnread = (after: string | null) => {
    const start = after ? keys.indexOf(after) + 1 : 0;
    return [...keys.slice(start), ...keys.slice(0, start)].find((k) => k !== after && !isRead(k)) ?? null;
  };

  // Opens the first nozzle or tank still to read in that shift, so the round starts at the top.
  function chooseShift(s: string) {
    setShift(s);
    setMessage(null);
    const read = (key: string) =>
      key.startsWith("n")
        ? readings.some((r) => r.status === "active" && r.nozzle_id === Number(key.slice(1)) && r.shift === s)
        : dips.some((d) => d.status === "active" && d.tank_code === key.slice(1) && d.shift === s);
    setOpen(keys.find((k) => !read(k)) ?? null);
  }

  async function afterSave(key: string, text: string) {
    setMessage({ kind: "ok", text });
    await load();
    setOpen(nextUnread(key));
  }

  async function voidOne(kind: "pump" | "dip", id: number, label: string) {
    if (!session) return;
    const reason = window.prompt(`Void ${label}? Why?`);
    if (reason === null) return;
    try {
      if (kind === "pump") await api.voidPumpReading(session.token, id, reason);
      else await api.voidDipReading(session.token, id, reason);
      setMessage({ kind: "ok", text: "Voided. You can take it again." });
      await load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not void it" });
    }
  }

  if (!session) return null;

  const nozzlesDone = shift ? nozzles.filter((n) => readNozzle(n.id)).length : 0;
  const tanksDone = shift ? tanks.filter((t) => readTank(t.code)).length : 0;
  const mine = <T extends { status: string; entered_by: string }>(rows: T[]) =>
    rows.filter((r) => r.status === "active" && (session.role !== "field_operator" || r.entered_by === session.userId));
  const myReadings = mine(readings);
  const myDips = mine(dips);
  const canVoidReading = (r: PumpReading) => r.is_latest && (session.role !== "field_operator" || r.entered_by === session.userId);

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-primary">Pump &amp; Dip Readings</h1>
        {session.role !== "field_operator" && (
          <Link href="/daily-mis" className="text-sm text-fg-muted underline">
            Daily MIS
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

      {ctx && nozzles.length === 0 && tanks.length === 0 && (
        <Card color="amber">
          <p className="text-sm">No pumps or tanks are set up yet. The owner adds them in Settings.</p>
        </Card>
      )}

      {ctx && (nozzles.length > 0 || tanks.length > 0) && (
        <Card color="orange" className="flex flex-col gap-3">
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Shift</legend>
            <div className="grid grid-cols-3 gap-2">
              {ctx.shifts.map((s) => (
                <button key={s} type="button" onClick={() => chooseShift(s)} className={choiceClass(shift === s)} aria-pressed={shift === s}>
                  {s}
                </button>
              ))}
            </div>
          </fieldset>
          {shift ? (
            <p className="text-sm text-fg-muted">
              {shift}: {nozzlesDone} of {nozzles.length} nozzles
              {tanks.length > 0 && `, ${tanksDone} of ${tanks.length} tanks`} read.
              {nozzlesDone === nozzles.length && tanksDone === tanks.length && <span className="ml-1 font-semibold text-success">All done.</span>}
            </p>
          ) : (
            <p className="text-center text-xs text-fg-muted">Choose the shift first.</p>
          )}
        </Card>
      )}

      {message && <p className={cn("text-sm", message.kind === "ok" ? "text-success" : "text-error")}>{message.text}</p>}

      {shift && nozzles.length > 0 && (
        <section aria-label="Pump meters" className="flex flex-col gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Fuel size={16} /> Pump meters
          </h2>
          {nozzles.map((n) => {
            const key = `n${n.id}`;
            const done = readNozzle(n.id);
            return (
              <Row
                key={key}
                title={n.single ? n.pump_name : `${n.pump_name} · Nozzle ${n.nozzle_no}`}
                subtitle={`${n.item_name} @ ${money(n.rate)}/L`}
                done={done ? { main: litres(done.litres), sub: meter(done.closing_reading) } : null}
                open={open === key}
                onToggle={() => setOpen(open === key ? null : key)}
              >
                <NozzleEntry
                  token={session.token}
                  nozzle={n}
                  shift={shift}
                  onSaved={(r) => afterSave(key, `Saved: ${r.pump_name}, nozzle ${r.nozzle_no}: ${litres(r.litres)}, ${money(r.amount)}.`)}
                />
              </Row>
            );
          })}
        </section>
      )}

      {shift && tanks.length > 0 && (
        <section aria-label="Tank dips" className="flex flex-col gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Ruler size={16} /> Tank dips
          </h2>
          {tanks.map((t) => {
            const key = `t${t.code}`;
            const done = readTank(t.code);
            return (
              <Row
                key={key}
                title={t.name}
                subtitle={`${t.item_name}${t.capacity_litres !== null ? ` · holds ${t.capacity_litres.toLocaleString("en-IN")} L` : ""}`}
                done={done ? { main: litres(done.litres), sub: done.dip_cm !== null ? `${done.dip_cm} cm` : "" } : null}
                open={open === key}
                onToggle={() => setOpen(open === key ? null : key)}
              >
                <DipEntry token={session.token} tank={t} shift={shift} onSaved={(d) => afterSave(key, `Saved: ${d.tank_name}: ${litres(d.litres)}.`)} />
              </Row>
            );
          })}
        </section>
      )}

      {(myReadings.length > 0 || myDips.length > 0) && (
        <Card color="zinc">
          <h2 className="mb-2 text-sm font-semibold">{session.role === "field_operator" ? "Your readings today" : "Today's readings"}</h2>
          <ul className="flex flex-col gap-2">
            {myReadings.map((r) => (
              <li key={`r${r.id}`} className="flex items-center gap-3 text-sm">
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
                {canVoidReading(r) && (
                  <button onClick={() => voidOne("pump", r.id, `${r.pump_name} nozzle ${r.nozzle_no}, ${r.shift}`)} className="text-xs text-error underline">
                    Void
                  </button>
                )}
              </li>
            ))}
            {myDips.map((d) => (
              <li key={`d${d.id}`} className="flex items-center gap-3 text-sm">
                {d.has_photo ? (
                  <MeterPhoto token={session.token} readingId={d.id} kind="dip" caption={`${d.tank_name} · ${d.shift}`} className="h-12 w-12 shrink-0" />
                ) : (
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-border text-fg-muted">
                    <Ruler size={18} />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {d.tank_name} · {d.shift}
                  </p>
                  <p className="text-xs text-fg-muted">
                    {d.dip_cm !== null && `${d.dip_cm} cm · `}
                    {litres(d.litres)} · {enteredTime(d.entered_at)}
                  </p>
                </div>
                {(session.role !== "field_operator" || d.entered_by === session.userId) && (
                  <button onClick={() => voidOne("dip", d.id, `${d.tank_name} dip, ${d.shift}`)} className="text-xs text-error underline">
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

/** One nozzle or tank in the list: a header that shows it's read, or opens its entry form. */
function Row({
  title,
  subtitle,
  done,
  open,
  onToggle,
  children,
}: {
  title: string;
  subtitle: string;
  done: { main: string; sub: string } | null;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("rounded-xl border bg-card", open ? "border-primary" : "border-border")}>
      <button
        type="button"
        onClick={done ? undefined : onToggle}
        disabled={!!done}
        aria-expanded={done ? undefined : open}
        className="flex w-full items-center gap-3 px-3 py-3 text-left"
      >
        <span
          className={cn(
            "flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
            done ? "bg-success text-white" : "border border-border text-fg-muted",
          )}
        >
          {done ? <Check size={16} /> : <ChevronDown size={16} className={cn("transition-transform", open && "rotate-180")} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{title}</span>
          <span className="block text-xs text-fg-muted">{subtitle}</span>
        </span>
        {done && (
          <span className="shrink-0 text-right">
            <span className="block text-sm font-semibold">{done.main}</span>
            <span className="block font-mono text-xs text-fg-muted">{done.sub}</span>
          </span>
        )}
      </button>
      {open && !done && <div className="border-t border-border px-3 pb-4 pt-3">{children}</div>}
    </div>
  );
}

function PhotoPicker({
  photo,
  onPhoto,
  optional,
  label,
}: {
  photo: string | null;
  onPhoto: (photo: string | null, error?: string) => void;
  optional?: boolean;
  label: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function handle(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      onPhoto(await compressMeterPhoto(file));
    } catch (err) {
      onPhoto(null, (err as Error).message || "Could not use that photo. Try again.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div>
      <p className="mb-1 text-sm font-medium">
        {label} {optional && <span className="font-normal text-fg-muted">(optional)</span>}
      </p>
      <input ref={input} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => handle(e.target.files?.[0])} />
      {photo ? (
        <div className="flex items-end gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- a data URL from the camera */}
          <img src={photo} alt={`${label} to send`} className="h-32 w-32 rounded-lg border border-border object-cover" />
          <button type="button" onClick={() => input.current?.click()} className="flex items-center gap-1 rounded-lg border border-border px-3 py-2 text-sm">
            <RotateCcw size={14} /> Retake
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => input.current?.click()}
          disabled={busy}
          className="flex w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed border-border py-5 text-sm font-medium text-fg-muted hover:bg-card-hover disabled:opacity-50"
        >
          <Camera size={20} /> {busy ? "Preparing photo…" : `Take ${label.toLowerCase()}`}
        </button>
      )}
    </div>
  );
}

function NozzleEntry({
  token,
  nozzle,
  shift,
  onSaved,
}: {
  token: string;
  nozzle: PumpNozzle;
  shift: string;
  onSaved: (reading: PumpReading) => void;
}) {
  const [closing, setClosing] = useState("");
  const [testing, setTesting] = useState("");
  const [notes, setNotes] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const closingNum = closing === "" ? NaN : Number(closing);
  const testingNum = testing === "" ? 0 : Number(testing);
  const belowOpening = Number.isFinite(closingNum) && closingNum < nozzle.next_opening;
  const computed = Number.isFinite(closingNum) ? Math.round((closingNum - nozzle.next_opening - testingNum) * 100) / 100 : null;
  const litresInvalid = computed !== null && computed < 0;
  const canSave = Number.isFinite(closingNum) && !belowOpening && !litresInvalid && testingNum >= 0 && !!photo;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!canSave || !photo) return;
    setSaving(true);
    setError(null);
    try {
      onSaved(
        await api.recordPumpReading(token, {
          nozzle_id: nozzle.id,
          shift,
          closing_reading: closingNum,
          testing_litres: testingNum || undefined,
          notes: notes.trim() || undefined,
          photo,
        }),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Not saved: no connection. Check the network and press Save again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <div className="flex justify-between rounded-lg bg-card-hover px-3 py-2 text-sm">
        <span className="text-fg-muted">Opening reading</span>
        <span className="font-mono font-semibold">{meter(nozzle.next_opening)}</span>
      </div>
      <div>
        <label htmlFor={`closing-${nozzle.id}`} className="mb-1 block text-sm font-medium">
          Closing meter reading
        </label>
        <input
          id={`closing-${nozzle.id}`}
          type="number"
          inputMode="decimal"
          step="0.01"
          min="0"
          className={inputClass}
          value={closing}
          onChange={(e) => setClosing(e.target.value)}
          placeholder={meter(nozzle.next_opening)}
          required
        />
        {belowOpening && <p className="mt-1 text-sm text-error">Lower than the opening {meter(nozzle.next_opening)}. Check the meter again.</p>}
      </div>
      <div>
        <label htmlFor={`testing-${nozzle.id}`} className="mb-1 block text-sm font-medium">
          Test litres <span className="font-normal text-fg-muted">(drawn for a pump test and put back)</span>
        </label>
        <input
          id={`testing-${nozzle.id}`}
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
      {computed !== null && !belowOpening && (
        <div className={cn("grid grid-cols-2 gap-2 rounded-lg px-3 py-3", litresInvalid ? "bg-error/10 text-error" : "bg-primary/10")}>
          <div>
            <p className="text-xs text-fg-muted">Litres sold</p>
            <p className="text-xl font-semibold">{litres(computed)}</p>
          </div>
          <div className="text-right">
            <p className="text-xs text-fg-muted">Sales amount</p>
            <p className="text-xl font-semibold">{litresInvalid ? "—" : money(computed * nozzle.rate)}</p>
          </div>
          {litresInvalid && <p className="col-span-2 text-sm">Test litres are more than the meter shows.</p>}
        </div>
      )}
      <PhotoPicker label="Meter photo" photo={photo} onPhoto={(p, err) => {
          setPhoto(p);
          setError(err ?? null);
        }} />
      <input className="rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm" placeholder="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} aria-label="Notes" />
      {error && <p className="text-sm text-error">{error}</p>}
      <button type="submit" disabled={!canSave || saving} className="rounded-lg bg-primary px-4 py-3 text-base font-medium text-white hover:bg-primary/90 disabled:opacity-50">
        {saving ? "Saving…" : "Save reading"}
      </button>
      {!photo && Number.isFinite(closingNum) && <p className="-mt-3 text-center text-xs text-fg-muted">Take the meter photo to save.</p>}
    </form>
  );
}

function DipEntry({ token, tank, shift, onSaved }: { token: string; tank: Tank; shift: string; onSaved: (dip: DipReading) => void }) {
  const charted = tank.chart.length > 0;
  const [value, setValue] = useState("");
  const [notes, setNotes] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const num = value === "" ? NaN : Number(value);
  const stock = charted ? litresAtDip(tank.chart, num) : Number.isFinite(num) ? num : null;
  const offChart = charted && Number.isFinite(num) && stock === null;
  const overCapacity = stock !== null && tank.capacity_litres !== null && stock > tank.capacity_litres;
  const canSave = Number.isFinite(num) && num >= 0 && !offChart && !overCapacity;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      onSaved(
        await api.recordDipReading(token, {
          tank_code: tank.code,
          shift,
          ...(charted ? { dip_cm: num } : { litres: num }),
          notes: notes.trim() || undefined,
          photo,
        }),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Not saved: no connection. Check the network and press Save again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <div>
        <label htmlFor={`dip-${tank.code}`} className="mb-1 block text-sm font-medium">
          {charted ? "Dip (cm)" : "Litres in the tank"}
        </label>
        <input
          id={`dip-${tank.code}`}
          type="number"
          inputMode="decimal"
          step="0.1"
          min="0"
          className={inputClass}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          required
        />
        {!charted && <p className="mt-1 text-xs text-fg-muted">This tank has no chart in PetroPro: read the litres off the printed chart.</p>}
        {offChart && <p className="mt-1 text-sm text-error">Off the tank&apos;s chart (up to {tank.chart_max_cm} cm). Check the dip.</p>}
        {overCapacity && <p className="mt-1 text-sm text-error">More than the tank holds. Check the dip.</p>}
      </div>
      {charted && stock !== null && !overCapacity && (
        <div className="grid grid-cols-2 gap-2 rounded-lg bg-primary/10 px-3 py-3">
          <div>
            <p className="text-xs text-fg-muted">Stock in tank</p>
            <p className="text-xl font-semibold">{litres(stock)}</p>
          </div>
          {tank.capacity_litres !== null && (
            <div className="text-right">
              <p className="text-xs text-fg-muted">Room left</p>
              <p className="text-xl font-semibold">{litres(tank.capacity_litres - stock)}</p>
            </div>
          )}
        </div>
      )}
      <PhotoPicker label="Dip photo" optional photo={photo} onPhoto={(p, err) => {
          setPhoto(p);
          setError(err ?? null);
        }} />
      <input className="rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm" placeholder="Notes (optional), e.g. water found" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} aria-label="Notes" />
      {error && <p className="text-sm text-error">{error}</p>}
      <button type="submit" disabled={!canSave || saving} className="rounded-lg bg-primary px-4 py-3 text-base font-medium text-white hover:bg-primary/90 disabled:opacity-50">
        {saving ? "Saving…" : "Save dip"}
      </button>
    </form>
  );
}
