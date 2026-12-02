import { CAR_TYPES } from "./constants";
import { formatLongDate, formatTime12 } from "./dates";

/**
 * A phone number as WhatsApp wants it: digits only, with the country code.
 * "+91 96204 57017", "096204 57017" and "9620457017" all give "919620457017" (Indian numbers get +91).
 * Null when it isn't a usable number.
 */
export function whatsappNumber(raw: string): string | null {
  const digits = raw.replace(/\D/g, "").replace(/^0+/, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.length >= 11 && digits.length <= 15) return digits;
  return null;
}

/** A chat with `number`, the message already typed in: WhatsApp Web on a computer, the WhatsApp app on a phone. */
export function whatsappLink(number: string, text: string, on: "web" | "app"): string {
  const message = encodeURIComponent(text);
  return on === "web" ? `https://web.whatsapp.com/send?phone=${number}&text=${message}` : `https://wa.me/${number}?text=${message}`;
}

export interface CabMessageInput {
  company: string;
  carType: string;
  clientName: string;
  pickupDate: string;
  pickupTime: string;
  pickupLocation: string;
  passenger: string;
}

/** The booking, as a WhatsApp message (*…* is bold in WhatsApp). */
export function cabBookingMessage(b: CabMessageInput): string {
  const car = CAR_TYPES.find((c) => c.value === b.carType);
  return [
    `*Cab booking · ${b.company}*`,
    `Car: ${car ? `${car.label} (${car.seats})` : b.carType}`,
    `Client: ${b.clientName.trim()}`,
    `Date: ${formatLongDate(b.pickupDate)}`,
    `Time: ${formatTime12(b.pickupTime)}`,
    `Pick-up: ${b.pickupLocation.trim()}`,
    `For: ${b.passenger}`,
  ].join("\n");
}
