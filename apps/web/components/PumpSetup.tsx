"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type Item, type Pump, type PumpNozzle } from "@/lib/api";
import { Card } from "@/components/Card";
import { Combobox } from "@/components/ui/Combobox";
import { cn } from "@/lib/cn";

const inputClass = "rounded-lg border border-border px-3 py-1.5 text-sm bg-bg-elevated";

interface NozzleDraft {
  nozzle_no: string;
  item_code: string;
  opening_meter: string;
}

const EMPTY_DRAFT: NozzleDraft = { nozzle_no: "", item_code: "", opening_meter: "" };

/** Settings: the station's pumps, the nozzles on each (one meter, one fuel), and the shift names
 *  readings are taken in. Feeds the Pump Reading screen and the pump pickers on billing. */
export function PumpSetup({ token }: { token: string }) {
  const [pumps, setPumps] = useState<Pump[]>([]);
  const [nozzles, setNozzles] = useState<PumpNozzle[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [editingPump, setEditingPump] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const [editingNozzle, setEditingNozzle] = useState<number | null>(null);
  const [draft, setDraft] = useState<NozzleDraft>(EMPTY_DRAFT);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.listPumps(token).then(setPumps).catch(() => undefined);
    api.listNozzles(token).then(setNozzles).catch(() => undefined);
  }, [token]);

  useEffect(() => {
    refresh();
    api.listItems(token).then(setItems).catch(() => undefined);
  }, [token, refresh]);

  async function run(action: () => Promise<unknown>, fallback: string): Promise<boolean> {
    setError(null);
    try {
      await action();
      refresh();
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : fallback);
      return false;
    }
  }

  async function handleCreatePump(e: React.FormEvent) {
    e.preventDefault();
    if (await run(() => api.createPump(token, { code: code.trim(), name: name.trim() }), "Could not add the pump")) {
      setCode("");
      setName("");
    }
  }

  function startNozzle(pumpCode: string, nozzle?: PumpNozzle) {
    setError(null);
    setAddingTo(nozzle ? null : pumpCode);
    setEditingNozzle(nozzle ? nozzle.id : null);
    setDraft(
      nozzle
        ? { nozzle_no: nozzle.nozzle_no, item_code: nozzle.item_code, opening_meter: String(nozzle.opening_meter) }
        : EMPTY_DRAFT,
    );
  }

  function closeNozzleForm() {
    setAddingTo(null);
    setEditingNozzle(null);
  }

  async function saveNozzle(e: React.FormEvent, pumpCode: string, nozzle?: PumpNozzle) {
    e.preventDefault();
    const body = {
      nozzle_no: draft.nozzle_no.trim(),
      item_code: draft.item_code,
      opening_meter: Number(draft.opening_meter || 0),
      active: nozzle ? nozzle.active === 1 : true,
    };
    const ok = await run(
      () => (nozzle ? api.updateNozzle(token, nozzle.id, body) : api.createNozzle(token, pumpCode, body)),
      "Could not save the nozzle",
    );
    if (ok) closeNozzleForm();
  }

  function toggleNozzle(nozzle: PumpNozzle) {
    return run(
      () =>
        api.updateNozzle(token, nozzle.id, {
          nozzle_no: nozzle.nozzle_no,
          item_code: nozzle.item_code,
          opening_meter: nozzle.opening_meter,
          active: nozzle.active !== 1,
        }),
      "Could not change the nozzle",
    );
  }

  function nozzleForm(pumpCode: string, nozzle?: PumpNozzle) {
    return (
      <form onSubmit={(e) => saveNozzle(e, pumpCode, nozzle)} className="flex flex-wrap items-end gap-2 rounded-lg border border-border p-2">
        <label className="flex flex-col text-xs text-fg-muted">
          Nozzle no.
          <input
            className={cn(inputClass, "w-20")}
            value={draft.nozzle_no}
            onChange={(e) => setDraft({ ...draft, nozzle_no: e.target.value })}
            placeholder="1"
            required
          />
        </label>
        <label className="flex min-w-40 flex-1 flex-col text-xs text-fg-muted">
          Fuel
          <Combobox
            options={items.map((i) => ({ value: i.code, label: `${i.name} (${i.code})` }))}
            value={draft.item_code}
            onChange={(v) => setDraft({ ...draft, item_code: v })}
            placeholder="Diesel, petrol..."
          />
        </label>
        <label className="flex flex-col text-xs text-fg-muted">
          Meter now
          <input
            type="number"
            step="0.01"
            min="0"
            inputMode="decimal"
            className={cn(inputClass, "w-36")}
            value={draft.opening_meter}
            onChange={(e) => setDraft({ ...draft, opening_meter: e.target.value })}
            placeholder="0.00"
            required
          />
        </label>
        <button className="rounded-lg bg-primary px-3 py-1.5 text-sm text-white">Save</button>
        <button type="button" onClick={closeNozzleForm} className="px-2 py-1.5 text-sm text-fg-muted">
          Cancel
        </button>
      </form>
    );
  }

  return (
    <Card color="teal">
      <h2 className="mb-1 text-lg font-semibold">Pumps &amp; nozzles</h2>
      <p className="mb-4 text-sm text-fg-muted">
        Each nozzle is one meter dispensing one fuel. Enter what its meter shows today when you add it: the first
        reading opens from there, and every later one opens where the last closed. Stopped pumps and nozzles are
        hidden from the attendants but keep their history.
      </p>

      <form onSubmit={handleCreatePump} className="mb-4 flex gap-2">
        <input placeholder="Code" className={cn(inputClass, "w-24")} value={code} onChange={(e) => setCode(e.target.value)} required />
        <input
          placeholder="Name (e.g. Pump 1)"
          className={cn(inputClass, "min-w-0 flex-1")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
        />
        <button className="rounded-lg bg-primary px-3 py-1.5 text-sm text-white">Add pump</button>
      </form>
      {error && <p className="mb-3 text-sm text-error">{error}</p>}

      <ul className="flex flex-col gap-3 text-sm">
        {pumps.map((p) => {
          const pumpNozzles = nozzles.filter((n) => n.pump_code === p.code);
          const stopped = p.active === 0;
          return (
            <li key={p.code} className={cn("rounded-lg bg-card-hover px-3 py-2", stopped && "opacity-60")}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-16 font-mono">{p.code}</span>
                {editingPump === p.code ? (
                  <>
                    <input
                      className="flex-1 rounded border border-border px-2 py-1 text-sm bg-bg-elevated"
                      value={editingName}
                      onChange={(e) => setEditingName(e.target.value)}
                    />
                    <button
                      onClick={async () => {
                        if (await run(() => api.updatePump(token, p.code, { name: editingName }), "Could not rename the pump")) {
                          setEditingPump(null);
                        }
                      }}
                      className="text-success"
                    >
                      Save
                    </button>
                    <button onClick={() => setEditingPump(null)} className="text-fg-muted">
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    <span className="flex-1 font-medium">
                      {p.name}
                      {stopped && <span className="ml-2 text-xs text-warning">stopped</span>}
                    </span>
                    <button
                      onClick={() => {
                        setEditingPump(p.code);
                        setEditingName(p.name);
                      }}
                      className="text-fg-muted underline"
                    >
                      Rename
                    </button>
                    <button
                      onClick={() => run(() => api.updatePump(token, p.code, { active: stopped }), "Could not change the pump")}
                      className="text-fg-muted underline"
                    >
                      {stopped ? "Put back in use" : "Stop using"}
                    </button>
                  </>
                )}
              </div>

              <ul className="mt-2 flex flex-col gap-1 border-l border-border pl-3">
                {pumpNozzles.map((n) =>
                  editingNozzle === n.id ? (
                    <li key={n.id}>{nozzleForm(p.code, n)}</li>
                  ) : (
                    <li key={n.id} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1", n.active === 0 && "opacity-60")}>
                      <span className="font-medium">Nozzle {n.nozzle_no}</span>
                      <span>{n.item_name}</span>
                      <span className="text-xs text-fg-muted">
                        next reading opens at <span className="font-mono">{n.next_opening.toFixed(2)}</span>
                      </span>
                      {n.active === 0 && <span className="text-xs text-warning">stopped</span>}
                      <span className="flex-1" />
                      <button onClick={() => startNozzle(p.code, n)} className="text-fg-muted underline">
                        Edit
                      </button>
                      <button onClick={() => toggleNozzle(n)} className="text-fg-muted underline">
                        {n.active === 0 ? "Put back in use" : "Stop using"}
                      </button>
                    </li>
                  ),
                )}
                {pumpNozzles.length === 0 && addingTo !== p.code && (
                  <li className="text-xs text-fg-muted">No nozzles yet: readings can&apos;t be taken on this pump.</li>
                )}
                <li>
                  {addingTo === p.code ? (
                    nozzleForm(p.code)
                  ) : (
                    <button onClick={() => startNozzle(p.code)} className="text-xs text-primary underline">
                      + Add nozzle
                    </button>
                  )}
                </li>
              </ul>
            </li>
          );
        })}
        {pumps.length === 0 && <li className="text-fg-muted">No pumps configured yet.</li>}
      </ul>

      <ReadingShifts token={token} />
    </Card>
  );
}

function ReadingShifts({ token }: { token: string }) {
  const [shifts, setShifts] = useState<string[]>([]);
  const [newShift, setNewShift] = useState("");
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    api
      .getPumpReadingContext(token)
      .then((ctx) => setShifts(ctx.shifts))
      .catch(() => undefined);
  }, [token]);

  function change(next: string[]) {
    setShifts(next);
    setDirty(true);
    setMessage(null);
  }

  async function save() {
    try {
      const res = await api.updateReadingShifts(token, shifts);
      setShifts(res.shifts);
      setDirty(false);
      setMessage({ kind: "ok", text: "Saved." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save the shifts" });
    }
  }

  return (
    <div className="mt-6 border-t border-border pt-4">
      <h3 className="mb-1 font-semibold">Reading shifts</h3>
      <p className="mb-3 text-sm text-fg-muted">
        The shifts a meter reading is taken for, in the order they run in a day. Each nozzle gets one reading per
        shift per day.
      </p>
      <div className="mb-3 flex flex-wrap gap-2">
        {shifts.map((s, i) => (
          <span key={s} className="flex items-center gap-1 rounded-full bg-card-hover px-3 py-1 text-sm">
            {s}
            <button
              type="button"
              aria-label={`Remove ${s}`}
              onClick={() => change(shifts.filter((_, j) => j !== i))}
              className="text-fg-muted hover:text-error"
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (newShift.trim()) change([...shifts, newShift.trim()]);
          setNewShift("");
        }}
        className="flex flex-wrap gap-2"
      >
        <input
          className={cn(inputClass, "w-48")}
          placeholder="e.g. Morning"
          value={newShift}
          onChange={(e) => setNewShift(e.target.value)}
          maxLength={30}
        />
        <button className="rounded-lg border border-border px-3 py-1.5 text-sm">Add</button>
        <button
          type="button"
          onClick={save}
          disabled={!dirty}
          className="rounded-lg bg-primary px-3 py-1.5 text-sm text-white disabled:opacity-50"
        >
          Save shifts
        </button>
      </form>
      {message && <p className={cn("mt-2 text-sm", message.kind === "ok" ? "text-success" : "text-error")}>{message.text}</p>}
    </div>
  );
}
