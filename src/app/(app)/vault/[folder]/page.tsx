import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { FolderScreen } from "@/components/vault/folder-screen";
import { requireUser } from "@/server/auth/session";
import { env } from "@/server/env";
import { has } from "@/server/policy";
import { FOLDER_BY_SLUG, ownFolderView, vaultFiles, vaultFolders } from "@/server/services/vault";
import { activeUserOptions } from "@/server/services/wip";

export const metadata: Metadata = { title: "Contracts & Vault" };

/** A section of the vault (/vault/client), or a folder someone made (/vault/<its id>). */
export default async function VaultFolderPage({ params }: { params: Promise<{ folder: string }> }) {
  const user = await requireUser();
  const slug = (await params).folder;
  const e = env();
  const limits = { maxMb: e.UPLOAD_MAX_MB, scanned: Boolean(e.CLAMAV_HOST) };
  const key = FOLDER_BY_SLUG[slug];
  const sections = await vaultFolders(user);

  if (!key) {
    if (!/^[0-9a-f-]{36}$/i.test(slug)) notFound();
    const view = await ownFolderView(user, slug);
    // A folder that's gone (or not theirs to see): back to the vault.
    if (!view) redirect("/vault");
    return <FolderScreen section={null} folder={view.folder} files={view.files} sections={sections} employees={null} me={user.id} limits={limits} />;
  }

  const section = sections.find((f) => f.key === key);
  if (!section) notFound();
  const [files, employees] = await Promise.all([vaultFiles(user, key), has(user, "vault.employee_all") ? activeUserOptions() : Promise.resolve(null)]);
  return <FolderScreen section={section} folder={null} files={files} sections={sections} employees={employees} me={user.id} limits={limits} />;
}
