"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type Item, type Tank, type TankChartPoint } from "@/lib/api";
import { Card } from "@/components/Card";
import { Combobox } from "@/components/ui/Combobox";
import { cn } from "@/lib/cn";

const inputClass = "rounded-lg border border-border px-3 py-1.5 text-sm bg-bg-elevated";

interface TankDraft {
  code: string;
  name: string;
  item_code: string;
  capacity: string;
}

const EMPTY: TankDraft = { code: "", name: "", item_code: "", capacity: "" };

/** Reads a chart pasted from a spreadsheet or the oil company's table: one row per line, the dip in
 *  cm then the litres, split by tabs, commas or spaces. Lines that aren't two numbers (headings)
 *  are skipped and counted. */
export function parseChart(text: string): { points: TankChartPoint[]; skipped: number } {
  const points: TankChartPoint[] = [];
  let skipped = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.trim().split(/[\s,;]+/).map((p) => p.replace(/[^0-9.]/g, ""));
    const [cm, litres] = parts.map(Number);
    if (parts.length >= 2 && parts[0] !== "" && parts[1] !== "" && Number.isFinite(cm) && Number.isFinite(litres)) {
      points.push({ dip_cm: cm, litres });
    } else {
      skipped += 1;
    }
  }
  return { points, skipped };
}

/** Settings: the station's tanks, each holding one fuel, with an optional calibration chart. A
 *  tank with a chart takes dips in cm; one without, in litres. */
export function TankSetup({ token }: { token: string }) {
  const [tanks, setTanks] = useState<Tank[] | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [draft, setDraft] = useState<TankDraft>(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<TankDraft>(EMPTY);
  const [chartFor, setChartFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.listTanks(token).then(setTanks).catch(() => undefined);
  }, [token]);

  useEffect(() => {
    refresh();
    api.listItems(token).then(setItems).catch(() => undefined);
  }, [token, refresh]);

  const fuelOptions = items.map((i) => ({ value: i.code, label: `${i.name} (${i.code})` }));
  const capacityOf = (text: string) => (text.trim() === "" ? null : Number(text));

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.createTank(token, { code: draft.code.trim(), name: draft.name.trim(), item_code: draft.item_code, capacity_litres: capacityOf(draft.capacity) });
      setDraft(EMPTY);
      refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not add the tank");
    }
  }

  async function save(tank: Tank, changes: Partial<{ name: string; item_code: string; capacity_litres: number | null; active: boolean }>) {
    setError(null);
    try {
      await api.updateTank(token, tank.code, {
        name: changes.name ?? tank.name,
        item_code: changes.item_code ?? tank.item_code,
        capacity_litres: changes.capacity_litres !== undefined ? changes.capacity_litres : tank.capacity_litres,
        active: changes.active ?? tank.active === 1,
      });
      setEditing(null);
      refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the tank");
    }
  }

  return (
    <Card color="teal">
      <h2 className="mb-1 text-lg font-semibold">Tanks &amp; dip charts</h2>
      <p className="mb-4 text-sm text-fg-muted">
        Each tank holds one fuel. Paste its calibration chart (dip in cm and litres, from the oil company) and staff
        enter dips in cm; PetroPro works out the litres. A tank without a chart takes dips in litres. Dips are shown
        beside book stock in the stock day-book and the Daily MIS; they never change the book figure.
      </p>

      <form onSubmit={create} className="mb-4 flex flex-wrap items-end gap-2">
        <label className="flex flex-col text-xs text-fg-muted">
          Code
          <input className={cn(inputClass, "w-20")} value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value })} required maxLength={10} />
        </label>
        <label className="flex flex-col text-xs text-fg-muted">
          Name
          <input className={cn(inputClass, "w-48")} placeholder="e.g. Tank 1 - Diesel" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required maxLength={40} />
        </label>
        <label className="flex w-56 flex-col text-xs text-fg-muted">
          Fuel
          <Combobox options={fuelOptions} value={draft.item_code} onChange={(v) => setDraft({ ...draft, item_code: v })} placeholder="Diesel, petrol..." />
        </label>
        <label className="flex flex-col text-xs text-fg-muted">
          Capacity (L)
          <input type="number" min="0" step="1" inputMode="numeric" className={cn(inputClass, "w-28")} value={draft.capacity} onChange={(e) => setDraft({ ...draft, capacity: e.target.value })} />
        </label>
        <button className="rounded-lg bg-primary px-3 py-1.5 text-sm text-white">Add tank</button>
      </form>
      {error && <p className="mb-3 text-sm text-error">{error}</p>}

      {tanks?.length === 0 && <p className="text-sm text-fg-muted">No tanks yet.</p>}
      <ul className="flex flex-col gap-3 text-sm">
        {(tanks ?? []).map((t) => (
          <li key={t.code} className={cn("rounded-lg bg-card-hover p-3", t.active !== 1 && "opacity-60")}>
            {editing === t.code ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  save(t, { name: editDraft.name.trim(), item_code: editDraft.item_code, capacity_litres: capacityOf(editDraft.capacity) });
                }}
                className="flex flex-wrap items-end gap-2"
              >
                <span className="pb-2 font-mono text-xs">{t.code}</span>
                <input className={cn(inputClass, "w-48")} value={editDraft.name} onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })} required maxLength={40} aria-label="Tank name" />
                <div className="w-56">
                  <Combobox options={fuelOptions} value={editDraft.item_code} onChange={(v) => setEditDraft({ ...editDraft, item_code: v })} aria-label="Fuel" />
                </div>
                <input type="number" min="0" className={cn(inputClass, "w-28")} value={editDraft.capacity} onChange={(e) => setEditDraft({ ...editDraft, capacity: e.target.value })} aria-label="Capacity in litres" placeholder="Capacity (L)" />
                <button className="rounded-lg bg-primary px-3 py-1.5 text-white">Save</button>
                <button type="button" onClick={() => setEditing(null)} className="text-xs text-fg-muted underline">
                  Cancel
                </button>
              </form>
            ) : (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="font-semibold">
                  {t.name} <span className="font-mono text-xs font-normal text-fg-muted">{t.code}</span>
                </span>
                <span>{t.item_name}</span>
                <span className="text-fg-muted">{t.capacity_litres !== null ? `${t.capacity_litres.toLocaleString("en-IN")} L` : "capacity not set"}</span>
                <span className={t.chart_points > 0 ? "text-success" : "text-fg-muted"}>
                  {t.chart_points > 0 ? `Chart: ${t.chart_points} rows, up to ${t.chart_max_cm} cm` : "No chart: dips in litres"}
                </span>
                {t.active !== 1 && <span className="text-xs text-warning">stopped</span>}
                <span className="ml-auto flex gap-3 text-xs">
                  <button
                    onClick={() => {
                      setEditing(t.code);
                      setEditDraft({ code: t.code, name: t.name, item_code: t.item_code, capacity: t.capacity_litres?.toString() ?? "" });
                    }}
                    className="text-primary underline"
                  >
                    Edit
                  </button>
                  <button onClick={() => setChartFor(chartFor === t.code ? null : t.code)} className="text-primary underline">
                    {t.chart_points > 0 ? "Chart" : "Add chart"}
                  </button>
                  <button onClick={() => save(t, { active: t.active !== 1 })} className="text-fg-muted underline">
                    {t.active === 1 ? "Stop using" : "Put back in use"}
                  </button>
                </span>
              </div>
            )}
            {chartFor === t.code && (
              <ChartEditor
                token={token}
                tank={t}
                onSaved={() => {
                  setChartFor(null);
                  refresh();
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ChartEditor({ token, tank, onSaved }: { token: string; tank: Tank; onSaved: () => void }) {
  const [text, setText] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .getTankChart(token, tank.code)
      .then((points) => setText(points.map((p) => `${p.dip_cm}\t${p.litres}`).join("\n")))
      .catch(() => undefined)
      .finally(() => setLoaded(true));
  }, [token, tank.code]);

  const { points, skipped } = parseChart(text);

  async function save(next: TankChartPoint[]) {
    setSaving(true);
    setError(null);
    try {
      await api.saveTankChart(token, tank.code, next);
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the chart");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-3 border-t border-border pt-3">
      <p className="mb-2 text-xs text-fg-muted">
        One row per line: dip in cm, then litres. Paste straight from a spreadsheet. Between two rows, litres are worked
        out in a straight line.
      </p>
      <textarea
        className={cn(inputClass, "h-48 w-full font-mono")}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={"0\t0\n10\t412\n20\t1180\n..."}
        disabled={!loaded}
        aria-label={`Calibration chart for ${tank.name}`}
      />
      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
        <span className="text-fg-muted">
          {points.length} rows
          {points.length > 0 && `, ${Math.min(...points.map((p) => p.dip_cm))} to ${Math.max(...points.map((p) => p.dip_cm))} cm`}
          {skipped > 0 && ` · ${skipped} line${skipped === 1 ? "" : "s"} skipped (not two numbers)`}
        </span>
        <button
          type="button"
          disabled={saving || points.length < 2}
          onClick={() => save(points)}
          className="rounded-lg bg-primary px-3 py-1.5 text-sm text-white disabled:opacity-50"
        >
          Save chart
        </button>
        {tank.chart_points > 0 && (
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              if (window.confirm(`Remove ${tank.name}'s chart? Dips will then be entered in litres.`)) save([]);
            }}
            className="text-fg-muted underline"
          >
            Remove chart
          </button>
        )}
      </div>
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
    </div>
  );
}
