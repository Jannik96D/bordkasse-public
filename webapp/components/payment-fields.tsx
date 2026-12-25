"use client";

import { useState } from "react";
import type { OwnDetails, ReleaseState } from "@/lib/actions/payment-details";
import { cn } from "@/lib/utils";

const EMPTY: OwnDetails = { wero: "", iban: "", account_holder: "", paypal: "" };

/** Kontrolliert: React leert unkontrollierte Felder nach jeder Form-Action, auch nach einem Fehler. */
export function usePaymentFields(defaults: OwnDetails | null) {
  const [values, setValues] = useState<OwnDetails>(defaults ?? EMPTY);
  return { values, setValues };
}

/** Wero, IBAN, PayPal in fester Reihenfolge, samt Fehlermeldung. */
export function PaymentFields({
  values, setValues, state,
}: ReturnType<typeof usePaymentFields> & { state: ReleaseState }) {
  const errorField = state.status === "error" ? state.field : undefined;
  const field = (name: keyof OwnDetails, label: string, hint: string | null, extra: React.ComponentProps<"input">) => (
    <div>
      <label htmlFor={`pay-${name}`} className="block font-medium">
        {label}
      </label>
      <input
        id={`pay-${name}`}
        name={name}
        type="text"
        value={values[name]}
        onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
        spellCheck={false}
        aria-invalid={errorField === name || undefined}
        aria-describedby={[hint ? `pay-${name}-hint` : "", errorField === name ? "pay-error" : ""].join(" ").trim() || undefined}
        className={cn(
          "mt-1 min-h-touch w-full rounded-md border border-rule bg-paper px-3 text-base outline-none focus:border-primary focus:ring-2 focus:ring-primary/20",
          errorField === name && "border-danger ring-2 ring-danger/20",
        )}
        {...extra}
      />
      {hint && <p id={`pay-${name}-hint`} className="mt-1 text-xs text-ink-soft">{hint}</p>}
    </div>
  );
  return (
    <>
      {field("wero", "Wero", "Handynummer oder E-Mail-Adresse, mit der du bei Wero angemeldet bist", {
        autoComplete: "off", autoCapitalize: "none", maxLength: 254,
      })}
      {field("iban", "IBAN", null, { autoComplete: "off", autoCapitalize: "characters", maxLength: 60 })}
      {values.iban.trim() !== "" && field("account_holder", "Konto läuft auf", null, { autoComplete: "name", maxLength: 70 })}
      {field("paypal", "PayPal.Me-Name", "Steht in deinem PayPal.Me-Link hinter paypal.me/", {
        autoComplete: "off", autoCapitalize: "none", maxLength: 200,
      })}
      {state.status === "error" && (
        <p id="pay-error" className="text-danger" role="alert">{state.message}</p>
      )}
    </>
  );
}
