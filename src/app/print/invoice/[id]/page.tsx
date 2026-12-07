import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { InvoiceDocument } from "@/components/invoice/invoice-document";
import { getApiUser } from "@/server/auth/session";
import { companyProfile } from "@/server/company";
import { verifyPayload } from "@/server/crypto";
import { db } from "@/server/db";
import { can } from "@/server/policy";
import { invoiceScope } from "@/server/policy/scopes";
import { invoiceInclude, toDocData } from "@/server/services/invoices";

export const metadata: Metadata = { title: "Invoice" };

/** Bare, printable invoice. Used by Chromium (signed `t` token) and by signed-in users with invoice access. */
export default async function PrintInvoicePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const token = verifyPayload<{ kind: string; id: string }>("print", typeof sp.t === "string" ? sp.t : null);
  const fromToken = token?.kind === "invoice" && token.id === id;
  const user = fromToken ? null : await getApiUser();
  if (!fromToken && (!user || !can(user, "view", { type: "invoice" }))) notFound();
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const invoice = await db.invoice.findFirst({ where: fromToken ? { id } : { AND: [invoiceScope(user!), { id }] }, include: invoiceInclude });
  if (!invoice) notFound();
  return (
    <main style={{ display: "flex", justifyContent: "center", background: "#fff" }}>
      <InvoiceDocument data={toDocData(invoice)} company={companyProfile()} flat />
    </main>
  );
}
