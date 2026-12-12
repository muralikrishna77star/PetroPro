"use client";

import { useEffect, useRef, useState } from "react";
import type { AppUser } from "@/lib/api";

const MIN_LENGTH = 6;

/** One staff member's details and password, for the Owner and Super Admin, with a form to change it. */
export function UserDetailsDialog({
  user,
  isSelf,
  password,
  changing,
  onChangePassword,
  onClose,
}: {
  user: AppUser;
  isSelf: boolean;
  /** The Users page's password cell for this user, so both show the same thing. */
  password: React.ReactNode;
  /** Opened from Change password: start in the form. */
  changing: boolean;
  /** Resolves to an error to show, or null once the password is changed. */
  onChangePassword: (password: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const firstField = useRef<HTMLInputElement>(null);
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    if (changing) firstField.current?.focus();
    return () => dialog?.close();
  }, [changing]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setDone(false);
    if (next.length < MIN_LENGTH) return setError(`Use at least ${MIN_LENGTH} characters`);
    if (next !== again) return setError("The two passwords don't match");
    setError(null);
    setSaving(true);
    const problem = await onChangePassword(next);
    setSaving(false);
    if (problem) return setError(problem);
    setNext("");
    setAgain("");
    setDone(true);
  }

  const details: [string, React.ReactNode][] = [
    ["User ID", <span key="id" className="font-mono">{user.user_id}</span>],
    ["Name", user.name],
    ["Password", password],
    ["Role", user.role + (user.billing_only ? " (Billing screen only)" : "")],
    ["Email", user.email ?? "—"],
    ["Google sign-in", user.google_linked ? "Linked" : "Not linked"],
    ["Status", user.active ? "Active" : "Inactive"],
    ["Created", user.created_at],
  ];
  const field = "w-full rounded-lg border border-border px-3 py-1.5 font-mono text-sm bg-bg-elevated";

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) onClose();
      }}
      aria-labelledby="user-details-title"
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-2xl border border-border bg-bg-elevated p-0 text-fg backdrop:bg-black/50"
    >
      <div className="flex max-h-[85vh] flex-col gap-4 overflow-y-auto p-5">
        <div className="flex items-start justify-between gap-4">
          <h2 id="user-details-title" className="text-lg font-semibold">
            {user.name}
          </h2>
          <button type="button" onClick={onClose} disabled={saving} className="rounded-lg border border-border px-3 py-1 text-sm">
            Close
          </button>
        </div>

        <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2 text-sm">
          {details.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-fg-muted">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>

        <form onSubmit={handleSubmit} className="rounded-lg border border-border p-3">
          <h3 className="mb-1 text-sm font-medium">Change password</h3>
          <p className="mb-3 text-xs text-fg-muted">
            {isSelf ? "You will be signed out and need the new password to sign in again." : "They will be signed out and need the new password to sign in again."}
          </p>
          <div className="flex flex-col gap-2">
            <input
              ref={firstField}
              type="text"
              aria-label="New password"
              placeholder="New password"
              autoComplete="off"
              spellCheck={false}
              className={field}
              value={next}
              onChange={(e) => setNext(e.target.value)}
              required
            />
            <input
              type="text"
              aria-label="Confirm new password"
              placeholder="Type it again to confirm"
              autoComplete="off"
              spellCheck={false}
              className={field}
              value={again}
              onChange={(e) => setAgain(e.target.value)}
              required
            />
            {error && <p role="alert" className="text-sm text-error">{error}</p>}
            {done && <p role="status" className="text-sm text-success">✓ Password changed for {user.user_id}.</p>}
            <button disabled={saving} className="self-start rounded-lg bg-primary px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50">
              {saving ? "Saving..." : "Change password"}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
