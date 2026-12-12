"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Item } from "./api";

const CHECK_MS = 30_000;

/**
 * The item list for a screen that sells, kept current while it stays open. A till can be open for
 * days, so prices loaded once would go on showing after the owner changes them. Checked every half
 * minute, and at once when the screen is looked at again or comes back online.
 */
export function useLiveItems(
  token: string | undefined,
  { onFirstLoad, onFirstFailure }: { onFirstLoad?: (items: Item[]) => void; onFirstFailure?: () => void } = {},
) {
  const [items, setItems] = useState<Item[]>([]);
  /** Tells the cashier a price changed while this screen was open. Null when none has. */
  const [priceChange, setPriceChange] = useState<string | null>(null);
  const known = useRef<Item[] | null>(null);
  const callbacks = useRef({ onFirstLoad, onFirstFailure });
  useEffect(() => {
    callbacks.current = { onFirstLoad, onFirstFailure };
  });

  const refreshItems = useCallback(async () => {
    if (!token) return;
    let latest: Item[];
    try {
      latest = await api.listItems(token);
    } catch {
      if (!known.current) callbacks.current.onFirstFailure?.();
      return; // offline: go on with the prices we have
    }
    const before = known.current;
    known.current = latest;
    if (!before) {
      setItems(latest);
      callbacks.current.onFirstLoad?.(latest);
      return;
    }
    if (JSON.stringify(before) === JSON.stringify(latest)) return;
    setItems(latest);
    const changed = latest.flatMap((item) => {
      const old = before.find((b) => b.code === item.code);
      return old && old.price_retail !== item.price_retail
        ? [`${item.name} ₹${old.price_retail.toFixed(2)} → ₹${item.price_retail.toFixed(2)}`]
        : [];
    });
    if (changed.length > 0) setPriceChange(`Price changed: ${changed.join(", ")}. Check the amount before you collect it.`);
  }, [token]);

  useEffect(() => {
    if (!token) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading from the server, an external system
    void refreshItems();
    const check = () => {
      if (document.visibilityState === "visible") void refreshItems();
    };
    const interval = setInterval(check, CHECK_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
    };
  }, [token, refreshItems]);

  return { items, refreshItems, priceChange, clearPriceChange: useCallback(() => setPriceChange(null), []) };
}
