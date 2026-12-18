/**
 * E2E ONLY — loads the demo data into a throwaway database and puts the accounts the specs use into a known
 * state. Refuses to touch anything that doesn't look like a test database.
 *
 *   DATABASE_URL=…/patmichaels_test pnpm exec tsx tests/e2e/prepare-db.ts
 */
import "dotenv/config";
import { hash } from "@node-rs/argon2";
import { createSeedClient } from "../../prisma/seed";
import { seedDemo } from "../../prisma/seed-demo";
import { ARGON2_OPTIONS } from "../../src/server/auth/argon-options";
import { E2E } from "./accounts";

const dbName = (process.env.DATABASE_URL ?? "").split("?")[0]!.split("/").pop() ?? "";
if (process.env.NODE_ENV === "production" || !/_(test|e2e)$/.test(dbName)) {
  console.error(`prepare-db refuses to run against "${dbName}" — point DATABASE_URL at a *_test or *_e2e database`);
  process.exit(1);
}

async function main() {
  const prisma = createSeedClient();
  try {
    // Every run starts from the default permissions (the seed puts the default rows back).
    await prisma.$executeRaw`DELETE FROM permissions`;
    await seedDemo(prisma, () => {});
    // The owner starts every run on a temporary password, so the first-sign-in spec is repeatable.
    await prisma.user.update({
      where: { email: E2E.owner.email },
      data: { passwordHash: await hash(E2E.owner.tempPassword, ARGON2_OPTIONS), mustChangePassword: true, sessionVersion: { increment: 1 } },
    });
    await prisma.user.update({
      where: { email: E2E.partner.email },
      data: { passwordHash: await hash(E2E.partner.password, ARGON2_OPTIONS), mustChangePassword: false, active: true, sessionVersion: { increment: 1 } },
    });
    await prisma.$executeRaw`DELETE FROM rate_limits WHERE key LIKE 'login:%'`;
    // Finance starts on the app's own figures: TallyPrime's books only arrive in tally-finance.spec.ts.
    await prisma.$executeRaw`DELETE FROM tally_vouchers`;
    await prisma.$executeRaw`DELETE FROM tally_ledgers`;
    // Nothing has been read from the Tally PC yet: every report is due, and Settings waits for the PC.
    await prisma.$executeRaw`DELETE FROM tally_sync_reports`;
    await prisma.$executeRaw`DELETE FROM settings WHERE key IN ('tally.books', 'tally.agent')`;
    // Contracts & Vault: no folders yet. Sana's uploads take up all but 10 KB of her 2 GB: her demo files and one big one
    // (a record only: there's no such file in storage), for vault-folders.spec.ts.
    await prisma.$executeRaw`UPDATE files SET deleted_at = now() WHERE vault_folder_id IS NOT NULL AND deleted_at IS NULL`;
    await prisma.$executeRaw`DELETE FROM vault_folders`;
    await prisma.$executeRaw`DELETE FROM files WHERE storage_key = 'e2e/storage-filler.zip'`;
    await prisma.$executeRaw`
      INSERT INTO files (id, folder_id, name, storage_key, size_bytes, mime, sha256, owner_user_id, uploaded_by_id, scan_status, created_at, updated_at)
      SELECT gen_random_uuid(), f.id, 'Site survey photos (archive).zip', 'e2e/storage-filler.zip',
        1999990000 - COALESCE((SELECT SUM(x.size_bytes) FROM files x WHERE x.uploaded_by_id = u.id AND x.deleted_at IS NULL), 0)::int,
        'application/zip', repeat('0', 64), u.id, u.id, 'SKIPPED', now(), now()
      FROM folders f, users u WHERE f.key = 'EMPLOYEE_DOCUMENTS' AND u.email = ${E2E.storageFull.email}`;
    // Achievements: nobody has cleared theirs, and the deals achievements-clear.spec.ts records are gone.
    await prisma.$executeRaw`UPDATE users SET achievements_cleared_at = NULL`;
    await prisma.$executeRaw`DELETE FROM achievements WHERE meta = 'E2E test deal'`;
    // Tasks made by followups-tasks.spec.ts (their comments go with them).
    await prisma.$executeRaw`DELETE FROM tasks WHERE title LIKE 'E2E %'`;
    // Leave Management starts empty: only the built-in Paid, Unpaid and Menstrual Leave (all on), no Paid Leave credited
    // yet (the first page or the leave-credit job credits it), no holidays, nobody's gender or department.
    await prisma.$executeRaw`DELETE FROM leave_requests`;
    await prisma.$executeRaw`DELETE FROM leave_credits`;
    await prisma.$executeRaw`DELETE FROM leave_types WHERE code IS NULL`;
    await prisma.$executeRaw`UPDATE leave_types SET active = true WHERE code IS NOT NULL`;
    await prisma.$executeRaw`DELETE FROM holidays`;
    await prisma.$executeRaw`UPDATE users SET gender = NULL, department = NULL`;
    console.log(`E2E database ${dbName} ready`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
