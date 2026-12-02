import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { VehiclesScreen } from "@/components/vehicles/vehicles-screen";
import { defaultPickupSlot, isoDateIST } from "@/lib/dates";
import { whatsappNumber } from "@/lib/whatsapp";
import { requireUser } from "@/server/auth/session";
import { env } from "@/server/env";
import { can } from "@/server/policy";
import { bookingPeople, cabStats, listCabBookings, pickupSuggestions } from "@/server/services/vehicles";

export const metadata: Metadata = { title: "Vehicle Management" };

export default async function VehiclesPage() {
  const user = await requireUser();
  if (!can(user, "view", { type: "cab" })) notFound();
  const today = isoDateIST();
  const [rows, stats, people, places] = await Promise.all([listCabBookings(user, today), cabStats(today), bookingPeople(), pickupSuggestions()]);
  const e = env();
  const cabDesk = whatsappNumber(e.CAB_WHATSAPP_NUMBER);
  return (
    <VehiclesScreen
      rows={rows}
      stats={stats}
      people={people}
      places={places}
      me={user.id}
      today={today}
      defaultPickup={defaultPickupSlot()}
      whatsapp={cabDesk ? { number: cabDesk, company: e.COMPANY_SHORT_NAME } : null}
    />
  );
}
