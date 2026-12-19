import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { TenantThemeStyle } from "@/components/theme/tenant-theme-scope";
import { resolveTheme } from "@/lib/theme/tenant-theme";
import { BookingFormAfter, BookingFormBefore } from "./booking-form-demo";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("designSystem.roomBooking");
  return { title: t("title"), robots: { index: false } };
}

/**
 * Design-only proposal (issue #477, item 1): how the room booking form of /staff/rooms/calendar looks with the app's
 * DateInput and TimeInput (24-hour, day first) instead of two `datetime-local` fields. The real form is not changed
 * yet; this page is served on the root domain like /design-system and saves nothing.
 */
export default async function RoomBookingDesignPage() {
  const t = await getTranslations("designSystem.roomBooking");
  return (
    <main id="main" className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 lg:p-8">
      <TenantThemeStyle theme={resolveTheme(null)} />
      <header className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">{t("proposal")}</p>
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-muted-foreground">{t("description")}</p>
      </header>
      <div className="grid gap-6 md:grid-cols-2">
        <section className="flex flex-col gap-3 rounded-lg border p-4" aria-labelledby="rb-before">
          <h2 id="rb-before" className="text-lg font-semibold">{t("beforeTitle")}</h2>
          <p className="text-sm text-muted-foreground">{t("beforeNote")}</p>
          <BookingFormBefore />
        </section>
        <section className="flex flex-col gap-3 rounded-lg border p-4" aria-labelledby="rb-after">
          <h2 id="rb-after" className="text-lg font-semibold">{t("afterTitle")}</h2>
          <p className="text-sm text-muted-foreground">{t("afterNote")}</p>
          <BookingFormAfter />
        </section>
      </div>
    </main>
  );
}
