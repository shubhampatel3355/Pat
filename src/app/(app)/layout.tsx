import { AppShell } from "@/components/shell/app-shell";
import { requireUser } from "@/server/auth/session";
import { navFor, quickCreateFor } from "@/server/nav";
import { financeFromTally } from "@/server/services/finance-tally";
import { liveSnapshot } from "@/server/services/live";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const [live, fromTally] = await Promise.all([liveSnapshot(user), financeFromTally()]);
  return (
    <AppShell
      user={{ name: user.name, email: user.email, initials: user.initials, role: user.role }}
      nav={navFor(user)}
      quickCreate={quickCreateFor(user, !fromTally)}
      live={live}
    >
      {children}
    </AppShell>
  );
}
