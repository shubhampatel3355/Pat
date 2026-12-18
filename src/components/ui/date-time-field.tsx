"use client";

/**
 * The app's date and time fields: a text field you can type into ("18 Dec 2026", "18/12/2026", "2:30 pm"), with a
 * compact calendar or time picker that opens below it (or above, when there's no room) on a click or the Down arrow.
 * The pickers float over everything, dialogs and drawers included, so they're never clipped by a scrolling panel;
 * Escape closes the picker before the dialog it's in. Values are what the browser's own fields gave: "YYYY-MM-DD"
 * dates and "HH:MM" times, "" when empty.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { addDaysIso, isoDateIST, timeIST } from "@/lib/dates";
import {
  addMonthsIso,
  formatDateInput,
  formatTimeInput,
  longDayLabel,
  monthGrid,
  MONTHS_LONG,
  MONTHS_SHORT,
  outOfRange,
  parseDateInput,
  parseTimeInput,
  WEEKDAYS_SHORT,
  weekdayOf,
} from "@/lib/date-input";
import { cn } from "./cn";
import { type FieldTone, inputClass } from "./field";
import { Icon } from "./icon";
import { usePopoverLayer } from "./overlay";

const GAP = 6;
const MARGIN = 8;

interface Placement {
  top: number;
  left: number;
  above: boolean;
  maxHeight: number;
}

/**
 * Where the picker goes: under the field, or above it when there's more room there; kept inside the window, and
 * following the field as the page or a drawer scrolls. Closes when the field scrolls out of sight.
 */
function usePlacement(open: boolean, anchor: React.RefObject<HTMLElement | null>, pop: React.RefObject<HTMLElement | null>, close: () => void) {
  const [place, setPlace] = useState<Placement | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    let frame = 0;
    const measure = () => {
      const a = anchor.current?.getBoundingClientRect();
      const p = pop.current;
      if (!a || !p) return;
      const vw = document.documentElement.clientWidth;
      const vh = window.innerHeight;
      if (a.bottom < 0 || a.top > vh) return close();
      const height = p.scrollHeight;
      const below = vh - a.bottom - GAP - MARGIN;
      const above = a.top - GAP - MARGIN;
      const putAbove = height > below && above > below;
      const room = Math.max(160, putAbove ? above : below);
      const shown = Math.min(height, room);
      const left = Math.max(MARGIN, Math.min(a.left, vw - p.offsetWidth - MARGIN));
      const top = putAbove ? Math.max(MARGIN, a.top - GAP - shown) : a.bottom + GAP;
      setPlace((prev) => (prev && prev.top === top && prev.left === left && prev.above === putAbove && prev.maxHeight === room ? prev : { top, left, above: putAbove, maxHeight: room }));
    };
    measure();
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    window.addEventListener("resize", later);
    window.addEventListener("scroll", later, true);
    const ro = new ResizeObserver(later);
    if (pop.current) ro.observe(pop.current);
    if (anchor.current) ro.observe(anchor.current);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", later);
      window.removeEventListener("scroll", later, true);
      ro.disconnect();
      setPlace(null);
    };
  }, [open, anchor, pop, close]);
  return place;
}

/** A click anywhere but the field and its picker closes the picker. */
function useOutsideClose(open: boolean, anchor: React.RefObject<HTMLElement | null>, pop: React.RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (anchor.current?.contains(t) || pop.current?.contains(t)) return;
      close();
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, [open, anchor, pop, close]);
}

/** The floating card the calendar and the time picker sit on. Clicking it keeps the text field focused. */
function PickerPopover({
  id,
  label,
  place,
  popRef,
  children,
}: {
  id: string;
  label: string;
  place: Placement | null;
  popRef: React.RefObject<HTMLDivElement | null>;
  children: React.ReactNode;
}) {
  return createPortal(
    <div
      ref={popRef}
      id={id}
      role="dialog"
      aria-label={label}
      data-picker=""
      // Clicks stay with the picker (not the drawer or card it opened from); pressing doesn't take focus from the field.
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest("input,textarea")) e.preventDefault();
      }}
      style={place ? { top: place.top, left: place.left, maxHeight: place.maxHeight } : { top: 0, left: 0, visibility: "hidden" }}
      className={cn(
        "pm-scroll fixed z-[80] flex w-[min(300px,calc(100vw-16px))] animate-pop-in flex-col gap-2 overflow-y-auto rounded-[22px] border border-chip/60 bg-raised p-3 text-ink shadow-glass",
        place?.above ? "origin-bottom-left" : "origin-top-left",
      )}
    >
      {children}
    </div>,
    document.body,
  );
}

function NavButton({ label, icon, onClick, disabled }: { label: string; icon: "chevronLeft" | "chevronRight"; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="flex h-8 w-8 flex-none items-center justify-center rounded-pill border-0 bg-surface text-ink outline-none transition-[background-color,scale] duration-150 hover:bg-chip-2 focus-visible:shadow-focus active:scale-95 disabled:cursor-not-allowed disabled:opacity-35"
    >
      <Icon name={icon} size={15} />
    </button>
  );
}

const CELL = "relative flex items-center justify-center rounded-pill border-0 outline-none transition-[background-color,color,scale] duration-150 focus-visible:shadow-focus disabled:cursor-not-allowed";
const SELECTED = "bg-primary font-medium text-white shadow-[0_6px_14px_rgba(2,62,125,.28)]";
const FOOT_BUTTON = "h-8 rounded-pill border-0 bg-transparent px-3 text-xs font-medium text-link outline-none hover:bg-surface focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-40";

interface FieldShellProps {
  id?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  placeholder?: string;
  disabled?: boolean;
  tone?: FieldTone;
  /** Classes for the text field; the standard field when left out. */
  className?: string;
  /** Classes for the box around the field and its button (full width by default). */
  wrapperClassName?: string;
  /** Show the calendar / clock button at the end of the field. */
  icon?: boolean;
  /** Offer "Clear" in the picker, for fields that may be left empty. */
  clearable?: boolean;
  "data-autofocus"?: boolean;
}

/** Shared by DateField and TimeField: the field, its button, and opening, closing and placing the picker. */
function useField(disabled: boolean | undefined) {
  const anchor = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [wanted, setOpen] = useState(false);
  // A field that's turned off (e.g. To, while From decides it) closes its picker.
  const open = wanted && !disabled;
  const close = useCallback(() => setOpen(false), []);
  // Closing from inside the picker hands focus back to the field.
  const closeToField = useCallback(() => {
    const inside = pop.current?.contains(document.activeElement);
    setOpen(false);
    if (inside) input.current?.focus({ preventScroll: true });
  }, []);
  const onKey = useCallback(
    (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      if (pop.current?.contains(document.activeElement)) {
        e.preventDefault();
        input.current?.focus({ preventScroll: true });
      }
      setOpen(false);
    },
    [],
  );
  usePopoverLayer(open, closeToField, onKey);
  useOutsideClose(open, anchor, pop, close);
  const place = usePlacement(open, anchor, pop, close);
  return { anchor, input, pop, open, setOpen, close, closeToField, place };
}

function FieldBox({
  props,
  anchor,
  input,
  pop,
  open,
  close,
  popId,
  text,
  setText,
  onCommit,
  onArrowDown,
  iconName,
  buttonLabel,
  onOpen,
}: {
  props: FieldShellProps;
  anchor: React.RefObject<HTMLDivElement | null>;
  input: React.RefObject<HTMLInputElement | null>;
  pop: React.RefObject<HTMLDivElement | null>;
  open: boolean;
  close: () => void;
  popId: string;
  text: string;
  setText: (t: string) => void;
  onCommit: () => void;
  onArrowDown: () => void;
  iconName: "calendar" | "clock";
  buttonLabel: string;
  onOpen: () => void;
}) {
  const { tone = "light", icon = true, disabled } = props;
  return (
    <div ref={anchor} className={props.wrapperClassName ?? "relative w-full min-w-0"}>
      <input
        ref={input}
        role="combobox"
        id={props.id}
        aria-label={props["aria-label"]}
        aria-describedby={props["aria-describedby"]}
        aria-invalid={props["aria-invalid"]}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        data-autofocus={props["data-autofocus"] || undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={props.placeholder}
        disabled={disabled}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onClick={() => !open && onOpen()}
        onBlur={(e) => {
          // Not when focus moves into the picker (keyboard): the picker commits what's chosen there.
          if (pop.current?.contains(e.relatedTarget as Node)) return;
          onCommit();
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            onArrowDown();
          } else if (e.key === "Enter" && open) {
            e.preventDefault();
            onCommit();
            close();
          }
        }}
        className={cn(props.className ?? inputClass(tone, "h-11 px-3.5"), "disabled:cursor-not-allowed disabled:opacity-60")}
        style={icon ? { paddingRight: 40 } : undefined}
      />
      {icon && (
        // A pointer shortcut only: the field itself opens the picker (click or Down arrow) and says it has one. Hidden from
        // assistive tech so it doesn't add "Open calendar" to the name of a field whose <label> wraps it.
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          data-picker-button=""
          title={buttonLabel}
          disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (open) return close();
            input.current?.focus({ preventScroll: true });
            onOpen();
          }}
          className={cn(
            "absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-pill border-0 bg-transparent transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50",
            tone === "onBlue" ? "text-[#55555a] hover:bg-black/6" : "text-muted hover:bg-chip-2 hover:text-ink",
            open && "text-link",
          )}
        >
          <Icon name={iconName} size={16} />
        </button>
      )}
    </div>
  );
}

export interface DateFieldProps extends FieldShellProps {
  /** "YYYY-MM-DD", or "" when empty. */
  value: string;
  onChange: (iso: string) => void;
  min?: string;
  max?: string;
}

type View = "days" | "months" | "years";

/** A date: type it, or pick it from the calendar (days, a month view and a year view). */
export function DateField(props: DateFieldProps) {
  const { value, onChange, min, max, disabled, clearable } = props;
  const { anchor, input, pop, open, setOpen, close, closeToField, place } = useField(disabled);
  const popId = useId();
  const [text, setTextState] = useState(() => formatDateInput(value));
  const [seen, setSeen] = useState(value);
  // A value set from outside (another field, a reset) shows at once, unless it's what's being typed.
  if (value !== seen) {
    setSeen(value);
    if (parseDateInput(text, isoDateIST()) !== value) setTextState(formatDateInput(value));
  }
  const [view, setView] = useState<View>("days");
  const [cursor, setCursor] = useState(value || isoDateIST());
  const [focusDay, setFocusDay] = useState(false);

  const fit = (iso: string) => (min && iso < min ? min : max && iso > max ? max : iso);
  const openPicker = (keyboard = false) => {
    setView("days");
    setCursor(fit(value || isoDateIST()));
    setFocusDay(keyboard);
    setOpen(true);
  };
  const setText = (t: string) => {
    setTextState(t);
    if (!t.trim()) {
      if (value) onChange("");
      return;
    }
    const iso = parseDateInput(t, isoDateIST());
    if (iso) {
      setCursor(iso);
      if (iso !== value) onChange(iso);
    }
  };
  const commit = () => setTextState(formatDateInput(value));
  const choose = (iso: string) => {
    if (outOfRange(iso, min, max)) return;
    if (iso !== value) onChange(iso);
    setTextState(formatDateInput(iso));
    closeToField();
  };

  // Keyboard: focus follows the cursor day (once the picker is placed: it's hidden, so unfocusable, until then).
  const shown = !!place;
  useEffect(() => {
    if (!shown || !focusDay || view !== "days") return;
    pop.current?.querySelector<HTMLElement>(`[data-day="${cursor}"]`)?.focus({ preventScroll: true });
  }, [shown, pop, focusDay, cursor, view]);

  const onGridKey = (e: React.KeyboardEvent) => {
    const moves: Record<string, () => string> = {
      ArrowLeft: () => addDaysIso(cursor, -1),
      ArrowRight: () => addDaysIso(cursor, 1),
      ArrowUp: () => addDaysIso(cursor, -7),
      ArrowDown: () => addDaysIso(cursor, 7),
      Home: () => addDaysIso(cursor, -weekdayOf(cursor)),
      End: () => addDaysIso(cursor, 6 - weekdayOf(cursor)),
      PageUp: () => addMonthsIso(cursor, e.shiftKey ? -12 : -1),
      PageDown: () => addMonthsIso(cursor, e.shiftKey ? 12 : 1),
    };
    const move = moves[e.key];
    if (move) {
      e.preventDefault();
      setFocusDay(true);
      setCursor(move());
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      choose(cursor);
    }
  };

  const today = isoDateIST();
  const year = Number(cursor.slice(0, 4));
  const month = Number(cursor.slice(5, 7));
  const ym = cursor.slice(0, 7);
  const monthOut = (y: number, m: number) => {
    const first = `${y}-${String(m).padStart(2, "0")}-01`;
    return (!!max && first > max) || (!!min && addDaysIso(addMonthsIso(first, 1), -1) < min);
  };
  const decade = year - (year % 12);

  return (
    <>
      <FieldBox
        props={{ ...props, placeholder: props.placeholder ?? "dd mmm yyyy" }}
        anchor={anchor}
        input={input}
        pop={pop}
        open={open}
        close={close}
        popId={popId}
        text={text}
        setText={setText}
        onCommit={commit}
        onArrowDown={() => (open ? setFocusDay(true) : openPicker(true))}
        iconName="calendar"
        buttonLabel="Open calendar"
        onOpen={() => openPicker(false)}
      />
      {open && (
        <PickerPopover id={popId} label="Choose a date" place={place} popRef={pop}>
          <div className="flex items-center gap-2">
            <NavButton
              label={view === "days" ? "Previous month" : view === "months" ? "Previous year" : "Earlier years"}
              icon="chevronLeft"
              onClick={() => setCursor((c) => (view === "days" ? addMonthsIso(c, -1) : addMonthsIso(c, view === "months" ? -12 : -144)))}
              disabled={view === "days" ? !!min && `${ym}-01` <= min : view === "months" ? !!min && `${year}-01-01` <= min : !!min && `${decade}-01-01` <= min}
            />
            <button
              type="button"
              aria-live="polite"
              onClick={() => setView((v) => (v === "days" ? "months" : v === "months" ? "years" : "days"))}
              className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-pill border-0 bg-transparent text-sm font-medium text-ink outline-none transition-colors duration-150 hover:bg-surface focus-visible:shadow-focus"
            >
              {view === "days" ? `${MONTHS_LONG[month - 1]} ${year}` : view === "months" ? String(year) : `${decade} – ${decade + 11}`}
              <Icon name="chevronDown" size={14} className={cn("text-muted transition-transform duration-200", view !== "days" && "rotate-180")} />
            </button>
            <NavButton
              label={view === "days" ? "Next month" : view === "months" ? "Next year" : "Later years"}
              icon="chevronRight"
              onClick={() => setCursor((c) => (view === "days" ? addMonthsIso(c, 1) : addMonthsIso(c, view === "months" ? 12 : 144)))}
              disabled={view === "days" ? !!max && `${ym}-31` >= max : view === "months" ? !!max && `${year}-12-31` >= max : !!max && `${decade + 11}-12-31` >= max}
            />
          </div>

          {view === "days" && (
            <div key={ym} className="animate-item-in">
              <div className="grid grid-cols-7 pb-1" aria-hidden="true">
                {WEEKDAYS_SHORT.map((d, i) => (
                  <span key={d} className={cn("flex h-7 items-center justify-center text-[11px] font-medium", i === 6 ? "text-placeholder" : "text-muted")}>
                    {d}
                  </span>
                ))}
              </div>
              <div role="grid" aria-label={`${MONTHS_LONG[month - 1]} ${year}`} onKeyDown={onGridKey} className="flex flex-col gap-0.5">
                {[0, 1, 2, 3, 4, 5].map((w) => (
                  <div role="row" key={w} className="grid grid-cols-7">
                    {monthGrid(year, month)
                      .slice(w * 7, w * 7 + 7)
                      .map((d) => {
                        const selected = d === value;
                        const isToday = d === today;
                        const other = d.slice(0, 7) !== ym;
                        const off = outOfRange(d, min, max);
                        return (
                          <div role="gridcell" aria-selected={selected} key={d} className="flex justify-center">
                            <button
                              type="button"
                              data-day={d}
                              tabIndex={d === cursor ? 0 : -1}
                              aria-label={longDayLabel(d)}
                              aria-current={isToday ? "date" : undefined}
                              disabled={off}
                              onClick={() => choose(d)}
                              className={cn(
                                CELL,
                                "h-9 w-9 text-[13px]",
                                selected
                                  ? SELECTED
                                  : cn(
                                      "bg-transparent hover:bg-surface active:scale-95",
                                      isToday ? "font-semibold text-link" : other ? "text-placeholder/70" : weekdayOf(d) === 6 ? "text-muted" : "text-ink",
                                    ),
                                off && "opacity-30 hover:bg-transparent",
                              )}
                            >
                              {Number(d.slice(8, 10))}
                              {isToday && !selected && <span aria-hidden="true" className="absolute bottom-1 h-1 w-1 rounded-pill bg-link" />}
                            </button>
                          </div>
                        );
                      })}
                  </div>
                ))}
              </div>
            </div>
          )}

          {view === "months" && (
            <div key={`m${year}`} role="group" aria-label={`Months of ${year}`} className="grid animate-item-in grid-cols-3 gap-1.5 py-1">
              {MONTHS_SHORT.map((m, i) => {
                const key = `${year}-${String(i + 1).padStart(2, "0")}`;
                const selected = value.slice(0, 7) === key;
                const current = today.slice(0, 7) === key;
                return (
                  <button
                    type="button"
                    key={m}
                    aria-label={`${MONTHS_LONG[i]} ${year}`}
                    aria-pressed={selected}
                    disabled={monthOut(year, i + 1)}
                    onClick={() => {
                      setCursor(`${key}-${cursor.slice(8, 10) > "28" ? "01" : cursor.slice(8, 10)}`);
                      setView("days");
                    }}
                    className={cn(CELL, "h-10 text-[13px]", selected ? SELECTED : cn("bg-transparent hover:bg-surface active:scale-95", current ? "font-semibold text-link" : "text-ink"), "disabled:opacity-30")}
                  >
                    {m}
                  </button>
                );
              })}
            </div>
          )}

          {view === "years" && (
            <div key={`y${decade}`} role="group" aria-label={`Years ${decade} to ${decade + 11}`} className="grid animate-item-in grid-cols-3 gap-1.5 py-1">
              {Array.from({ length: 12 }, (_, i) => decade + i).map((y) => {
                const selected = value.slice(0, 4) === String(y);
                const current = today.slice(0, 4) === String(y);
                return (
                  <button
                    type="button"
                    key={y}
                    aria-pressed={selected}
                    disabled={(!!max && `${y}-01-01` > max) || (!!min && `${y}-12-31` < min)}
                    onClick={() => {
                      setCursor(`${y}${cursor.slice(4)}`.replace(/-02-29$/, "-02-28"));
                      setView("months");
                    }}
                    className={cn(CELL, "h-10 text-[13px]", selected ? SELECTED : cn("bg-transparent hover:bg-surface active:scale-95", current ? "font-semibold text-link" : "text-ink"), "disabled:opacity-30")}
                  >
                    {y}
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex items-center justify-between border-t border-chip/50 pt-1.5">
            <button type="button" className={FOOT_BUTTON} disabled={outOfRange(today, min, max)} onClick={() => choose(today)}>
              Today
            </button>
            {clearable && value ? (
              <button
                type="button"
                className={FOOT_BUTTON}
                onClick={() => {
                  onChange("");
                  setTextState("");
                  closeToField();
                }}
              >
                Clear
              </button>
            ) : (
              <span className="px-3 text-[11px] text-muted">{value ? formatDateInput(value) : "No date chosen"}</span>
            )}
          </div>
        </PickerPopover>
      )}
    </>
  );
}

export interface TimeFieldProps extends FieldShellProps {
  /** "HH:MM" (24-hour), or "" when empty. */
  value: string;
  onChange: (hhmm: string) => void;
  /** Minutes between the choices in the picker (any minute can still be typed). */
  step?: number;
}

const HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

/** A time: type it ("2:30 pm", "14:30"), or pick the hour, minutes and am / pm. */
export function TimeField(props: TimeFieldProps) {
  const { value, onChange, step = 5, disabled, clearable } = props;
  const { anchor, input, pop, open, setOpen, close, closeToField, place } = useField(disabled);
  const popId = useId();
  const [text, setTextState] = useState(() => formatTimeInput(value));
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (parseTimeInput(text) !== value) setTextState(formatTimeInput(value));
  }
  const [focusCol, setFocusCol] = useState<number | null>(null);

  const setText = (t: string) => {
    setTextState(t);
    if (!t.trim()) {
      if (value) onChange("");
      return;
    }
    const hhmm = parseTimeInput(t);
    if (hhmm && hhmm !== value) onChange(hhmm);
  };
  const commit = () => {
    const hhmm = text.trim() ? parseTimeInput(text, true) : "";
    if (hhmm !== null && hhmm !== value) onChange(hhmm);
    setTextState(formatTimeInput(hhmm ?? value));
  };
  const set = (hhmm: string) => {
    if (hhmm !== value) onChange(hhmm);
    setTextState(formatTimeInput(hhmm));
  };

  const [h24, min] = value ? value.split(":").map(Number) : [NaN, NaN];
  const hour12 = Number.isNaN(h24) ? null : h24 % 12 || 12;
  const pm = Number.isNaN(h24) ? null : h24 >= 12;
  const pad = (n: number) => String(n).padStart(2, "0");
  const minutes = Array.from({ length: Math.ceil(60 / step) }, (_, i) => i * step);
  // A time typed off the step (10:07) still shows as chosen.
  if (!Number.isNaN(min) && !minutes.includes(min)) minutes.splice(minutes.findIndex((m) => m > min) >>> 0, 0, min);
  // With nothing chosen yet, an hour from 8 to 11 is taken as morning and the rest as afternoon (office hours).
  const pickHour = (h: number) => {
    const isPm = pm ?? !(h >= 8 && h <= 11);
    set(`${pad((h % 12) + (isPm ? 12 : 0))}:${pad(Number.isNaN(min) ? 0 : min)}`);
  };
  const pickMinute = (m: number) => set(`${pad(Number.isNaN(h24) ? 9 : h24)}:${pad(m)}`);
  const pickPeriod = (isPm: boolean) => {
    const h = Number.isNaN(h24) ? 9 : h24 % 12;
    set(`${pad(h + (isPm ? 12 : 0))}:${pad(Number.isNaN(min) ? 0 : min)}`);
  };
  const columns: { label: string; options: { key: string; label: string; selected: boolean; pick: () => void }[] }[] = [
    { label: "Hour", options: HOURS.map((h) => ({ key: `h${h}`, label: String(h), selected: hour12 === h, pick: () => pickHour(h) })) },
    { label: "Minutes", options: minutes.map((m) => ({ key: `m${m}`, label: pad(m), selected: min === m, pick: () => pickMinute(m) })) },
    {
      label: "am or pm",
      options: [
        { key: "am", label: "am", selected: pm === false, pick: () => pickPeriod(false) },
        { key: "pm", label: "pm", selected: pm === true, pick: () => pickPeriod(true) },
      ],
    },
  ];

  // Opening shows the chosen hour and minutes in the middle of their columns.
  useLayoutEffect(() => {
    if (!open) return;
    for (const el of pop.current?.querySelectorAll<HTMLElement>('[role="option"][aria-selected="true"]') ?? []) {
      const list = el.parentElement!;
      list.scrollTop = el.offsetTop - list.clientHeight / 2 + el.offsetHeight / 2;
    }
  }, [open, pop]);
  // Keyboard: focus goes to the column being changed, once the picker is placed (it's hidden until then).
  const shown = !!place;
  useEffect(() => {
    if (!shown || focusCol === null) return;
    const list = pop.current?.querySelectorAll<HTMLElement>('[role="listbox"]')[focusCol];
    (list?.querySelector<HTMLElement>('[aria-selected="true"]') ?? list?.querySelector<HTMLElement>('[role="option"]'))?.focus({ preventScroll: false });
  }, [shown, pop, focusCol, value]);

  const onColumnKey = (col: number) => (e: React.KeyboardEvent) => {
    const opts = columns[col]!.options;
    const at = opts.findIndex((o) => o.selected);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = at < 0 ? 0 : (at + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % opts.length;
      opts[next]!.pick();
      setFocusCol(col);
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      setFocusCol((col + (e.key === "ArrowRight" ? 1 : columns.length - 1)) % columns.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      closeToField();
    }
  };

  return (
    <>
      <FieldBox
        props={{ ...props, placeholder: props.placeholder ?? "--:-- --" }}
        anchor={anchor}
        input={input}
        pop={pop}
        open={open}
        close={close}
        popId={popId}
        text={text}
        setText={setText}
        onCommit={commit}
        onArrowDown={() => {
          if (!open) setOpen(true);
          setFocusCol(0);
        }}
        iconName="clock"
        buttonLabel="Open time picker"
        onOpen={() => {
          setFocusCol(null);
          setOpen(true);
        }}
      />
      {open && (
        <PickerPopover id={popId} label="Choose a time" place={place} popRef={pop}>
          <div className="flex items-baseline justify-between px-1">
            <span className="text-xs font-medium text-muted">Time</span>
            <span className="text-lg font-light tabular-nums">{value ? formatTimeInput(value) : "--:--"}</span>
          </div>
          <div className="grid grid-cols-[1fr_1fr_0.9fr] gap-1.5">
            {columns.map((c, ci) => (
              <div key={c.label} className="flex min-w-0 flex-col gap-1">
                <span className="text-center text-[11px] font-medium text-muted" aria-hidden="true">
                  {c.label === "am or pm" ? "" : c.label}
                </span>
                <div role="listbox" aria-label={c.label} onKeyDown={onColumnKey(ci)} className="pm-scroll relative flex max-h-[196px] flex-col gap-0.5 overflow-y-auto rounded-[16px] bg-surface p-1">
                  {c.options.map((o, oi) => (
                    <button
                      type="button"
                      role="option"
                      key={o.key}
                      aria-selected={o.selected}
                      tabIndex={o.selected || (oi === 0 && !c.options.some((x) => x.selected)) ? 0 : -1}
                      onClick={o.pick}
                      className={cn(CELL, "h-8 flex-none text-[13px] tabular-nums", o.selected ? SELECTED : "bg-transparent text-ink hover:bg-raised active:scale-95")}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between border-t border-chip/50 pt-1.5">
            <button
              type="button"
              className={FOOT_BUTTON}
              onClick={() => {
                const [h, m] = timeIST(new Date()).split(":").map(Number);
                const rounded = Math.round((h! * 60 + m!) / step) * step;
                set(`${pad(Math.floor(rounded / 60) % 24)}:${pad(rounded % 60)}`);
              }}
            >
              Now
            </button>
            <div className="flex items-center">
              {clearable && value && (
                <button
                  type="button"
                  className={FOOT_BUTTON}
                  onClick={() => {
                    onChange("");
                    setTextState("");
                    closeToField();
                  }}
                >
                  Clear
                </button>
              )}
              <button type="button" className={cn(FOOT_BUTTON, "text-primary")} onClick={closeToField}>
                Done
              </button>
            </div>
          </div>
        </PickerPopover>
      )}
    </>
  );
}
