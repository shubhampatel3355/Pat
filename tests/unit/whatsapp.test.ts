import { describe, expect, it } from "vitest";
import { cabBookingMessage, whatsappLink, whatsappNumber } from "@/lib/whatsapp";

describe("whatsappNumber", () => {
  it("adds India's country code to a ten-digit number", () => {
    expect(whatsappNumber("9620457017")).toBe("919620457017");
    expect(whatsappNumber("096204 57017")).toBe("919620457017");
  });
  it("keeps a number that already has a country code", () => {
    expect(whatsappNumber("+91 96204 57017")).toBe("919620457017");
    expect(whatsappNumber("+44 20 7946 0958")).toBe("442079460958");
  });
  it("refuses what isn't a phone number", () => {
    expect(whatsappNumber("")).toBeNull();
    expect(whatsappNumber("12345")).toBeNull();
    expect(whatsappNumber("1234567890123456")).toBeNull();
  });
});

describe("whatsappLink", () => {
  it("opens WhatsApp Web on a computer and the app on a phone, with the message typed in", () => {
    expect(whatsappLink("919620457017", "Hi & bye", "web")).toBe("https://web.whatsapp.com/send?phone=919620457017&text=Hi%20%26%20bye");
    expect(whatsappLink("919620457017", "Line 1\nLine 2", "app")).toBe("https://wa.me/919620457017?text=Line%201%0ALine%202");
  });
});

describe("cabBookingMessage", () => {
  it("lists the booking", () => {
    const text = cabBookingMessage({
      company: "Pat Michaels",
      carType: "SUV",
      clientName: " Zeta Fintech ",
      pickupDate: "2026-12-02",
      pickupTime: "17:30",
      pickupLocation: "Office — 14, Lavelle Road",
      passenger: "Shubham Patel",
    });
    expect(text).toBe(
      [
        "*Cab booking · Pat Michaels*",
        "Car: SUV (6 seats)",
        "Client: Zeta Fintech",
        "Date: Wednesday, 2 Dec 2026",
        "Time: 5:30 pm",
        "Pick-up: Office — 14, Lavelle Road",
        "For: Shubham Patel",
      ].join("\n"),
    );
  });
});
