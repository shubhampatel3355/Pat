"use client";

import { useCallback, useContext, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { CloseButton } from "./button";
import { cn } from "./cn";
import { ExitingContext, useLastWhile, usePresence } from "./motion";

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

const noSubscribe = () => () => {};

/** Portal target: overlays live inside the rounded app frame, like the prototype (or <body> outside it). */
function useOverlayRoot(): HTMLElement | null {
  return useSyncExternalStore(
    noSubscribe,
    () => document.getElementById("pm-frame") ?? document.body,
    () => null,
  );
}

/**
 * Open layers, oldest first: dialogs, and the date and time pickers that open over them. Only the topmost layer reacts
 * to Escape (a picker closes before the drawer it's in); only the topmost dialog traps Tab (e.g. a confirm over a drawer).
 */
const layers: { token: symbol; dialog: boolean }[] = [];
const topLayer = () => layers[layers.length - 1]?.token;
const topDialog = () => layers.findLast((l) => l.dialog)?.token;

/**
 * For a popover over the page or a dialog (the date and time pickers): Escape closes it, and only it, while it's open.
 * `onKey` sees every other key first-hand too, e.g. Tab to close it.
 */
export function usePopoverLayer(open: boolean, onEscape: () => void, onKey?: (e: KeyboardEvent) => void) {
  useEffect(() => {
    if (!open) return;
    const token = Symbol("popover");
    layers.push({ token, dialog: false });
    const handle = (e: KeyboardEvent) => {
      if (topLayer() !== token) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        onEscape();
        return;
      }
      onKey?.(e);
    };
    document.addEventListener("keydown", handle, true);
    return () => {
      layers.splice(layers.findIndex((l) => l.token === token), 1);
      document.removeEventListener("keydown", handle, true);
    };
  }, [open, onEscape, onKey]);
}

function useDialogBehaviour(open: boolean, onClose: () => void, panel: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    if (!open) return;
    const token = Symbol("dialog");
    layers.push({ token, dialog: true });
    const previous = document.activeElement as HTMLElement | null;
    const el = panel.current;
    const first = el?.querySelector<HTMLElement>("[data-autofocus]") ?? el?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? el)?.focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (topLayer() !== token) return;
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !el || topDialog() !== token) return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => n.offsetParent !== null);
      if (!items.length) return;
      const firstItem = items[0]!;
      const lastItem = items[items.length - 1]!;
      if (e.shiftKey && document.activeElement === firstItem) {
        e.preventDefault();
        lastItem.focus();
      } else if (!e.shiftKey && document.activeElement === lastItem) {
        e.preventDefault();
        firstItem.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      layers.splice(layers.findIndex((l) => l.token === token), 1);
      document.removeEventListener("keydown", onKey, true);
      previous?.focus?.({ preventScroll: true });
    };
  }, [open, onClose, panel]);
}

function Header({ titleId, title, subtitle, onClose }: { titleId: string; title: React.ReactNode; subtitle?: React.ReactNode; onClose: () => void }) {
  return (
    <div className="flex items-center gap-2.5">
      <div className="flex flex-1 flex-col gap-0.5">
        <h2 id={titleId} className="m-0 text-[22px] font-normal leading-7 tracking-[-.01em]">
          {title}
        </h2>
        {subtitle && <span className="text-xs text-muted">{subtitle}</span>}
      </div>
      <CloseButton onClick={onClose} />
    </div>
  );
}

interface OverlayProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
  className?: string;
  /** Modal only: sit above drawers (confirmations opened from a drawer). */
  stacked?: boolean;
}

/**
 * What Drawer and Modal share: focus, Escape and Tab handling, the portal target (null when there is nothing to show)
 * and the state for animating out. While closing, an overlay keeps showing what it last showed, can't be clicked or
 * focused (`inert`), and is gone after the exit animation.
 */
function useOverlay(requested: boolean, onClose: () => void, content: Pick<OverlayProps, "title" | "subtitle" | "children" | "footer">) {
  const exiting = useContext(ExitingContext);
  const open = requested && !exiting;
  const root = useOverlayRoot();
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useDialogBehaviour(open, onClose, panel);
  const { mounted, closing } = usePresence(open);
  const title = useLastWhile(open, content.title);
  const subtitle = useLastWhile(open, content.subtitle);
  const children = useLastWhile(open, content.children);
  const footer = useLastWhile(open, content.footer);
  return { root: mounted ? root : null, panel, titleId, closing, title, subtitle, children, footer };
}

const dialogProps = (titleId: string) =>
  ({ role: "dialog", "aria-modal": true, "aria-labelledby": titleId, tabIndex: -1, onClick: (e: React.MouseEvent) => e.stopPropagation() }) as const;

/**
 * Right-side frosted-glass drawer (prototype: 520 px, inset 12 px, radius 28, slide-in). A long form scrolls
 * above the footer, so its actions stay in reach.
 */
export function Drawer({ open, onClose, width = 520, className, ...content }: OverlayProps) {
  const { root, panel, titleId, closing, title, subtitle, children, footer } = useOverlay(open, onClose, content);
  if (!root) return null;
  return createPortal(
    <div
      inert={closing}
      className={cn("absolute inset-0 z-[57] bg-backdrop backdrop-blur-[4px]", closing ? "pointer-events-none animate-fade-out" : "animate-fade-in")}
      onClick={onClose}
    >
      <div
        ref={panel}
        {...dialogProps(titleId)}
        className={cn(
          "glass-strong absolute bottom-3 right-3 top-3 flex flex-col overflow-hidden rounded-panel shadow-panel outline-none",
          closing ? "animate-drawer-out" : "animate-drawer-in",
          className,
        )}
        style={{ width: `min(${width}px, calc(100% - 24px))` }}
      >
        <div className="pm-scroll flex flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden p-5">
          <Header titleId={titleId} title={title} subtitle={subtitle} onClose={onClose} />
          {children}
        </div>
        {footer && <div className="flex flex-none justify-end gap-2 px-5 pb-5">{footer}</div>}
      </div>
    </div>,
    root,
  );
}

/**
 * Whether a scrolling area has more to show above and below it. A modal draws a hairline under its title and over
 * its actions only then, so a long form reads as scrollable and a short one looks as it always has.
 */
function useScrollEdges() {
  const [edges, setEdges] = useState({ above: false, below: false });
  const cleanup = useRef<(() => void) | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    cleanup.current?.();
    cleanup.current = null;
    if (!el) return;
    const update = () => {
      const above = el.scrollTop > 0;
      const below = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      setEdges((e) => (e.above === above && e.below === below ? e : { above, below }));
    };
    update();
    // The area keeps its size while what is in it grows (an error line, a wrapped row): watch the contents too.
    const resize = new ResizeObserver(update);
    const watch = () => [el, ...Array.from(el.children)].forEach((n) => resize.observe(n));
    watch();
    const added = new MutationObserver(() => {
      watch();
      update();
    });
    added.observe(el, { childList: true });
    el.addEventListener("scroll", update, { passive: true });
    cleanup.current = () => {
      resize.disconnect();
      added.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, []);
  return [ref, edges] as const;
}

/**
 * Centred frosted-glass modal (prototype: max 640 px, radius 28). The title and the actions stay put; a form taller
 * than the screen scrolls between them, so the title never scrolls away and Save stays in reach.
 */
export function Modal({ open, onClose, width = 640, className, stacked = false, ...content }: OverlayProps) {
  const { root, panel, titleId, closing, title, subtitle, children, footer } = useOverlay(open, onClose, content);
  const [body, edges] = useScrollEdges();
  if (!root) return null;
  return createPortal(
    <div
      inert={closing}
      className={cn(
        "absolute inset-0 flex items-center justify-center bg-backdrop p-4 backdrop-blur-[6px]",
        stacked ? "z-[59]" : "z-[55]",
        closing ? "pointer-events-none animate-fade-out" : "animate-fade-in",
      )}
      onClick={onClose}
    >
      <div
        ref={panel}
        {...dialogProps(titleId)}
        className={cn(
          "glass-strong flex max-h-[calc(100%-32px)] w-full flex-col overflow-hidden rounded-panel shadow-panel outline-none",
          closing ? "animate-modal-out" : "animate-modal-in",
          className,
        )}
        style={{ maxWidth: width }}
      >
        <div className={cn("mx-5 flex-none border-b pb-2.5 pt-5 transition-colors duration-150", edges.above ? "border-chip" : "border-transparent")}>
          <Header titleId={titleId} title={title} subtitle={subtitle} onClose={onClose} />
        </div>
        <div ref={body} className={cn("pm-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden px-5 pt-1.5", footer ? "pb-1.5" : "pb-5")}>
          {children}
        </div>
        {footer && (
          <div className={cn("mx-5 flex flex-none flex-wrap justify-end gap-2 border-t pb-5 pt-2.5 transition-colors duration-150", edges.below ? "border-chip" : "border-transparent")}>
            {footer}
          </div>
        )}
      </div>
    </div>,
    root,
  );
}
