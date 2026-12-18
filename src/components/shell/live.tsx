"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { StorageUsage } from "@/lib/storage-quota";
import { STORAGE_EVENT } from "@/lib/upload-client";

export interface LiveNotification {
  id: string;
  text: string;
  href: string | null;
  at: string;
  read: boolean;
}

export interface LiveActivity {
  id: string;
  initials: string;
  who: string;
  text: string;
  module: string;
  at: string;
}

export interface LiveAchievement {
  id: string;
  title: string;
  meta: string | null;
  value: string | null;
  at: string;
}

export interface LiveSnapshot {
  unread: number;
  notifications: LiveNotification[];
  activity: LiveActivity[];
  /** Achievements newer than the user's last view — triggers the celebration pop-up. */
  newAchievements: LiveAchievement[];
  /** What the person's uploads take up, against their allowance (the vault's storage bar). */
  storage: StorageUsage;
  /** Changes when the leave someone's leave page shows changes (useRefreshOnChange on those pages). */
  leave: string;
}

interface LiveContextValue extends LiveSnapshot {
  refresh: () => void;
  markAllReadLocally: () => void;
}

const LiveContext = createContext<LiveContextValue | null>(null);

const POLL_MS = 15_000;

/**
 * Polls /api/live (notifications, team activity, storage) while the tab is visible. An upload or delete on this page
 * announces the new storage at once (STORAGE_EVENT), so the storage bar doesn't wait for the next poll.
 */
export function LiveProvider({ initial, children }: { initial: LiveSnapshot; children: React.ReactNode }) {
  const [snap, setSnap] = useState<LiveSnapshot>(initial);
  // A server action's refresh() re-renders the layout with a fresh snapshot: adopt it immediately
  // (e.g. the celebration after "Payment Collected") instead of waiting for the next poll.
  const [seenInitial, setSeenInitial] = useState(initial);
  if (initial !== seenInitial) {
    setSeenInitial(initial);
    setSnap(initial);
  }
  const inflight = useRef(false);

  const refresh = useCallback(async () => {
    if (inflight.current || document.visibilityState !== "visible") return;
    inflight.current = true;
    try {
      const res = await fetch("/api/live", { cache: "no-store", headers: { accept: "application/json" } });
      if (res.ok) setSnap((await res.json()) as LiveSnapshot);
    } catch {
      // Offline or deploy in progress — try again on the next tick.
    } finally {
      inflight.current = false;
    }
  }, []);

  useEffect(() => {
    const id = setInterval(refresh, POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  useEffect(() => {
    const onStorage = (e: Event) => {
      const storage = (e as CustomEvent<StorageUsage>).detail;
      if (storage) setSnap((s) => ({ ...s, storage }));
    };
    window.addEventListener(STORAGE_EVENT, onStorage);
    return () => window.removeEventListener(STORAGE_EVENT, onStorage);
  }, []);

  const markAllReadLocally = useCallback(() => {
    setSnap((s) => ({ ...s, unread: 0, notifications: s.notifications.map((n) => ({ ...n, read: true })) }));
  }, []);

  const value = useMemo(() => ({ ...snap, refresh, markAllReadLocally }), [snap, refresh, markAllReadLocally]);
  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

export function useLive() {
  const ctx = useContext(LiveContext);
  if (!ctx) throw new Error("useLive must be used inside <LiveProvider>");
  return ctx;
}

/**
 * Re-renders the page from the server when `stamp` (a value from the live snapshot) changes, so a page open on one
 * screen picks up what someone did on another without a reload. Not on first render.
 */
export function useRefreshOnChange(stamp: string) {
  const router = useRouter();
  const seen = useRef(stamp);
  useEffect(() => {
    if (seen.current === stamp) return;
    seen.current = stamp;
    router.refresh();
  }, [stamp, router]);
}
