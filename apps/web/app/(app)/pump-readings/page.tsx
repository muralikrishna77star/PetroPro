"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { api, ApiError, type PumpReading, type PumpReadingDay } from "@/lib/api";
import { useRequireSession } from "@/lib/useSession";
import { Card } from "@/components/Card";
import { MeterPhoto } from "@/components/MeterPhoto";
import { cn } from "@/lib/cn";
import { enteredTime, litres, longDate, meter, money } from "@/lib/pumpReadings";

/** Readings come in from the forecourt while this is open elsewhere, so it refreshes itself. */
const REFRESH_MS = 60_000;

/**
 * Pump Readings: for the owner or cashier, at the counter or away from the station. A business
 * date's meter readings with their photos, the fuel the meters say was sold against what was
 * billed, and the nozzles still waiting for a reading.
 */
export default function PumpReadingsPage() {
  const session = useRequireSession(["super_admin", "owner", "operator"]);
  const [date, setDate] = useState<string | undefined>(undefined);
  const [day, setDay] = useState<PumpReadingDay | null>(null);
  const [shiftFilter, setShiftFilter] = useState("");
  const [showVoided, setShowVoided] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const result = await api.getPumpReadingDay(session.token, date);
      setDay(result);
      setError(null);
      if (!date) setDate(result.business_date);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load the readings");
    } finally {
      setLoading(false);
    }
  }, [session, date]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading from the API, an external system
    load();
    const interval = setInterval(load, REFRESH_MS);
    return () => clearInterval(interval);
  }, [load]);

  async function handleVoid(reading: PumpReading) {
    if (!session) return;
    const reason = window.prompt(`Void ${reading.pump_name} nozzle ${reading.nozzle_no}, ${reading.shift}? Why?`);
    if (reason === null) return;
    try {
      await api.voidPumpReading(session.token, reading.id, reason);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not void the reading");
    }
  }

  if (!session) return null;

  const shifts = [...new Set(day?.readings.map((r) => r.shift) ?? [])];
  const shown = (day?.readings ?? []).filter(
    (r) => (showVoided || r.status === "active") && (!shiftFilter || r.shift === shiftFilter),
  );
  const totalLitres = day?.reconciliation.reduce((s, r) => s + r.meter_litres, 0) ?? 0;
  const totalAmount = day?.reconciliation.reduce((s, r) => s + r.meter_amount, 0) ?? 0;
  const voidedCount = day?.readings.filter((r) => r.status === "void").length ?? 0;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-primary">Pump Readings</h1>
          {day && <p className="text-sm text-fg-muted">{longDate(day.business_date)}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="Business date"
            className="rounded-lg border border-border bg-bg-elevated px-3 py-1.5 text-sm"
            value={date ?? ""}
            onChange={(e) => e.target.value && setDate(e.target.value)}
          />
          <button
            onClick={load}
            disabled={loading}
            aria-label="Refresh"
            className="rounded-lg border border-border p-2 disabled:opacity-50"
          >
            <RefreshCw size={16} className={cn(loading && "animate-spin")} />
          </button>
          <Link href="/pump-readings/new" className="rounded-lg bg-primary px-3 py-1.5 text-sm text-white">
            Enter a reading
          </Link>
        </div>
      </div>

      {error && <p className="text-sm text-error">{error}</p>}

      {day && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            <Card color="orange">
              <p className="text-xs text-fg-muted">Meter sales</p>
              <p className="text-xl font-semibold">{litres(totalLitres)}</p>
            </Card>
            <Card color="orange">
              <p className="text-xs text-fg-muted">Meter amount</p>
              <p className="text-xl font-semibold">{money(totalAmount)}</p>
            </Card>
            <Card color="orange" className="col-span-2 md:col-span-1">
              <p className="text-xs text-fg-muted">Readings</p>
              <p className="text-xl font-semibold">
                {day.readings.length - voidedCount}
                {voidedCount > 0 && <span className="ml-2 text-sm font-normal text-fg-muted">+{voidedCount} voided</span>}
              </p>
            </Card>
          </div>

          {day.reconciliation.length > 0 && (
            <Card color="violet">
              <h2 className="mb-1 font-semibold">Meter against bills</h2>
              <p className="mb-3 text-sm text-fg-muted">
                Fuel the pump meters show as sold, against fuel billed on this date (cancelled bills left out). The
                difference is fuel that left the pumps without a bill, usually counter cash sales.
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-left text-xs text-fg-muted">
                      <th className="py-1 pr-3">Fuel</th>
                      <th className="py-1 pr-3 text-right">Meter</th>
                      <th className="py-1 pr-3 text-right">Billed</th>
                      <th className="py-1 text-right">Not billed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {day.reconciliation.map((r) => (
                      <tr key={r.item_code} className="border-b border-border/50 align-top">
                        <td className="py-2 pr-3 font-medium">{r.item_name}</td>
                        <td className="py-2 pr-3 text-right">
                          {litres(r.meter_litres)}
                          <span className="block text-xs text-fg-muted">{money(r.meter_amount)}</span>
                        </td>
                        <td className="py-2 pr-3 text-right">
                          {litres(r.billed_litres)}
                          <span className="block text-xs text-fg-muted">{money(r.billed_amount)}</span>
                        </td>
                        <td className={cn("py-2 text-right font-semibold", r.unbilled_litres < 0 && "text-error")}>
                          {litres(r.unbilled_litres)}
                          <span className="block text-xs font-normal text-fg-muted">{money(r.unbilled_amount)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {day.reconciliation.some((r) => r.unbilled_litres < 0) && (
                <p className="mt-2 text-xs text-error">
                  A negative figure means more was billed than the meters show: a reading is missing or wrong, or a
                  bill was keyed against the wrong fuel.
                </p>
              )}
            </Card>
          )}

          {day.missing.length > 0 && (
            <Card color="amber">
              <h2 className="mb-2 font-semibold">Not read yet</h2>
              <ul className="flex flex-col gap-1 text-sm">
                {day.missing.map((m) => (
                  <li key={m.shift}>
                    <span className="font-medium">{m.shift}:</span>{" "}
                    {m.nozzles.map((n) => `${n.pump_name} N${n.nozzle_no}`).join(", ")}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {["", ...shifts].map((s) => (
              <button
                key={s || "all"}
                onClick={() => setShiftFilter(s)}
                className={cn(
                  "rounded-full border px-3 py-1 text-sm",
                  shiftFilter === s ? "border-primary bg-primary text-white" : "border-border",
                )}
              >
                {s || "All shifts"}
              </button>
            ))}
            {voidedCount > 0 && (
              <label className="ml-auto flex items-center gap-2 text-sm text-fg-muted">
                <input type="checkbox" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} />
                Show voided
              </label>
            )}
          </div>

          {shown.length === 0 ? (
            <p className="text-sm text-fg-muted">No readings for this date yet.</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {shown.map((r) => {
                const caption = `${r.pump_name} · nozzle ${r.nozzle_no} · ${r.shift} · closing ${meter(r.closing_reading)}`;
                const voided = r.status === "void";
                return (
                  <Card key={r.id} color={voided ? "zinc" : "orange"} className={cn("flex flex-col gap-3", voided && "opacity-60")}>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold">
                          {r.pump_name} · Nozzle {r.nozzle_no}
                        </p>
                        <p className="text-xs text-fg-muted">
                          {r.item_name} · {r.shift}
                        </p>
                      </div>
                      {voided ? (
                        <span className="rounded-full bg-error/10 px-2 py-0.5 text-xs text-error">void</span>
                      ) : (
                        r.is_latest && (
                          <button onClick={() => handleVoid(r)} className="text-xs text-error underline">
                            Void
                          </button>
                        )
                      )}
                    </div>
                    <MeterPhoto token={session.token} readingId={r.id} caption={caption} className="aspect-[4/3] w-full" />
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-sm">
                      <dt className="text-fg-muted">Opening</dt>
                      <dd className="text-right font-mono">{meter(r.opening_reading)}</dd>
                      <dt className="text-fg-muted">Closing</dt>
                      <dd className="text-right font-mono">{meter(r.closing_reading)}</dd>
                      {r.testing_litres > 0 && (
                        <>
                          <dt className="text-fg-muted">Test</dt>
                          <dd className="text-right">{litres(r.testing_litres)}</dd>
                        </>
                      )}
                      <dt className="text-fg-muted">Litres</dt>
                      <dd className="text-right font-semibold">{litres(r.litres)}</dd>
                      <dt className="text-fg-muted">Amount @ {money(r.rate)}</dt>
                      <dd className="text-right font-semibold">{money(r.amount)}</dd>
                    </dl>
                    <p className="text-xs text-fg-muted">
                      {r.entered_by_name ?? r.entered_by} · {enteredTime(r.entered_at)}
                      {r.notes && <span className="block italic">“{r.notes}”</span>}
                      {voided && (
                        <span className="block text-error">
                          Voided by {r.voided_by}
                          {r.voided_at && ` at ${enteredTime(r.voided_at)}`}: {r.void_reason}
                        </span>
                      )}
                    </p>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
