import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { Brand } from "@/components/shells/brand";
import { TenantThemeScope, TenantThemeStyle } from "@/components/theme/tenant-theme-scope";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Toaster } from "@/components/ui/toaster";
import { resolveTheme } from "@/lib/theme/tenant-theme";
import { DashboardSample } from "./dashboard-sample";
import { DateTimeDemo, DialogDemo, FormDemo, RetryButton, ToastDemo } from "./demos";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("designSystem");
  return { title: t("title"), robots: { index: false } };
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/**
 * Living reference of the shared components. Builders copy from here.
 * Served on the root domain only (APEX_ONLY_PATHS in src/lib/tenancy/routes.ts; "not found" on
 * every center), so it never reads tenant data and uses the neutral default theme. Static.
 */
export default async function DesignSystemPage() {
  const [t, tu] = await Promise.all([getTranslations("designSystem"), getTranslations("ui")]);
  const theme = resolveTheme(null);
  const s = (key: string) => t(`sample.${key}`);
  // Obviously fake sample tenant, to show how branding is applied.
  const sampleBranded = resolveTheme({
    name: s("tenantName"),
    logoUrl: "/sample/logo.svg",
    primaryColor: "#0f766e",
    secondaryColor: "#fde68a",
  });

  return (
    <main id="main" className="mx-auto flex w-full max-w-5xl flex-col gap-8 p-4 lg:p-8">
      <TenantThemeStyle theme={theme} />
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-muted-foreground">{t("description")}</p>
      </header>

      <Section title={t("sections.theme")}>
        <div className="grid gap-4 md:grid-cols-2">
          {[
            { label: s("defaultTheme"), th: resolveTheme(null), id: "default" },
            { label: s("brandedTheme"), th: sampleBranded, id: "branded" },
          ].map(({ label, th, id }) => (
            <TenantThemeScope key={id} theme={th} data-testid={`theme-${id}`} className="overflow-hidden rounded-lg border">
              <div className="flex h-14 items-center bg-primary px-3 text-primary-foreground">
                <Brand theme={th} />
              </div>
              <div className="flex flex-wrap items-center gap-2 p-4">
                <span className="w-full text-sm text-muted-foreground">{label}</span>
                <Button>{tu("save")}</Button>
                <Button variant="secondary">{tu("cancel")}</Button>
                <Button variant="link">{tu("search")}</Button>
              </div>
            </TenantThemeScope>
          ))}
        </div>
      </Section>

      <Section title={t("sections.buttons")}>
        <div className="flex flex-wrap gap-2">
          <Button>{tu("save")}</Button>
          <Button variant="secondary">{tu("cancel")}</Button>
          <Button variant="outline">{tu("search")}</Button>
          <Button variant="ghost">{tu("close")}</Button>
          <Button variant="destructive">{tu("confirm")}</Button>
          <Button variant="link">{tu("retry")}</Button>
          <Button size="lg">{tu("save")}</Button>
          <Button disabled>{tu("loading")}</Button>
        </div>
      </Section>

      <Section title={t("sections.form")}>
        <FormDemo />
      </Section>

      <Section title={t("sections.dateTime")}>
        <DateTimeDemo />
        <Link href="/design-system/room-booking" className="text-sm underline underline-offset-4">
          {t("roomBooking.link")}
        </Link>
      </Section>

      <Section title={t("sections.badges")}>
        <div className="flex flex-wrap gap-2">
          <Badge variant="success">{s("paid")}</Badge>
          <Badge variant="destructive">{s("overdue")}</Badge>
          <Badge variant="success">{s("present")}</Badge>
          <Badge variant="warning">{s("excused")}</Badge>
          <Badge variant="destructive">{s("absent")}</Badge>
          <Badge variant="secondary">{s("pending")}</Badge>
          <Badge variant="outline">{s("pending")}</Badge>
        </div>
      </Section>

      <Section title={t("sections.table")}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{s("student")}</TableHead>
              <TableHead>{s("className")}</TableHead>
              <TableHead>{s("status")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>{s("studentA")}</TableCell>
              <TableCell>{s("classA")}</TableCell>
              <TableCell>
                <Badge variant="success">{s("paid")}</Badge>
              </TableCell>
            </TableRow>
            <TableRow>
              <TableCell>{s("studentB")}</TableCell>
              <TableCell>{s("classB")}</TableCell>
              <TableCell>
                <Badge variant="destructive">{s("overdue")}</Badge>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </Section>

      <Section title={t("sections.dialog")}>
        <div>
          <DialogDemo />
        </div>
      </Section>

      <Section title={t("sections.toast")}>
        <div>
          <ToastDemo />
        </div>
      </Section>

      <Section title={t("sections.states")}>
        <div className="grid gap-4 md:grid-cols-2">
          <EmptyState title={tu("empty.title")} description={tu("empty.description")} />
          <ErrorState title={tu("error.title")} description={tu("error.description")} action={<RetryButton />} />
        </div>
      </Section>
      <Section title={t("sections.dashboard")}>
        <p className="text-sm text-muted-foreground">{t("dashboard.intro")}</p>
        <DashboardSample />
      </Section>
      <Toaster />
    </main>
  );
}
