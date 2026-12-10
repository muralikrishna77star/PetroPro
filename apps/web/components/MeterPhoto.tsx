"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";

/**
 * A reading's meter photo. It needs the staff token, so it's fetched rather than linked, and only
 * once it scrolls into view, so a day of readings doesn't pull every photo over mobile data at once.
 * Tap to see it full screen.
 */
export function MeterPhoto({
  token,
  readingId,
  caption,
  className,
  kind = "pump",
}: {
  token: string;
  readingId: number;
  caption: string;
  className?: string;
  /** A pump meter reading's photo, or a tank dip's. */
  kind?: "pump" | "dip";
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- no observer to wait on: load now
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    (kind === "dip" ? api.dipReadingPhoto : api.pumpReadingPhoto)(token, readingId)
      .then((u) => {
        if (cancelled) URL.revokeObjectURL(u);
        else {
          objectUrl = u;
          setUrl(u);
        }
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [visible, token, readingId, kind]);

  return (
    <>
      <button
        ref={ref}
        type="button"
        onClick={() => url && setOpen(true)}
        aria-label={`Meter photo: ${caption}`}
        className={cn(
          "flex items-center justify-center overflow-hidden rounded-lg border border-border bg-card-hover text-xs text-fg-muted",
          className,
        )}
      >
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element -- an object URL, not something next/image can optimise
          <img src={url} alt={`Meter photo: ${caption}`} className="h-full w-full object-cover" />
        ) : failed ? (
          "No photo"
        ) : (
          "Loading…"
        )}
      </button>
      {open && url && (
        <div
          role="dialog"
          aria-label={`Meter photo: ${caption}`}
          className="fixed inset-0 z-50 flex flex-col bg-black/90 p-3"
          onClick={() => setOpen(false)}
        >
          <div className="mb-2 flex items-center justify-between text-sm text-white">
            <span>{caption}</span>
            <button type="button" aria-label="Close" className="rounded-full p-2 hover:bg-white/10">
              <X size={20} />
            </button>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element -- an object URL */}
          <img src={url} alt={`Meter photo: ${caption}`} className="min-h-0 flex-1 object-contain" />
        </div>
      )}
    </>
  );
}
