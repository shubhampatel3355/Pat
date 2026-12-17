import { gridMinWidth } from "@/lib/grid-width";
import { cn } from "./cn";

/** Rows' column gap (gap-3) and side padding (px-3 on each side), for working out the table's minimum width. */
const COLUMN_GAP = 12;
const ROW_PADDING = 24;

/**
 * The prototype's list pattern: a tray (`card`, radius 24, padding 8) holding a header row and
 * row cards (`surface`, radius 16, min-height 56) on a shared CSS grid template.
 * The table is never narrower than its columns need (so the last column can't spill out of the
 * rows); `minWidth` can ask for more, to give flexible columns room before it scrolls.
 */
export function RowTable({ minWidth = 0, columns, label, children, className }: { minWidth?: number; columns: string; label: string; children: React.ReactNode; className?: string }) {
  const width = Math.max(minWidth, gridMinWidth(columns, COLUMN_GAP, ROW_PADDING));
  return (
    <div className={cn("pm-scroll-x relative overflow-x-auto rounded-card bg-card p-2", className)}>
      <div role="table" aria-label={label} className="flex flex-col gap-1" style={{ minWidth: width, ["--cols" as string]: columns }}>
        {children}
      </div>
    </div>
  );
}

export function RowHead({ children }: { children: React.ReactNode }) {
  return (
    <div role="row" className="grid h-10 items-center gap-3 px-3 text-xs font-medium text-muted" style={{ gridTemplateColumns: "var(--cols)" }}>
      {children}
    </div>
  );
}

export function HeadCell({ children, align = "left", className }: { children?: React.ReactNode; align?: "left" | "right"; className?: string }) {
  return (
    <span role="columnheader" className={cn(align === "right" && "text-right", className) || undefined}>
      {children}
    </span>
  );
}

export function Row({ id, children, highlighted, className, style, onClick }: { id?: string; children: React.ReactNode; highlighted?: boolean; className?: string; style?: React.CSSProperties; onClick?: () => void }) {
  return (
    <div
      id={id}
      role="row"
      onClick={onClick}
      className={cn(
        "grid min-h-14 items-center gap-3 rounded-row px-3 text-[13px] transition-[background-color,box-shadow,translate] duration-[1000ms,120ms,180ms] ease-standard hover:shadow-hover",
        highlighted ? "bg-primary-tint" : "bg-surface",
        onClick && "cursor-pointer",
        className,
      )}
      style={{ gridTemplateColumns: "var(--cols)", ...style }}
    >
      {children}
    </div>
  );
}

export function Cell({ children, className, align = "left" }: { children?: React.ReactNode; className?: string; align?: "left" | "right" }) {
  return (
    <div role="cell" className={cn("min-w-0", align === "right" && "text-right", className)}>
      {children}
    </div>
  );
}
