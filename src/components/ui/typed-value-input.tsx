"use client";

import { type ComponentProps, useEffect, useId, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { interpretTyping } from "@/lib/format/date-time-input";

export type TypedValueInputProps = Omit<
  ComponentProps<"input">,
  "type" | "value" | "defaultValue" | "onChange" | "min" | "max" | "step" | "ref"
> & {
  /** Controlled value in the contract format (ISO date or `HH:mm`). Invalid typed text is passed through as typed. */
  value?: string;
  defaultValue?: string;
  /** Called with the contract-format value, "" when empty, or the raw typed text while it is invalid. */
  onValueChange?: (value: string) => void;
  /** Same format as the value; compared as text, so both ends are inclusive. */
  min?: string;
  max?: string;
};

type Config = {
  parse: (text: string) => string | null;
  format: (value: string) => string;
  normalize: (value: string) => string;
  mask: (raw: string, deleting: boolean) => string;
  maxLength: number;
  placeholder: string;
  messages: { invalid: string; before: (min: string) => string; after: (max: string) => string };
};

/**
 * Shared engine of DateInput and TimeInput: a text field with a fixed display format, a hidden field
 * carrying the contract value when `name` is set (plain HTML form posts and GET filter forms keep
 * working), and validation that never lets garbage pass as a value (issue #206).
 */
export function TypedValueInput({
  value,
  defaultValue,
  onValueChange,
  min: minProp,
  max: maxProp,
  name,
  id,
  required,
  disabled,
  form,
  onBlur,
  onInvalid,
  config,
  ...props
}: TypedValueInputProps & { config: Config }) {
  const autoId = useId();
  const errorId = `${id ?? autoId}-typed-error`;
  const ref = useRef<HTMLInputElement>(null);
  const controlled = value !== undefined;
  const initial = config.normalize(value ?? defaultValue ?? "");
  const [text, setText] = useState(() => config.format(initial));
  const [emitted, setEmitted] = useState(initial);
  const [touched, setTouched] = useState(false);

  if (controlled) {
    const next = config.normalize(value);
    if (next !== emitted) {
      setEmitted(next);
      setText(config.format(next));
    }
  }

  // A bound that is not a complete contract value (a parent passing along partial typed text) is ignored.
  const bound = (b?: string) => (b && config.parse(config.format(b)) === b ? b : undefined);
  const min = bound(minProp);
  const max = bound(maxProp);

  const trimmed = text.trim();
  const parsed = trimmed === "" ? "" : config.parse(trimmed);
  const current = parsed ?? trimmed;
  let message = "";
  if (parsed === null) message = config.messages.invalid;
  else if (parsed && min && parsed < min) message = config.messages.before(config.format(min));
  else if (parsed && max && parsed > max) message = config.messages.after(config.format(max));

  // Stops a native form submit (forms without noValidate) as well; forms with noValidate read the value.
  useEffect(() => {
    ref.current?.setCustomValidity(message);
  }, [message]);

  // A complete entry is judged at once; a partial one when the user leaves the field or tries to submit.
  useEffect(() => {
    const el = ref.current?.form;
    if (!el) return;
    const onSubmit = () => setTouched(true);
    el.addEventListener("submit", onSubmit, true);
    return () => el.removeEventListener("submit", onSubmit, true);
  }, []);

  // When the caller already marks the field invalid and shows its own error line, only that one shows,
  // but only for min/max errors: text that cannot be read as a value is always reported by the field itself.
  const callerError = !!props["aria-invalid"] && props["aria-invalid"] !== "false";
  const showError = (touched || text.trim().length >= config.maxLength) && message !== "" && !(callerError && parsed !== null);

  return (
    <>
      <Input
        {...props}
        ref={ref}
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        maxLength={config.maxLength}
        placeholder={props.placeholder ?? config.placeholder}
        required={required}
        disabled={disabled}
        form={form}
        value={text}
        aria-invalid={callerError || showError ? true : undefined}
        aria-describedby={[props["aria-describedby"], showError ? errorId : undefined].filter(Boolean).join(" ") || undefined}
        onChange={(e) => {
          const raw = e.target.value;
          const { text: masked, value: next } = interpretTyping(raw, text, config);
          setText(masked);
          setEmitted(next);
          onValueChange?.(next);
        }}
        onBlur={(e) => {
          // Going straight to a button (Save) must not insert a message line under the pointer
          // between mouse down and mouse up, or the click lands on the wrong spot. The submit
          // listener above shows the message right after instead.
          if (!(e.relatedTarget instanceof HTMLButtonElement)) setTouched(true);
          if (parsed) setText(config.format(parsed));
          onBlur?.(e);
        }}
        onInvalid={(e) => {
          setTouched(true);
          onInvalid?.(e);
        }}
      />
      {name ? <input type="hidden" name={name} value={current} form={form} disabled={disabled} /> : null}
      {showError ? (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {message}
        </p>
      ) : null}
    </>
  );
}
