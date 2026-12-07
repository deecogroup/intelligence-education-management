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
      containerAriaLabel={t("notifications")}
      toastOptions={{
        closeButtonAriaLabel: t("close"),
        // Theme tokens, so toasts follow tenant colors and the AA contrast checks.
        classNames: {
          toast: "!bg-popover !text-popover-foreground !border-border",
          success: "[&_[data-icon]]:!text-success",
          error: "[&_[data-icon]]:!text-destructive",
          warning: "[&_[data-icon]]:!text-warning",
          info: "[&_[data-icon]]:!text-primary-text",
        },
      }}
    />
  );
}

export { toast, Toaster };
