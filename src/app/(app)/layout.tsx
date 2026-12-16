import { AppShell } from "@/components/shell/app-shell";
import { requireUser } from "@/server/auth/session";
import { navFor, quickCreateFor } from "@/server/nav";
import { liveSnapshot } from "@/server/services/live";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const live = await liveSnapshot(user);
  return (
    <AppShell
      user={{ name: user.name, email: user.email, initials: user.initials, role: user.role }}
      nav={navFor(user)}
      quickCreate={quickCreateFor(user)}
      live={live}
    >
      {children}
    </AppShell>
  );
}
