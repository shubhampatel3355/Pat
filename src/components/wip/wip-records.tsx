"use client";

import { memo } from "react";
import type { WipRemark } from "@/generated/prisma/enums";
import { CLOSED_REMARKS, tint, WIP_REMARK, WIP_REMARKS } from "@/lib/constants";
import { formatDate } from "@/lib/dates";
import { formatCompactINR } from "@/lib/money";
import { areaLabel, LANDLORD_TYPE_LABEL, rateLabel, rentLine } from "@/lib/wip";
import type { BrokerChip, WipRowDto } from "@/server/services/wip";
import { Avatar } from "../ui/bits";
import { cn } from "../ui/cn";
import { Icon } from "../ui/icon";
import { Cell, HeadCell, Row, RowHead, RowTable } from "../ui/row-table";

export interface WipRecordsProps {
  rows: WipRowDto[];
  today: string;
  monthEnd: string;
  /** The row that just changed or was opened from a link: it glows once. */
  fresh: string | null;
  remarkPending: boolean;
  onEdit: (row: WipRowDto) => void;
  onRemark: (row: WipRowDto, remark: WipRemark) => void;
}

/** One card or table row. Memoised: searching, filtering or editing one row doesn't re-render the others. */
interface RecordProps extends Omit<WipRecordsProps, "rows" | "fresh"> {
  row: WipRowDto;
  highlighted: boolean;
}

const place = (r: WipRowDto) => [r.building, r.location].filter(Boolean).join(", ");

/** The tenant's name, wrapping to two lines: a button that opens the row for people who can edit it. */
function TenantName({ row, onEdit, className }: { row: WipRowDto; onEdit: (row: WipRowDto) => void; className?: string }) {
  const text = <span className="line-clamp-2 break-words">{row.tenantName}</span>;
  return row.canEdit ? (
    <button
      type="button"
      onClick={() => onEdit(row)}
      title={`Edit ${row.tenantName}`}
      className={cn("min-w-0 cursor-pointer border-0 bg-transparent p-0 text-left text-ink transition-colors hover:text-link", className)}
    >
      {text}
    </button>
  ) : (
    <span className={cn("min-w-0", className)} title={row.tenantName}>
      {text}
    </span>
  );
}

/** The closure date: blue once it has passed on an open row, tinted when it falls this month. */
function ClosureChip({ row, today, monthEnd }: { row: WipRowDto; today: string; monthEnd: string }) {
  const open = !CLOSED_REMARKS.includes(row.remark);
  const past = open && row.closureDate < today;
  const soon = !past && row.closureDate <= monthEnd;
  return (
    <span
      className="inline-flex h-6 items-center whitespace-nowrap rounded-pill px-2.5 text-[11px] font-medium tabular-nums"
      style={{ background: past ? "var(--color-primary)" : soon ? "var(--color-primary-tint)" : "var(--color-chip-2)", color: past ? "#fff" : soon ? "var(--color-navy-950)" : "var(--color-muted)" }}
    >
      {formatDate(row.closureDate)}
      {past ? " · overdue" : ""}
    </span>
  );
}

/** The remark pill: a select for people who can edit the row, the same pill as plain text for everyone else. */
function RemarkSelect({ row, pending, onRemark }: { row: WipRowDto; pending: boolean; onRemark: WipRecordsProps["onRemark"] }) {
  const meta = WIP_REMARK[row.remark];
  return (
    <div className="relative flex min-w-0 items-center">
      <span className="pointer-events-none absolute left-3 h-[7px] w-[7px] rounded-pill" style={{ background: meta.color }} />
      {row.canEdit ? (
        <>
          <select
            aria-label={`Remark for ${row.tenantName}`}
            value={row.remark}
            disabled={pending}
            onChange={(e) => onRemark(row, e.target.value as WipRemark)}
            className="h-[34px] w-full min-w-0 cursor-pointer appearance-none truncate rounded-pill border-0 pl-[26px] pr-[30px] text-xs font-medium text-ink outline-none focus:shadow-focus disabled:cursor-wait"
            style={{ background: tint(meta.color) }}
          >
            {WIP_REMARKS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <Icon name="chevronDown" size={12} strokeWidth={2} color="var(--color-muted)" className="pointer-events-none absolute right-3" />
        </>
      ) : (
        <span className="flex h-[34px] w-full items-center truncate rounded-pill pl-[26px] pr-3 text-xs font-medium" style={{ background: tint(meta.color) }}>
          {meta.label}
        </span>
      )}
    </div>
  );
}

/** A broker with their initials; long names wrap to a second line instead of being cut off. */
function Broker({ b, size = 24 }: { b: BrokerChip; size?: number }) {
  return (
    <span className="flex min-w-0 items-center gap-2" title={b.name}>
      <Avatar initials={b.initials} size={size} ring={false} />
      <span className="line-clamp-2 min-w-0 break-words leading-4">{b.name}</span>
    </span>
  );
}

function Brokers({ brokers, size }: { brokers: BrokerChip[]; size?: number }) {
  if (!brokers.length)
    return (
      <span className="flex items-center gap-2 text-muted">
        <Avatar initials="—" size={size ?? 24} tone="dashed" />—
      </span>
    );
  return brokers.map((b) => <Broker key={`${b.userId ?? "outside"}-${b.name}`} b={b} size={size} />);
}

// ── Grid ─────────────────────────────────────────────────────────────────────────

function Detail({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5", className)}>
      <dt className="text-[11px] text-muted">{label}</dt>
      <dd className="m-0 min-w-0 break-words text-[13px] leading-[18px]">{children}</dd>
    </div>
  );
}

const WipCard = memo(function WipCard({ row: r, today, monthEnd, highlighted, remarkPending, onEdit, onRemark }: RecordProps) {
  return (
    <li
      id={`wip-${r.id}`}
      className={cn(
        // Off-screen cards skip rendering until they scroll into view, so a long WIP stays quick.
        "flex min-w-0 flex-col gap-3 rounded-[20px] p-4 shadow-raised transition-[background-color,translate,box-shadow] duration-200 ease-spring [contain-intrinsic-size:auto_360px] [content-visibility:auto] hover:-translate-y-0.5 hover:shadow-hover",
        highlighted ? "bg-primary-tint" : "bg-card",
      )}
    >
      <div className="flex items-start gap-3">
        <Avatar initials={r.initials} size={40} />
        {/* Room for a one-line name over a two-line place, so the fees boxes line up across a row of cards. */}
        <div className="flex min-h-14 min-w-0 flex-1 flex-col gap-0.5 pt-0.5">
          <TenantName row={r} onEdit={onEdit} className="text-[15px] font-medium leading-5" />
          <span className="line-clamp-2 break-words text-xs text-muted">{place(r) || "—"}</span>
        </div>
        <span className="flex-none rounded-pill bg-surface px-2 py-0.5 text-[11px] tabular-nums text-muted" title={`Sl. No. ${r.sl}`}>
          #{r.sl}
        </span>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2 rounded-[16px] bg-surface px-3.5 py-3">
        <div className="flex flex-col">
          <span className="text-[11px] text-muted">Estimated fees</span>
          <span className="text-2xl font-light leading-7 tabular-nums">{formatCompactINR(r.estFeesPaise)}</span>
        </div>
        <div className="flex flex-col items-end gap-1">
          <span className="text-[11px] text-muted">Est. closure</span>
          <ClosureChip row={r} today={today} monthEnd={monthEnd} />
        </div>
      </div>

      <dl className="m-0 grid grid-cols-2 gap-x-3 gap-y-2.5">
        <Detail label="Area / Seats">{areaLabel(r.pricingBasis, r.areaSqft, r.seats)}</Detail>
        <Detail label="Price / Rent">
          {rateLabel(r.pricingBasis, r.ratePaise)}
          <span className="block text-[11px] text-muted">{rentLine(r.pricingBasis, r.monthlyRentPaise)}</span>
        </Detail>
        <Detail label={LANDLORD_TYPE_LABEL[r.landlordType]} className="col-span-2">
          {r.landlordName || "—"}
        </Detail>
      </dl>

      <dl className="m-0 flex flex-col gap-2 border-t border-chip/60 pt-3">
        {(
          [
            ["Primary", r.primary],
            ["Secondary", r.secondary],
          ] as const
        ).map(([label, brokers]) => (
          <div key={label} className="grid grid-cols-[72px_minmax(0,1fr)] items-start gap-2">
            <dt className="pt-1 text-[11px] text-muted">{label}</dt>
            <dd className="m-0 flex min-w-0 flex-col gap-1.5 text-[13px]">
              <Brokers brokers={brokers} size={22} />
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-auto">
        <RemarkSelect row={r} pending={remarkPending} onRemark={onRemark} />
      </div>
    </li>
  );
});

/** Grid view (the default): one card per tenant / lead, as many columns as fit. */
export function WipGrid({ rows, fresh, ...rest }: WipRecordsProps) {
  return (
    <ul role="list" aria-label="Work in progress" className="pm-stagger m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-2 p-0">
      {rows.map((r) => (
        <WipCard key={r.id} row={r} highlighted={fresh === r.id} {...rest} />
      ))}
    </ul>
  );
}

// ── List ─────────────────────────────────────────────────────────────────────────

/**
 * Columns grow with the window and never shrink below what their content needs. On narrower screens the table
 * scrolls sideways with the tenant held at the left and the remark at the right, so every row stays identifiable
 * and its remark editable without scrolling.
 */
const COLUMNS =
  "48px minmax(180px,1.5fr) minmax(96px,.7fr) minmax(130px,.9fr) minmax(140px,1fr) minmax(130px,1fr) minmax(110px,.7fr) minmax(160px,1.1fr) minmax(160px,1.1fr) 150px 180px";
/**
 * Pinned cells reach over the row padding and the gap beside them (and, once pinned, over the tray padding: the
 * offsets are -8px), and their background covers what slides under them. Phones pin only the tenant: two pinned
 * columns would leave no room for the rest.
 */
const PIN_LEFT = "sticky -left-2 z-[1] -ml-3 flex items-center self-stretch pl-3";
const PIN_RIGHT = "sticky -right-2 z-[1] -mr-3 -ml-3 flex items-center self-stretch pl-3 pr-3 max-sm:static";
const PIN_ROW = "-my-2 bg-inherit py-2";

const WipListRow = memo(function WipListRow({ row: r, today, monthEnd, highlighted, remarkPending, onEdit, onRemark }: RecordProps) {
  return (
    <Row id={`wip-${r.id}`} highlighted={highlighted} className="py-2">
      <Cell className="tabular-nums text-muted">{r.sl}</Cell>
      <Cell className={cn(PIN_LEFT, PIN_ROW, "gap-2.5 rounded-l-row")}>
        <Avatar initials={r.initials} size={32} />
        <TenantName row={r} onEdit={onEdit} className="text-sm leading-[18px]" />
      </Cell>
      <Cell>{areaLabel(r.pricingBasis, r.areaSqft, r.seats)}</Cell>
      <Cell className="flex flex-col">
        <span>{rateLabel(r.pricingBasis, r.ratePaise)}</span>
        <span className="text-[11px] text-muted">{rentLine(r.pricingBasis, r.monthlyRentPaise)}</span>
      </Cell>
      <Cell className="flex flex-col">
        <span className="line-clamp-2 break-words">{r.building || "—"}</span>
        <span className="line-clamp-2 break-words text-[11px] text-muted">{r.location}</span>
      </Cell>
      <Cell className="flex flex-col">
        <span className="line-clamp-2 break-words">{r.landlordName || "—"}</span>
        <span className="text-[11px] text-muted">{LANDLORD_TYPE_LABEL[r.landlordType]}</span>
      </Cell>
      <Cell align="right" className="pr-4 tabular-nums">
        {formatCompactINR(r.estFeesPaise)}
      </Cell>
      <Cell className="flex flex-col gap-1.5">
        <Brokers brokers={r.primary} />
      </Cell>
      <Cell className="flex flex-col gap-1.5">
        <Brokers brokers={r.secondary} />
      </Cell>
      <Cell>
        <ClosureChip row={r} today={today} monthEnd={monthEnd} />
      </Cell>
      <Cell className={cn(PIN_RIGHT, PIN_ROW, "rounded-r-row")}>
        <RemarkSelect row={r} pending={remarkPending} onRemark={onRemark} />
      </Cell>
    </Row>
  );
});

/** List view: the table, one row per tenant / lead. */
export function WipList({ rows, fresh, ...rest }: WipRecordsProps) {
  return (
    <RowTable columns={COLUMNS} label="Work in progress">
      <RowHead>
        <HeadCell>Sl. No.</HeadCell>
        <HeadCell className={cn(PIN_LEFT, "bg-card")}>Tenant Name</HeadCell>
        <HeadCell>Area / Seats</HeadCell>
        <HeadCell>Price / Rent</HeadCell>
        <HeadCell>Location</HeadCell>
        <HeadCell>Landlord / Operator</HeadCell>
        <HeadCell align="right" className="pr-4">
          Estimated Fees
        </HeadCell>
        <HeadCell>Primary Broker</HeadCell>
        <HeadCell>Secondary Broker</HeadCell>
        <HeadCell>Est. Closure Date</HeadCell>
        <HeadCell className={cn(PIN_RIGHT, "bg-card")}>Remark</HeadCell>
      </RowHead>
      {rows.map((r) => (
        <WipListRow key={r.id} row={r} highlighted={fresh === r.id} {...rest} />
      ))}
    </RowTable>
  );
}
