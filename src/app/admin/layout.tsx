import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { ClientMessages } from "@/i18n/client-messages";

// The platform support host (ADR 0027): its own plain header, no center branding, no center menu.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("supportAdmin");
  return { title: t("title"), robots: { index: false, follow: false } };
}

export default function Layout({ children }: { children: ReactNode }) {
  return <ClientMessages area="admin">{children}</ClientMessages>;
}
