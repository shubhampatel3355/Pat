/** Accounts created by the demo seed. Passwords are test-only values (overridable from the environment). */
const demoPassword = process.env.SEED_DEMO_PASSWORD || "Demo-Password-2026";

export const E2E = {
  owner: {
    email: "pat@patmichaels.in",
    tempPassword: process.env.SEED_OWNER_PASSWORD || "E2e-Owner-Password-2026",
    // Must pass the app's password rules (no "password", no email name).
    newPassword: "Brigade-Road-Sunset-81",
  },
  // The second owner stays on a fixed password, for specs that act as an owner without the first-sign-in flow.
  partner: { email: "arjun@patmichaels.in", password: demoPassword },
  admin: { email: "anita@patmichaels.in", password: demoPassword },
  employee: { email: "neha@patmichaels.in", password: demoPassword },
  // An employee whose storage is all but full (tests/e2e/prepare-db.ts).
  storageFull: { email: "sana@patmichaels.in", password: demoPassword },
};
