"use client";

import { useTranslations } from "next-intl";
import { startTransition, useActionState, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { nativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { changeSimulatorLinkAction, sendSimulatedMessageAction, type LinkState, type SendState } from "./actions";

/** Submits without the form being reset afterwards, so the same choices can be sent again. */
const submitKeeping = (dispatch: (form: FormData) => void) => (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  const form = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
  startTransition(() => dispatch(form));
};

export function LinkForm({ guardianId, linked, unfollowed }: { guardianId: string; linked: boolean; unfollowed: boolean }) {
  const t = useTranslations("devZaloInbound");
  const [state, dispatch, pending] = useActionState<LinkState, FormData>(changeSimulatorLinkAction, null);
  return (
    <form action={dispatch} onSubmit={submitKeeping(dispatch)} className="flex flex-col gap-2">
      <input type="hidden" name="guardianId" value={guardianId} />
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm" data-testid="sim-link-state" data-linked={linked} data-unfollowed={unfollowed}>
          {linked ? (unfollowed ? t("linkedUnfollowed") : t("linked")) : t("notLinked")}
        </p>
        <Button type="submit" name="intent" value={linked ? "unlink" : "link"} variant="outline" disabled={pending}>
          {linked ? t("unlink") : t("link")}
        </Button>
      </div>
      {state && !state.ok && (
        <p role="alert" className="text-destructive text-sm">
          {t("failed")}
        </p>
      )}
    </form>
  );
}

export function SendForm({
  guardianId,
  students,
  reasons,
  linking,
}: {
  linking: boolean;
  guardianId: string;
  students: { id: string; name: string }[];
  reasons: { value: string; label: string }[];
}) {
  const t = useTranslations("devZaloInbound");
  const [state, dispatch, pending] = useActionState<SendState, FormData>(sendSimulatedMessageAction, null);
  // The event of the last successful send, for "send the same one again".
  const [last, setLast] = useState("");
  const [seen, setSeen] = useState<SendState>(null);
  if (state !== seen) {
    setSeen(state);
    if (state?.ok) setLast(state.data.event);
  }
  const button = (kind: string, label: string, extra?: { disabled?: boolean }) => (
    <Button type="submit" name="kind" value={kind} variant={kind === "text" || kind === "absence" ? "default" : "outline"} disabled={pending || extra?.disabled}>
      {label}
    </Button>
  );
  return (
    <form action={dispatch} onSubmit={submitKeeping(dispatch)} className="flex flex-col gap-5">
      <input type="hidden" name="guardianId" value={guardianId} />
      <input type="hidden" name="event" value={last} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="sim-sender">{t("sender")}</Label>
        <select id="sim-sender" name="sender" defaultValue="linked" className={nativeSelect}>
          <option value="linked">{t("senderParent")}</option>
          <option value="unknown">{t("senderUnknown")}</option>
        </select>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-medium">{t("textTitle")}</legend>
        <Label htmlFor="sim-text">{t("text")}</Label>
        <Textarea id="sim-text" name="text" maxLength={5000} defaultValue={t("sampleText")} />
        {button("text", t("sendText"))}
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-medium">{t("absenceTitle")}</legend>
        <Label htmlFor="sim-student">{t("child")}</Label>
        <select id="sim-student" name="studentId" defaultValue={students[0]?.id ?? ""} className={nativeSelect}>
          <option value="">{t("none")}</option>
          {students.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="sim-from">{t("fromDate")}</Label>
            <DateInput id="sim-from" name="fromDate" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="sim-to">{t("toDate")}</Label>
            <DateInput id="sim-to" name="toDate" />
          </div>
        </div>
        <Label htmlFor="sim-reason">{t("reason")}</Label>
        <select id="sim-reason" name="reason" defaultValue={reasons[0]?.value ?? ""} className={nativeSelect}>
          <option value="">{t("none")}</option>
          {reasons.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
        {button("absence", t("sendAbsence"))}
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-medium">{t("otherTitle")}</legend>
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {button("broken", t("sendBroken"))}
          {button("picture", t("sendPicture"))}
          {button("repeat", t("sendAgain"), { disabled: last === "" })}
        </div>
      </fieldset>

      {linking && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 font-medium">{t("linkingTitle")}</legend>
          <Label htmlFor="sim-code">{t("code")}</Label>
          <Input id="sim-code" name="code" maxLength={100} autoComplete="off" />
          {button("code", t("sendCode"))}
          <Label htmlFor="sim-phone">{t("phone")}</Label>
          <Input id="sim-phone" name="phone" type="tel" maxLength={32} autoComplete="off" />
          {button("phone", t("sharePhone"))}
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            {button("follow", t("follow"))}
            {button("unfollow", t("unfollow"))}
          </div>
        </fieldset>
      )}

      {state && (
        <p
          role="status"
          className="text-sm font-medium"
          data-testid="sim-result"
          data-outcome={state.ok ? state.data.outcome : "failed"}
          data-matched={state.ok ? state.data.matched : undefined}
        >
          {state.ok
            ? [
                t(`outcome.${state.data.outcome}`),
                (state.data.outcome === "stored" || state.data.outcome === "duplicate") && t(state.data.matched ? "outcome.matched" : "outcome.unmatched"),
              ]
                .filter(Boolean)
                .join(" ")
            : t("failed")}
        </p>
      )}
    </form>
  );
}
