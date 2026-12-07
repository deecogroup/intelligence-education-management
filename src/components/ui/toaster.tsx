"use client";

import { Toaster as Sonner, toast } from "sonner";
import { useTranslations } from "next-intl";

/** Mount once per shell. Show messages with `toast.success(t("..."))` etc. */
function Toaster() {
  const t = useTranslations("ui");
  return (
    <Sonner
      position="top-center"
      closeButton
      richColors
      containerAriaLabel={t("notifications")}
      toastOptions={{ closeButtonAriaLabel: t("close") }}
    />
  );
}

export { toast, Toaster };
