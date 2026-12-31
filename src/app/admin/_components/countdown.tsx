"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

/**
 * Time left of a visit. At zero the screen is left for the "time is up" page, which opens no screen of the center,
 * so running out of time still writes nothing in its log. The database ends the access by itself.
 */
export function Countdown({ seconds, endedHref }: { seconds: number; endedHref: string }) {
  const t = useTranslations("supportAdmin.visit");
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    const end = Date.now() + seconds * 1000;
    const timer = setInterval(() => {
      const now = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setLeft(now);
      if (now === 0) {
        clearInterval(timer);
        window.location.replace(endedHref);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [seconds, endedHref]);
  const time = `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;
  return (
    <span className="font-bold tabular-nums" data-testid="time-left">
      {t("left", { time })}
    </span>
  );
}
