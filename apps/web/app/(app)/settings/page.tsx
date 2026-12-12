"use client";

import { useEffect, useState } from "react";
import {
  api,
  ApiError,
  downloadAuthed,
  type Tenant,
  type Group,
  type BackupFile,
  type Settings,
  type SettingKey,
  type CommunicationSettings,
} from "@/lib/api";
import { useRequireSession } from "@/lib/useSession";
import { readUpiId } from "@/lib/upi";
import { Card } from "@/components/Card";
import { Combobox } from "@/components/ui/Combobox";
import { PumpSetup } from "@/components/PumpSetup";
import { TankSetup } from "@/components/TankSetup";
import type { BillNumbering } from "@petropro/shared-types";

export default function SettingsPage() {
  const session = useRequireSession(["super_admin", "owner"]);

  return (
    <div className="flex flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-10 px-4 py-8">
        {session && (
          <>
            <TenantSection token={session.token} />
            <PumpSetup token={session.token} />
            <TankSetup token={session.token} />
            <OperationalFlagsSection
              token={session.token}
              editable={session.role === "super_admin" || session.role === "owner"}
            />
            <BillNumberingSection token={session.token} />
            <CommunicationSection
              token={session.token}
              editable={session.role === "super_admin" || session.role === "owner"}
            />
            <FinYearSection token={session.token} />
            <BulkTaxSection token={session.token} />
            {/* Owners have every permission except the Technology page. */}
            <BackupSection token={session.token} />
            <GoLiveResetSection token={session.token} />
          </>
        )}
      </div>
    </div>
  );
}

function TenantSection({ token }: { token: string }) {
  const [profile, setProfile] = useState<Tenant>({
    name: "",
    address_line1: "",
    address_line2: "",
    tagline: "",
    gst_no: "",
    payment_qr_code: null,
    upi_id: null,
  });
  const [qrNote, setQrNote] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.getTenant(token).then(setProfile).catch(() => undefined);
  }, [token]);

  function handleQrFile(file: File | undefined) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const image = reader.result as string;
      setProfile((p) => ({ ...p, payment_qr_code: image }));
      void fillUpiId(image);
    };
    reader.readAsDataURL(file);
  }

  /** Fills in the UPI ID from a payment QR code image, for the owner to check and save. */
  async function fillUpiId(image: string) {
    setQrNote(null);
    const found = await readUpiId(image).catch(() => null);
    if (found) setProfile((p) => ({ ...p, upi_id: found }));
    setQrNote(
      found
        ? `Read ${found} from the QR code. Check it's your station's, then press Save.`
        : "Couldn't read a UPI ID from this picture. Type it in: your bank or UPI app shows it as name@bank.",
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setSaving(true);
    try {
      setProfile(await api.updateTenant(token, profile));
      setMessage("Saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card color="teal">
      <h1 className="mb-1 text-xl font-semibold text-primary">Tenant / Company Profile</h1>
      <p className="mb-4 text-sm text-fg-muted">Shown in the nav bar and on the letterhead of every printed invoice.</p>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <input
          placeholder="Company name"
          className="w-full rounded-lg border border-border px-3 py-2 text-sm bg-bg-elevated md:col-span-2"
          value={profile.name}
          onChange={(e) => setProfile({ ...profile, name: e.target.value })}
          required
        />
        <input
          placeholder="Address line 1"
          className="w-full rounded-lg border border-border px-3 py-2 text-sm  bg-bg-elevated"
          value={profile.address_line1 ?? ""}
          onChange={(e) => setProfile({ ...profile, address_line1: e.target.value })}
        />
        <input
          placeholder="Address line 2"
          className="w-full rounded-lg border border-border px-3 py-2 text-sm  bg-bg-elevated"
          value={profile.address_line2 ?? ""}
          onChange={(e) => setProfile({ ...profile, address_line2: e.target.value })}
        />
        <input
          placeholder="Tagline (optional)"
          className="w-full rounded-lg border border-border px-3 py-2 text-sm  bg-bg-elevated"
          value={profile.tagline ?? ""}
          onChange={(e) => setProfile({ ...profile, tagline: e.target.value })}
        />
        <input
          placeholder="GSTIN"
          className="w-full rounded-lg border border-border px-3 py-2 text-sm  bg-bg-elevated"
          value={profile.gst_no ?? ""}
          onChange={(e) => setProfile({ ...profile, gst_no: e.target.value })}
        />

        <div className="rounded-lg border border-border p-3 md:col-span-2">
          <h2 className="mb-2 text-sm font-medium">UPI payments</h2>
          <p className="mb-3 text-xs text-fg-muted">
            With a UPI ID, the attendant, cashier and billing screens make a QR code for each sale with the amount already in
            it. Upload your station&apos;s QR code to have the ID read from it, or type it in. Without an ID, the uploaded
            QR code is shown and the customer types the amount. PetroPro can&apos;t see payments arrive: staff check your UPI
            app or sound box, then confirm.
          </p>
          <label htmlFor="upi-id" className="mb-1 block text-xs font-medium text-fg-muted">UPI ID</label>
          <input
            id="upi-id"
            placeholder="name@bank"
            autoComplete="off"
            spellCheck={false}
            className="mb-1 w-full max-w-sm rounded-lg border border-border px-3 py-2 font-mono text-sm bg-bg-elevated"
            value={profile.upi_id ?? ""}
            onChange={(e) => setProfile({ ...profile, upi_id: e.target.value })}
          />
          {qrNote && <p role="status" className="mb-1 text-xs text-fg-muted">{qrNote}</p>}
          <p className="mb-3 text-xs text-fg-muted">Customers&apos; money goes to this ID. Try it with a ₹1 payment before using it.</p>
          <label htmlFor="payment-qr" className="mb-1 block text-xs font-medium text-fg-muted">Payment QR code picture</label>
          {profile.payment_qr_code && (
            // eslint-disable-next-line @next/next/no-img-element -- a stored data: URL, not an optimizable remote image
            <img src={profile.payment_qr_code} alt="Payment QR code" className="mb-3 h-32 w-32 rounded-lg object-contain" />
          )}
          <div className="flex items-center gap-2">
            <input
              id="payment-qr"
              type="file"
              accept="image/*"
              onChange={(e) => handleQrFile(e.target.files?.[0])}
              className="text-sm"
            />
            {profile.payment_qr_code && (
              <button
                type="button"
                onClick={() => fillUpiId(profile.payment_qr_code!)}
                className="text-sm text-primary underline"
              >
                Read UPI ID from it
              </button>
            )}
            {profile.payment_qr_code && (
              <button
                type="button"
                onClick={() => setProfile((p) => ({ ...p, payment_qr_code: null }))}
                className="text-sm text-error"
              >
                Remove
              </button>
            )}
          </div>
        </div>

        {error && <p className="text-sm text-error md:col-span-2">{error}</p>}
        {message && <p className="text-sm text-success md:col-span-2">{message}</p>}

        <button
          disabled={saving}
          className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary/90 disabled:opacity-50 md:col-span-2 md:justify-self-start"
        >
          {saving ? "Saving..." : "Save"}
        </button>
      </form>
    </Card>
  );
}

const FLAG_LABELS: Record<SettingKey, { label: string; hint: string }> = {
  KEROSENE: { label: "Kerosene handling", hint: "Legacy key: KEROSENE" },
  PRINTTESTMODE: { label: "Print test mode", hint: "Legacy key: PRINTTESTMODE" },
  PRINTSPECIALCHARACTERS: { label: "Print special characters", hint: "Legacy key: PRINTSPECIALCHARACTERS" },
  BILLENTRY: { label: "Bill entry", hint: "Legacy key: BILLENTRY" },
  GSTNAMEADD: { label: "GST name on printout", hint: "Legacy key: GSTNAMEADD" },
  AUTOBACKUP: { label: "Automatic daily backups", hint: "Runs once a day on the server, keeps the last 14" },
  OFFLINEMODE: {
    label: "Allow offline billing",
    hint: "Staff can keep entering bills without connectivity — they queue on-device and sync automatically once back online. Billing must already be open when the connection drops",
  },
};

function OperationalFlagsSection({ token, editable }: { token: string; editable: boolean }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<SettingKey | null>(null);

  useEffect(() => {
    api.getSettings(token).then(setSettings).catch(() => undefined);
  }, [token]);

  async function toggle(key: SettingKey) {
    if (!settings) return;
    const next = settings[key] === "YES" ? "NO" : "YES";
    setError(null);
    setMessage(null);
    setSavingKey(key);
    try {
      setSettings(await api.updateSettings(token, { [key]: next }));
      setMessage("Saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Save failed");
    } finally {
      setSavingKey(null);
    }
  }

  return (
    <Card color="teal">
      <h2 className="mb-1 text-lg font-semibold">Operational Settings</h2>
      <p className="mb-4 text-sm text-fg-muted">
        Legacy SETTINGS.DBF-style flags{editable ? "" : " (admin-only to change)"}.
      </p>
      {error && <p className="mb-2 text-sm text-error">{error}</p>}
      {message && <p className="mb-2 text-sm text-success">{message}</p>}
      <ul className="flex flex-col gap-2">
        {settings &&
          (Object.keys(FLAG_LABELS) as SettingKey[]).map((key) => (
            <li
              key={key}
              className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm "
            >
              <div>
                <div className="font-medium">{FLAG_LABELS[key].label}</div>
                <div className="text-xs text-fg-muted">{FLAG_LABELS[key].hint}</div>
              </div>
              <button
                onClick={() => toggle(key)}
                disabled={!editable || savingKey === key}
                className={`rounded-full px-3 py-1 text-xs font-medium disabled:opacity-50 ${
                  settings[key] === "YES"
                    ? "bg-success/15 text-success  "
                    : "bg-card-hover text-fg-muted bg-bg-elevated dark:text-zinc-400"
                }`}
              >
                {savingKey === key ? "..." : settings[key]}
              </button>
            </li>
          ))}
        {!settings && <li className="text-sm text-fg-muted">Loading...</li>}
      </ul>
    </Card>
  );
}

/** WhatsApp Invoice Module (Community edition) settings — see
 *  PetroPro_WhatsApp_Invoice_Module_Claude_Prompt.pdf. */
function CommunicationSection({ token, editable }: { token: string; editable: boolean }) {
  const [settings, setSettings] = useState<CommunicationSettings | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.getCommunicationSettings(token).then(setSettings).catch(() => undefined);
  }, [token]);

  async function save(patch: Partial<CommunicationSettings>) {
    if (!settings) return;
    setError(null);
    setMessage(null);
    setSaving(true);
    try {
      setSettings(await api.updateCommunicationSettings(token, patch));
      setMessage("Saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  if (!settings) {
    return (
      <Card color="teal">
        <h2 className="mb-1 text-lg font-semibold">Communication</h2>
        <p className="text-sm text-fg-muted">Loading...</p>
      </Card>
    );
  }

  return (
    <Card color="teal">
      <h2 className="mb-1 text-lg font-semibold">Communication</h2>
      <p className="mb-4 text-sm text-fg-muted">
        Controls the &quot;Send Invoice&quot; button on the Billing page{editable ? "" : " (admin/owner-only to change)"}.
      </p>
      {error && <p className="mb-2 text-sm text-error">{error}</p>}
      {message && <p className="mb-2 text-sm text-success">{message}</p>}

      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm">
          <div>
            <div className="font-medium">Enable WhatsApp</div>
            <div className="text-xs text-fg-muted">Shows the WhatsApp option on Send Invoice</div>
          </div>
          <button
            onClick={() => save({ whatsapp_enabled: !settings.whatsapp_enabled })}
            disabled={!editable || saving}
            className={`rounded-full px-3 py-1 text-xs font-medium disabled:opacity-50 ${
              settings.whatsapp_enabled ? "bg-success/15 text-success" : "bg-card-hover text-fg-muted bg-bg-elevated dark:text-zinc-400"
            }`}
          >
            {settings.whatsapp_enabled ? "YES" : "NO"}
          </button>
        </div>

        <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm">
          <div>
            <div className="font-medium">Auto Open WhatsApp</div>
            <div className="text-xs text-fg-muted">
              Opens WhatsApp Web immediately when the customer&apos;s number is already known; otherwise always shows a
              confirm step first
            </div>
          </div>
          <button
            onClick={() => save({ auto_open_whatsapp: !settings.auto_open_whatsapp })}
            disabled={!editable || saving}
            className={`rounded-full px-3 py-1 text-xs font-medium disabled:opacity-50 ${
              settings.auto_open_whatsapp ? "bg-success/15 text-success" : "bg-card-hover text-fg-muted bg-bg-elevated dark:text-zinc-400"
            }`}
          >
            {settings.auto_open_whatsapp ? "YES" : "NO"}
          </button>
        </div>

        <div className="flex flex-col gap-2 rounded-lg border border-border px-3 py-2 text-sm">
          <div className="flex items-center justify-between">
            <div>
              <div className="font-medium">QR scan: send bill to customer&apos;s WhatsApp</div>
              <div className="text-xs text-fg-muted">
                After scanning the &quot;Customer scans QR&quot; code, the customer can choose to send the bill to their
                own WhatsApp number. Only happens if they tap it and enter their number.
              </div>
            </div>
            <button
              onClick={() => save({ qr_whatsapp_enabled: !settings.qr_whatsapp_enabled })}
              disabled={!editable || saving}
              className={`rounded-full px-3 py-1 text-xs font-medium disabled:opacity-50 ${
                settings.qr_whatsapp_enabled ? "bg-success/15 text-success" : "bg-card-hover text-fg-muted bg-bg-elevated dark:text-zinc-400"
              }`}
            >
              {settings.qr_whatsapp_enabled ? "YES" : "NO"}
            </button>
          </div>
          {settings.qr_whatsapp_enabled && (
            <label className="text-xs">
              <span className="mr-2 text-fg-muted">Bill link in WhatsApp stays valid for</span>
              <input
                type="number"
                min={1}
                max={90}
                defaultValue={settings.qr_whatsapp_link_days}
                disabled={!editable}
                onBlur={(e) => {
                  const days = Number(e.target.value);
                  if (days !== settings.qr_whatsapp_link_days) void save({ qr_whatsapp_link_days: days });
                }}
                className="w-16 rounded-lg border border-border px-2 py-1 text-sm bg-bg-elevated disabled:opacity-50"
              />
              <span className="ml-2 text-fg-muted">days (1–90)</span>
            </label>
          )}
        </div>

        <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm opacity-60">
          <div>
            <div className="font-medium">WhatsApp Business API</div>
            <div className="text-xs text-fg-muted">Professional edition — direct, no manual PDF attach needed</div>
          </div>
          <span className="rounded-full bg-card-hover bg-bg-elevated px-3 py-1 text-xs font-medium text-fg-muted dark:text-zinc-400">
            Coming soon
          </span>
        </div>

        <label className="text-sm">
          <span className="mb-1 block font-medium">Default country code</span>
          <input
            defaultValue={settings.default_country_code}
            disabled={!editable}
            onBlur={(e) => e.target.value !== settings.default_country_code && save({ default_country_code: e.target.value })}
            placeholder="91"
            className="w-24 rounded-lg border border-border px-3 py-2 text-sm bg-bg-elevated disabled:opacity-50"
          />
          <span className="ml-2 text-xs text-fg-muted">Prepended to a bare 10-digit number typed without one</span>
        </label>

        <label className="text-sm">
          <span className="mb-1 block font-medium">Message template</span>
          <textarea
            defaultValue={settings.message_template}
            disabled={!editable}
            onBlur={(e) => e.target.value !== settings.message_template && save({ message_template: e.target.value })}
            rows={3}
            className="w-full rounded-lg border border-border px-3 py-2 text-sm bg-bg-elevated disabled:opacity-50"
          />
          <span className="mt-1 block text-xs text-fg-muted">
            Placeholders: {"{customerName}"}, {"{tenantName}"}, {"{billNo}"}, {"{amount}"}
          </span>
        </label>
      </div>
    </Card>
  );
}

function FinYearSection({ token }: { token: string }) {
  const [finYearStart, setFinYearStart] = useState("");
  const [current, setCurrent] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.getFinYear(token).then((r) => setCurrent(r.fin_year_start)).catch(() => undefined);
  }, [token]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setSaving(true);
    try {
      const updated = await api.setFinYear(token, finYearStart);
      setCurrent(updated.fin_year_start);
      setFinYearStart("");
      setMessage("Financial year switched.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card color="teal">
      <h2 className="mb-1 text-lg font-semibold">Financial Year</h2>
      <p className="mb-4 text-sm text-fg-muted">Current: {current || "—"}</p>
      <form onSubmit={handleSubmit} className="flex gap-2">
        <input
          type="date"
          className="rounded-lg border border-border px-3 py-2 text-sm  bg-bg-elevated"
          value={finYearStart}
          onChange={(e) => setFinYearStart(e.target.value)}
          required
        />
        <button
          disabled={saving}
          className="rounded-lg border border-primary px-4 py-2 text-sm text-primary disabled:opacity-50 "
        >
          {saving ? "Switching..." : "Switch"}
        </button>
      </form>
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
      {message && <p className="mt-2 text-sm text-success">{message}</p>}
    </Card>
  );
}

function BulkTaxSection({ token }: { token: string }) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupCode, setGroupCode] = useState("");
  const [taxPercent, setTaxPercent] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.listGroups(token).then(setGroups).catch(() => undefined);
  }, [token]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setSaving(true);
    try {
      const updated = await api.bulkTaxChange(token, {
        tax_percent: Number(taxPercent),
        group_code: groupCode || undefined,
      });
      setMessage(`Updated tax rate on ${updated.length} item(s).`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Bulk update failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card color="teal">
      <h2 className="mb-1 text-lg font-semibold">Bulk Tax Change</h2>
      <p className="mb-4 text-sm text-fg-muted">
        Revise the GST rate across a whole product group (or every item if no group is chosen).
      </p>
      <form onSubmit={handleSubmit} className="flex flex-wrap gap-2">
        <Combobox
          options={groups.map((g) => ({ value: g.code, label: g.name }))}
          value={groupCode}
          onChange={setGroupCode}
          placeholder="All groups"
          className="w-40"
        />
        <input
          type="number"
          min="0"
          step="0.01"
          placeholder="New tax %"
          className="w-32 rounded-lg border border-border px-3 py-2 text-sm  bg-bg-elevated"
          value={taxPercent}
          onChange={(e) => setTaxPercent(e.target.value)}
          required
        />
        <button
          disabled={saving}
          className="rounded-lg border border-primary px-4 py-2 text-sm text-primary disabled:opacity-50 "
        >
          {saving ? "Applying..." : "Apply"}
        </button>
      </form>
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
      {message && <p className="mt-2 text-sm text-success">{message}</p>}
    </Card>
  );
}

function BackupSection({ token }: { token: string }) {
  const [backups, setBackups] = useState<BackupFile[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);

  async function handleDownload(filename: string) {
    setError(null);
    setDownloading(filename);
    try {
      await downloadAuthed(api.backupDownloadUrl(filename), token, filename);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Download failed");
    } finally {
      setDownloading(null);
    }
  }

  function refresh() {
    api.listBackups(token).then(setBackups).catch(() => undefined);
  }

  useEffect(refresh, [token]);

  async function handleCreate() {
    setError(null);
    setMessage(null);
    setWorking(true);
    try {
      await api.createBackup(token);
      setMessage("Backup created.");
      refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Backup failed");
    } finally {
      setWorking(false);
    }
  }

  async function handleRestore(filename: string) {
    if (
      !window.confirm(
        `Restore "${filename}"? This overwrites the live database with this backup and cannot be undone.`,
      )
    ) {
      return;
    }
    setError(null);
    setMessage(null);
    setWorking(true);
    try {
      await api.restoreBackup(token, filename);
      setMessage(`Restored from ${filename}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Restore failed");
    } finally {
      setWorking(false);
    }
  }

  return (
    <Card color="teal">
      <h2 className="mb-1 text-lg font-semibold">Backup &amp; Restore</h2>
      <p className="mb-4 text-sm text-fg-muted">
        Snapshots are stored on the server (admin-only) — download a copy to keep one off-server too.
        Restoring overwrites the live database. Automatic daily backups can be toggled below under
        Operational Settings.
      </p>
      <button
        onClick={handleCreate}
        disabled={working}
        className="mb-4 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary/90 disabled:opacity-50"
      >
        {working ? "Working..." : "Create backup now"}
      </button>
      {error && <p className="mb-2 text-sm text-error">{error}</p>}
      {message && <p className="mb-2 text-sm text-success">{message}</p>}

      <ul className="flex flex-col gap-1 text-sm">
        {backups.map((b) => (
          <li key={b.filename} className="flex items-center justify-between rounded bg-card-hover px-3 py-2 bg-bg-elevated">
            <span>
              {b.filename} — {(b.sizeBytes / 1024).toFixed(0)} KB
            </span>
            <div className="flex gap-3">
              <button
                onClick={() => handleDownload(b.filename)}
                disabled={downloading === b.filename}
                className="text-fg-muted underline disabled:opacity-50"
              >
                {downloading === b.filename ? "Downloading..." : "Download"}
              </button>
              <button onClick={() => handleRestore(b.filename)} disabled={working} className="text-error disabled:opacity-50">
                Restore
              </button>
            </div>
          </li>
        ))}
        {backups.length === 0 && <li className="text-fg-muted">No backups yet.</li>}
      </ul>
    </Card>
  );
}

const RESET_CONFIRM_PHRASE = "RESET";

/** "Start using the app for real, from today" — wipes demo/reference transactional history
 *  (bills, stock movements, purchases, receipts, pending queue, shifts, audit log) while keeping
 *  everything already configured (catalog, customers, pumps, tenant identity, users). Auto-backs
 *  up first, so it's recoverable — but still needs a typed confirmation given how destructive it
 *  otherwise is. */
function GoLiveResetSection({ token }: { token: string }) {
  const [confirmText, setConfirmText] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  async function handleReset() {
    if (confirmText !== RESET_CONFIRM_PHRASE) return;
    if (
      !window.confirm(
        "This clears all bills, orders, stock movements, purchases, receipts, opening balances, the pending queue, shifts, pump and dip readings and the audit log — permanently, though a backup is taken first. Catalog, customers, vehicles, pumps, tanks and users are kept. Continue?",
      )
    ) {
      return;
    }
    setError(null);
    setMessage(null);
    setWorking(true);
    try {
      const summary = await api.resetTransactionalData(token);
      setMessage(
        `Done — backed up to ${summary.backup.filename} first. Financial year now starts ${summary.finYearStart}. Bill/purchase/receipt numbering restarts from 1.`,
      );
      setConfirmText("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Reset failed");
    } finally {
      setWorking(false);
    }
  }

  return (
    <Card color="error">
      <h2 className="mb-1 text-lg font-semibold text-error">Go-Live Reset</h2>
      <p className="mb-4 text-sm text-fg-muted">
        For switching from demo/reference data to real operation: clears every bill, order,
        stock movement, purchase, receipt, opening balance, pending entry, shift, pump and dip
        reading and audit-log entry, resets customer dues to zero, and restarts
        bill/purchase/receipt numbering from 1. A backup is taken automatically first. Catalog,
        customers, vehicles, pumps, tanks, tenant details and user accounts are{" "}
        <strong>not</strong> affected.
      </p>
      <label className="mb-1 block text-sm font-medium">
        Type <span className="font-mono">{RESET_CONFIRM_PHRASE}</span> to enable
      </label>
      <div className="flex gap-2">
        <input
          className="flex-1 rounded-lg border border-border px-3 py-2 text-sm bg-bg-elevated"
          value={confirmText}
          onChange={(e) => setConfirmText(e.target.value)}
          placeholder={RESET_CONFIRM_PHRASE}
        />
        <button
          onClick={handleReset}
          disabled={working || confirmText !== RESET_CONFIRM_PHRASE}
          className="rounded-lg bg-error px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-error/90 disabled:opacity-50"
        >
          {working ? "Resetting..." : "Reset to go live"}
        </button>
      </div>
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
      {message && <p className="mt-2 text-sm text-success">{message}</p>}
    </Card>
  );
}

/** Printed bill numbers: separate Cash and Credit series (as Petbill numbered them) or one series
 *  for every bill. Either way each series starts again at 1 every 1 April. Owners and Super Admins
 *  only (this page is theirs). */
function BillNumberingSection({ token }: { token: string }) {
  const [numbering, setNumbering] = useState<BillNumbering | null>(null);
  const [mode, setMode] = useState<BillNumbering["mode"]>("by_type");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getBillNumbering(token)
      .then((n) => {
        setNumbering(n);
        setMode(n.mode);
      })
      .catch(() => undefined);
  }, [token]);

  async function save() {
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const saved = await api.setBillNumbering(token, mode);
      setNumbering(saved);
      setMode(saved.mode);
      setMessage("Saved. New bills use this numbering.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save");
    }
    setSaving(false);
  }

  return (
    <Card color="teal">
      <h2 className="mb-1 text-lg font-semibold">Bill Numbering</h2>
      <p className="mb-4 text-sm text-fg-muted">
        The number printed on each bill. It starts again at 1 every 1 April, and continues from Petbill&apos;s numbers
        for bills imported from it.
      </p>
      <div className="flex flex-col gap-2 text-sm">
        <label className="flex items-start gap-2">
          <input type="radio" name="bill-numbering" className="mt-0.5" checked={mode === "by_type"} onChange={() => setMode("by_type")} />
          <span>
            Separate numbers for Cash and Credit bills
            <span className="block text-xs text-fg-muted">
              As in Petbill: Credit bills have their own series; Cash, UPI and Card bills share the other. A Cash bill and
              a Credit bill can then have the same number.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input type="radio" name="bill-numbering" className="mt-0.5" checked={mode === "single"} onChange={() => setMode("single")} />
          <span>
            One sequence for all bills
            <span className="block text-xs text-fg-muted">Every bill gets the next number, whatever its type.</span>
          </span>
        </label>
      </div>
      {numbering && (
        <p className="mt-3 text-sm">
          Financial year {numbering.fin_year}:{" "}
          {numbering.mode === "by_type" ? (
            <>
              next Cash bill <b>{numbering.next.C}</b>, next Credit bill <b>{numbering.next.R}</b>
            </>
          ) : (
            <>
              next bill <b>{numbering.next.S}</b>
            </>
          )}
          .
        </p>
      )}
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
      {message && <p className="mt-2 text-sm text-success">{message}</p>}
      <button
        onClick={save}
        disabled={saving || !numbering || mode === numbering.mode}
        className="mt-4 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
      >
        {saving ? "Saving..." : "Save"}
      </button>
    </Card>
  );
}
