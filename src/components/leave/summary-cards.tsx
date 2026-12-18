import { cn } from "../ui/cn";

export interface SummaryCard {
  k: string;
  v: string;
  sub: string;
  /** The one card that leads the row, on the brand blue. */
  blue?: boolean;
}

/**
 * The row of figures at the top of Leave Management and of an employee's Leaves page: same size, type and spacing.
 * Two to a row on a phone, so the form below stays near; as many as fit on wider screens.
 */
export function SummaryCards({ label, cards }: { label: string; cards: SummaryCard[] }) {
  return (
    <section aria-label={label} className="pm-stagger grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fit,minmax(190px,1fr))]">
      {cards.map((c) => (
        <div key={c.k} role="group" aria-label={`${c.k}: ${c.v}`} className={cn("flex min-h-28 flex-col gap-1.5 rounded-[20px] p-4", c.blue ? "bg-blue-hero text-white shadow-blue" : "bg-card shadow-raised")}>
          <span className="text-[13px] font-medium">{c.k}</span>
          <span className="text-4xl font-light leading-10 tracking-[-.02em]">{c.v}</span>
          <span className={cn("line-clamp-2 text-xs", c.blue ? "text-white/88" : "text-muted")} title={c.sub}>
            {c.sub}
          </span>
        </div>
      ))}
    </section>
  );
}
