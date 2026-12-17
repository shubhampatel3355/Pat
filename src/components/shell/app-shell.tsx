"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { formatDayMonth, formatTime12, isoDateIST, addDaysIso, timeIST } from "@/lib/dates";
import { BRAND_MARK } from "@/lib/icons";
import { RAIL_COOKIE, savePref } from "@/lib/prefs";
import { markNotificationsReadAction, signOutAction } from "@/server/actions/shell";
import { cn } from "../ui/cn";
import { Icon } from "../ui/icon";
import { SvgDefs } from "../ui/ring";
import { ToastProvider } from "../ui/toast";
import { useDismiss } from "../ui/use-dismiss";
import { ThemeSwitch } from "../theme/theme-switch";
import { CelebrationWatcher } from "./celebration-watcher";
import { CommandPalette } from "./command-palette";
import { LiveProvider, useLive, type LiveSnapshot } from "./live";
import type { ShellNavGroup, ShellQuickItem, ShellUser } from "./types";

const RAISED = "bg-surface shadow-raised";
/** Top-bar buttons: colour eases on hover, a small press on click. */
const PRESS = "transition-[background-color,transform,translate,scale] duration-(--duration-micro) active:scale-[.97]";

interface AppShellProps {
  user: ShellUser;
  nav: ShellNavGroup[];
  quickCreate: ShellQuickItem[];
  live: LiveSnapshot;
  /** The menu rail kept expanded with its labels (saved in a cookie). */
  railOpen: boolean;
  children: React.ReactNode;
}

export function AppShell({ user, nav, quickCreate, live, railOpen: savedRailOpen, children }: AppShellProps) {
  const [cmdOpen, setCmdOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(savedRailOpen);
  const toggleRail = () => {
    setRailOpen(!railOpen);
    savePref(RAIL_COOKIE, railOpen ? "closed" : "open");
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <LiveProvider initial={live}>
      {/* The app fills the window (the prototype floats this frame on the blue background with a margin). */}
      <div className="flex h-dvh">
        <div id="pm-frame" className="relative min-w-0 flex-1 overflow-hidden bg-frame">
          <SvgDefs />
          <a href="#pm-content" className="sr-only-focusable rounded-pill bg-raised px-4 py-2 text-sm">
            Skip to content
          </a>
          <ToastProvider>
            <TopBar user={user} quickCreate={quickCreate} onOpenSearch={() => setCmdOpen(true)} />
            <Rail nav={nav} open={railOpen} onToggle={toggleRail} />
            {/* The page starts beside the rail, open or not: the rail never covers it. */}
            <main
              id="pm-content"
              tabIndex={-1}
              className={cn(
                "pm-scroll absolute bottom-0 right-0 top-[68px] overflow-y-auto pb-8 pr-6 outline-none transition-[left] duration-(--duration-overlay) ease-spring max-md:left-3 max-md:pb-24 max-md:pr-3",
                railOpen ? "left-[256px]" : "left-[76px]",
              )}
            >
              {children}
            </main>
            <MobileNav nav={nav} onMore={() => setCmdOpen(true)} />
            <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} nav={nav} />
            <CelebrationWatcher />
          </ToastProvider>
        </div>
      </div>
    </LiveProvider>
  );
}

// ── Top bar ────────────────────────────────────────────────────────────────────

const noSubscribe = () => () => {};

function TopBar({ user, quickCreate, onOpenSearch }: { user: ShellUser; quickCreate: ShellQuickItem[]; onOpenSearch: () => void }) {
  const router = useRouter();
  const isMac = useSyncExternalStore(
    noSubscribe,
    () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent),
    () => true,
  );

  return (
    <header className="absolute left-0 right-0 top-0 z-30 flex h-[68px] items-center justify-between gap-2 px-3 py-3.5">
      <div className="flex min-w-0 items-center gap-2">
        <Link href="/dashboard" title="Dashboard" aria-label="Dashboard" className={cn("hit-44 flex h-10 w-10 flex-none items-center justify-center rounded-pill", RAISED, PRESS)}>
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
            <path d={BRAND_MARK} style={{ fill: "light-dark(#023E7D, #9CC3FF)" }} />
          </svg>
        </Link>
        <button type="button" onClick={() => router.back()} title="Back" aria-label="Back" className={cn("hit-44 flex h-10 w-10 flex-none items-center justify-center rounded-pill border-0 hover:bg-field", RAISED, PRESS)}>
          <Icon name="back" size={18} />
        </button>
        <button
          type="button"
          onClick={onOpenSearch}
          aria-label="Search"
          aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
          className={cn("hit-44 flex h-10 flex-none items-center gap-2.5 rounded-pill border-0 pl-[11px] pr-3.5 text-[13px] text-muted hover:bg-field", RAISED, PRESS)}
        >
          <Icon name="search" size={18} color="var(--color-ink)" />
          <span className="max-md:hidden">Search</span>
          <span className="rounded-pill bg-card px-[7px] py-0.5 text-[11px] max-md:hidden">{isMac ? "⌘K" : "Ctrl K"}</span>
        </button>
      </div>
      <div className="flex items-center gap-2">
        {quickCreate.length > 0 && <QuickCreate items={quickCreate} />}
        <ProfileMenu user={user} />
        <Notifications />
      </div>
    </header>
  );
}

function QuickCreate({ items }: { items: ShellQuickItem[] }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title="Quick create"
        aria-label="Quick create"
        aria-expanded={open}
        aria-haspopup="menu"
        className="hit-44 flex h-10 w-10 items-center justify-center rounded-pill border-0 bg-primary text-white shadow-primary transition-[background-color,transform,translate,scale] duration-(--duration-micro) hover:bg-primary-hover active:scale-[.97]"
      >
        <Icon name="plus" size={18} strokeWidth={1.6} />
      </button>
      {open && (
        <div role="menu" className="glass-menu absolute right-0 top-12 z-40 flex w-[220px] origin-top-right animate-pop-in flex-col gap-0.5 rounded-[20px] p-2 shadow-glass">
          <span className="px-2.5 py-1.5 text-[11px] text-muted">Create new</span>
          {items.map((q) => (
            <Link key={q.label} href={q.href} role="menuitem" onClick={close} className="flex h-10 items-center gap-2.5 rounded-[14px] px-2 text-left text-sm text-ink transition-colors hover:bg-raised/70 hover:text-ink">
              <span className="flex h-7 w-7 items-center justify-center rounded-pill bg-surface">
                <Icon name={q.icon} size={14} />
              </span>
              {q.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function ProfileMenu({ user }: { user: ShellUser }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const [signingOut, start] = useTransition();
  return (
    <div ref={ref} className="relative">
      {/* Phones show the avatar only; the menu (change password, sign out) is the same everywhere. */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`Account: ${user.name}`}
        className="glass flex h-10 items-center gap-2.5 rounded-pill py-[3px] pl-[3px] pr-4 text-left transition-transform duration-(--duration-micro) active:scale-[.98] max-md:pr-[3px]"
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-pill bg-primary text-[11px] font-medium text-white shadow-avatar">{user.initials}</span>
        <span className="flex flex-col leading-[1.15] max-md:hidden">
          <span className="text-[13px] font-medium">{user.name}</span>
          <span className="text-[11px] text-muted">{user.email}</span>
        </span>
      </button>
      {open && (
        <div role="menu" className="glass-menu absolute right-0 top-12 z-40 flex w-[220px] origin-top-right animate-pop-in flex-col gap-0.5 rounded-[20px] p-2 shadow-glass">
          <span className="px-2.5 py-1.5 text-[11px] text-muted">
            Signed in as {user.role === "OWNER" ? "Owner" : user.role === "ADMIN" ? "Admin" : "Employee"}
          </span>
          <div className="flex h-10 items-center justify-between gap-2 px-2.5">
            <span className="text-sm text-ink">Dark mode</span>
            <ThemeSwitch />
          </div>
          <Link href="/change-password" role="menuitem" onClick={close} className="flex h-10 items-center gap-2.5 rounded-[14px] px-2 text-sm text-ink transition-colors hover:bg-raised/70 hover:text-ink">
            <span className="flex h-7 w-7 items-center justify-center rounded-pill bg-surface">
              <Icon name="key" size={14} />
            </span>
            Change password
          </Link>
          <button
            type="button"
            role="menuitem"
            disabled={signingOut}
            onClick={() => start(() => signOutAction())}
            className="flex h-10 items-center gap-2.5 rounded-[14px] border-0 bg-transparent px-2 text-left text-sm transition-colors hover:bg-raised/70"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-pill bg-surface">
              <Icon name="logout" size={14} />
            </span>
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>
      )}
    </div>
  );
}

function notificationTime(at: string, today: string) {
  const d = new Date(at);
  const day = isoDateIST(d);
  if (day === today) return formatTime12(timeIST(d));
  if (day === addDaysIso(today, -1)) return "Yesterday";
  return formatDayMonth(day);
}

function Notifications() {
  const live = useLive();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const router = useRouter();
  const today = isoDateIST(new Date());
  const groups = [
    { label: "Today", items: live.notifications.filter((n) => isoDateIST(new Date(n.at)) === today) },
    { label: "Earlier", items: live.notifications.filter((n) => isoDateIST(new Date(n.at)) !== today) },
  ].filter((g) => g.items.length);

  const markAll = async () => {
    live.markAllReadLocally();
    await markNotificationsReadAction({});
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title="Notifications"
        aria-label={live.unread ? `Notifications, ${live.unread} unread` : "Notifications"}
        aria-expanded={open}
        className={cn("hit-44 relative flex h-10 w-10 items-center justify-center rounded-pill border-0 hover:bg-field", RAISED, PRESS)}
      >
        <Icon name="bell" size={18} />
        {live.unread > 0 && <span className="absolute right-2.5 top-[9px] h-[7px] w-[7px] rounded-pill bg-primary shadow-[0_0_0_2px_var(--color-surface)]" />}
      </button>
      {open && (
        <div className="glass-strong absolute right-0 top-12 z-40 flex w-[min(340px,86vw)] origin-top-right animate-pop-in flex-col gap-2.5 rounded-[20px] p-3.5 shadow-glass">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">Notifications</span>
            <button type="button" onClick={markAll} className="border-0 bg-transparent p-0 text-xs text-primary">
              Mark all read
            </button>
          </div>
          {groups.length === 0 && <span className="px-1 py-3 text-[13px] text-muted">You&apos;re all caught up.</span>}
          {groups.map((g) => (
            <div key={g.label} className="flex flex-col gap-1">
              <span className="px-1 py-0.5 text-[11px] text-muted">{g.label}</span>
              {g.items.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => {
                    if (n.href) {
                      close();
                      router.push(n.href);
                    }
                    if (!n.read) void markNotificationsReadAction({ ids: [n.id] }).then(() => live.refresh());
                  }}
                  className="flex gap-2.5 rounded-[14px] border-0 bg-raised/45 p-2 text-left transition-colors hover:bg-raised/80"
                >
                  <span className="mt-1.5 h-[7px] w-[7px] flex-none rounded-pill" style={{ background: n.read ? "var(--color-chip)" : "var(--color-primary)" }} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-[13px] leading-[18px]">{n.text}</span>
                    <span className="text-[11px] text-muted">{notificationTime(n.at, today)}</span>
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Mobile bottom bar (prototype: Home · WIP · Follow-ups · More) ───────────────

function MobileNav({ nav, onMore }: { nav: ShellNavGroup[]; onMore: () => void }) {
  const pathname = usePathname();
  const allowed = new Set(nav.flatMap((g) => g.items.map((i) => i.href)));
  const items = (
    [
      ["/dashboard", "Home", "dashboard"],
      ["/wip", "WIP", "leads"],
      ["/follow-ups", "Follow-ups", "followups"],
    ] as const
  ).filter(([href]) => allowed.has(href));
  const button = (active: boolean) =>
    cn(
      "flex h-12 w-12 items-center justify-center rounded-pill border-0 transition-[background-color,color,box-shadow,transform,scale] duration-(--duration-base) ease-standard active:scale-[.94]",
      active ? "bg-primary text-white shadow-primary" : "bg-transparent text-ink",
    );
  return (
    <nav aria-label="Mobile" className="glass absolute bottom-3 left-3 right-3 z-30 flex h-16 items-center justify-around rounded-pill px-2 shadow-glass md:hidden">
      {items.map(([href, label, icon]) => {
        const active = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link key={href} href={href} title={label} aria-label={label} aria-current={active ? "page" : undefined} className={button(active)}>
            <Icon name={icon} size={20} />
          </Link>
        );
      })}
      <button type="button" onClick={onMore} title="More" aria-label="More pages and search" className={button(false)}>
        <Icon name="more" size={20} />
      </button>
    </nav>
  );
}

// ── Rail ───────────────────────────────────────────────────────────────────────

/** Where a rail item's name shows while the rail is collapsed: beside the item, in the app frame's coordinates. */
interface RailTip {
  label: string;
  top: number;
  left: number;
}

/**
 * The menu rail: icons, or icons with their names when expanded (the toggle at the bottom; the choice is remembered).
 * It never covers the page: the page starts beside it either way. Collapsed, an item's name shows beside it on hover
 * or keyboard focus.
 */
function Rail({ nav, open, onToggle }: { nav: ShellNavGroup[]; open: boolean; onToggle: () => void }) {
  const pathname = usePathname();
  const [signingOut, start] = useTransition();
  const [tip, setTip] = useState<RailTip | null>(null);

  const showTip = (el: HTMLElement, label: string) => {
    const frame = document.getElementById("pm-frame")?.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    setTip({ label, top: r.top - (frame?.top ?? 0) + r.height / 2, left: r.right - (frame?.left ?? 0) + 10 });
  };
  const hideTip = () => setTip(null);
  const tipFor = (label: string) => ({
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => showTip(e.currentTarget, label),
    onMouseLeave: hideTip,
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      if (e.currentTarget.matches(":focus-visible")) showTip(e.currentTarget, label);
    },
    onBlur: hideTip,
  });
  const label = (text: string) => (
    <span className="text-[13px] font-medium transition-opacity duration-(--duration-micro) ease-standard" style={{ opacity: open ? 1 : 0 }}>
      {text}
    </span>
  );

  return (
    <>
      <nav
        aria-label="Main"
        onScroll={hideTip}
        className="pm-scroll absolute bottom-2 left-1.5 top-[72px] z-[25] flex flex-col gap-1.5 overflow-y-auto overflow-x-hidden rounded-card p-1.5 transition-[width] duration-(--duration-overlay) ease-spring max-md:hidden"
        style={{ width: open ? 232 : 52 }}
      >
        {nav.map((g) => (
          <div key={g.label} className="flex flex-col gap-1.5">
            <span
              aria-hidden={!open}
              className="flex items-end overflow-hidden whitespace-nowrap pl-3 text-[11px] text-muted transition-[height,opacity] duration-(--duration-base) ease-standard"
              style={{ height: open ? 18 : 0, opacity: open ? 1 : 0 }}
            >
              {g.label}
            </span>
            {g.items.map((it) => {
              const active = pathname === it.href || pathname.startsWith(`${it.href}/`);
              return (
                <Link
                  key={it.href}
                  href={it.href}
                  aria-current={active ? "page" : undefined}
                  onClick={hideTip}
                  {...(open ? {} : tipFor(it.label))}
                  className="group flex h-10 flex-none items-center gap-3 whitespace-nowrap rounded-pill text-left text-ink transition-colors duration-(--duration-micro) hover:bg-raised/45 hover:text-ink"
                >
                  <span
                    className={cn(
                      "flex h-10 w-10 flex-none items-center justify-center rounded-pill transition-[background-color,color,box-shadow,transform,scale] duration-(--duration-base) ease-standard group-active:scale-[.96]",
                      active ? "bg-primary text-white shadow-primary" : "bg-surface text-ink shadow-raised group-hover:bg-raised",
                    )}
                  >
                    <Icon name={it.icon} size={18} />
                  </span>
                  {label(it.label)}
                </Link>
              );
            })}
          </div>
        ))}
        <div className="min-h-1.5 flex-1" />
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            hideTip();
            onToggle();
          }}
          {...(open ? {} : tipFor("Expand menu"))}
          className="group flex h-10 flex-none items-center gap-3 whitespace-nowrap rounded-pill border-0 bg-transparent p-0 text-left text-ink hover:bg-raised/45"
        >
          <span className={cn("flex h-10 w-10 flex-none items-center justify-center rounded-pill group-hover:bg-field", RAISED, PRESS)}>
            <Icon name={open ? "chevronLeft" : "chevronRight"} size={18} />
          </span>
          {label(open ? "Collapse menu" : "Expand menu")}
        </button>
        <button
          type="button"
          disabled={signingOut}
          onClick={() => start(() => signOutAction())}
          {...(open ? {} : tipFor("Log out"))}
          className="group flex h-10 flex-none items-center gap-3 whitespace-nowrap rounded-pill border-0 bg-transparent p-0 text-left text-ink hover:bg-raised/45"
        >
          <span className={cn("flex h-10 w-10 flex-none items-center justify-center rounded-pill group-hover:bg-field", RAISED, PRESS)}>
            <Icon name="logout" size={18} />
          </span>
          {label(signingOut ? "Logging out…" : "Log out")}
        </button>
      </nav>
      {!open && tip && (
        <span
          aria-hidden="true"
          className="glass-menu pointer-events-none absolute z-[26] -translate-y-1/2 animate-fade-in whitespace-nowrap rounded-pill px-3 py-1.5 text-xs font-medium text-ink shadow-glass max-md:hidden"
          style={{ top: tip.top, left: tip.left }}
        >
          {tip.label}
        </span>
      )}
    </>
  );
}
