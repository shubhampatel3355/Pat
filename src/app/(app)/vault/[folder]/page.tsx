import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { FolderScreen } from "@/components/vault/folder-screen";
import { requireUser } from "@/server/auth/session";
import { env } from "@/server/env";
import { has } from "@/server/policy";
import { FOLDER_BY_SLUG, folderView, vaultFolders } from "@/server/services/vault";
import { activeUserOptions } from "@/server/services/wip";

export const metadata: Metadata = { title: "Contracts & Vault" };

/** A section of the vault (/vault/client), or a folder in it (/vault/client?folder=…). */
export default async function VaultFolderPage({ params, searchParams }: { params: Promise<{ folder: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const slug = (await params).folder;
  const key = FOLDER_BY_SLUG[slug];
  if (!key) notFound();
  const sections = await vaultFolders(user);
  const section = sections.find((f) => f.key === key);
  if (!section) notFound();
  const sp = await searchParams;
  const folderId = typeof sp.folder === "string" ? sp.folder : null;
  const [view, employees] = await Promise.all([folderView(user, key, folderId), has(user, "vault.employee_all") ? activeUserOptions() : Promise.resolve(null)]);
  // A folder that's gone (or not theirs to see): the section instead.
  if (!view) redirect(`/vault/${slug}`);
  const e = env();
  return <FolderScreen section={section} sections={sections} view={view} employees={employees} me={user.id} limits={{ maxMb: e.UPLOAD_MAX_MB, scanned: Boolean(e.CLAMAV_HOST) }} />;
}
