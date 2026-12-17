import type { LandlordType, PricingBasis, WipRemark } from "@/generated/prisma/enums";
import { formatCompactINR, groupIndian, PAISE_PER_RUPEE } from "./money";

export const PRICING_BASIS_LABEL: Record<PricingBasis, string> = { PER_SQFT: "Per sq ft", PER_SEAT: "Per seat", LUMPSUM: "Lumpsum" };
export const LANDLORD_TYPE_LABEL: Record<LandlordType, string> = { LANDLORD: "Landlord", OPERATOR: "Operator" };

/** How WIP is laid out: cards (the default) or the table. */
export type WipView = "grid" | "list";
export const isWipView = (v: unknown): v is WipView => v === "grid" || v === "list";

/** What the WIP search looks through. */
export interface WipSearchable {
  tenantName: string;
  building: string;
  location: string;
  landlordName: string;
  remark: WipRemark;
  primary: { name: string }[];
  secondary: { name: string }[];
}

/**
 * The WIP screen's search and remark filter, shared with the export so "filtered rows" are the rows on screen:
 * every word of the query must appear in the tenant, building, location, landlord / operator or a broker's name.
 */
export function wipMatches(r: WipSearchable, query: string, remark: WipRemark | "ALL"): boolean {
  if (remark !== "ALL" && r.remark !== remark) return false;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [r.tenantName, r.building, r.location, r.landlordName, ...r.primary.map((b) => b.name), ...r.secondary.map((b) => b.name)].join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** Monthly rent from the pricing basis. Estimated brokerage fees = one month's rent. */
export function monthlyRentPaise(basis: PricingBasis, ratePaise: number, areaSqft: number | null, seats: number | null): number {
  if (basis === "PER_SQFT") return (areaSqft ?? 0) * ratePaise;
  if (basis === "PER_SEAT") return (seats ?? 0) * ratePaise;
  return ratePaise;
}

const FEE_MONTHS = 1;

export function estimatedFeesPaise(basis: PricingBasis, ratePaise: number, areaSqft: number | null, seats: number | null): number {
  return monthlyRentPaise(basis, ratePaise, areaSqft, seats) * FEE_MONTHS;
}

/** "₹ 92 / sq ft", "₹ 9,500 / seat", "Lumpsum". */
export function rateLabel(basis: PricingBasis, ratePaise: number): string {
  if (basis === "LUMPSUM") return "Lumpsum";
  const rupees = Math.floor(ratePaise / PAISE_PER_RUPEE);
  const paise = ratePaise % PAISE_PER_RUPEE;
  const amount = paise ? `${groupIndian(String(rupees))}.${String(paise).padStart(2, "0").replace(/0$/, "")}` : groupIndian(String(rupees));
  return `₹ ${amount} / ${basis === "PER_SQFT" ? "sq ft" : "seat"}`;
}

/** "₹ 11.5 L / month" or "₹ 5 L fixed". */
export function rentLine(basis: PricingBasis, monthlyPaise: number): string {
  return basis === "LUMPSUM" ? `${formatCompactINR(monthlyPaise)} fixed` : `${formatCompactINR(monthlyPaise)} / month`;
}

export function areaLabel(basis: PricingBasis, areaSqft: number | null, seats: number | null): string {
  if (basis === "PER_SQFT" && areaSqft) return `${groupIndian(String(areaSqft))} sq ft`;
  if (basis === "PER_SEAT" && seats) return `${groupIndian(String(seats))} seats`;
  return "—";
}
