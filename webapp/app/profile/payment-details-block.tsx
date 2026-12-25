"use client";

import { useActionState, useState } from "react";
import { savePaymentDetails, type PaymentDetailsState } from "./payment-actions";
import { cn } from "@/lib/utils";

const initial: PaymentDetailsState = { status: "idle" };

const inputCls =
  "mt-1 min-h-touch w-full rounded-md border border-rule bg-paper px-4 text-base outline-none focus:border-primary focus:ring-2 focus:ring-primary/20";

export function PaymentDetailsBlock({
  accountHolder,
  iban,
  paypal,
  wero,
}: {
  accountHolder: string;
  iban: string;
  paypal: string;
  wero: string;
}) {
  const [state, formAction, pending] = useActionState(savePaymentDetails, initial);
  // Kontrolliert: React leert unkontrollierte Felder nach jeder Form-Action,
  // auch nach einem Fehler — die getippte IBAN wäre weg.
  const [values, setValues] = useState({ wero, iban, account_holder: accountHolder, paypal });
  const errorField = state.status === "error" ? state.field : undefined;

  const field = (name: keyof typeof values, label: string, hint: string | null, extra: React.ComponentProps<"input">) => (
    <div>
      <label htmlFor={`pay-${name}`} className="block text-sm font-medium">
        {label}
      </label>
      <input
        id={`pay-${name}`}
        name={name}
        type="text"
        value={values[name]}
        onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
        aria-invalid={errorField === name || undefined}
        aria-describedby={[hint ? `pay-${name}-hint` : "", errorField === name ? "pay-error" : ""].join(" ").trim() || undefined}
        className={cn(inputCls, errorField === name && "border-danger ring-2 ring-danger/20")}
        {...extra}
      />
      {hint && (
        <p id={`pay-${name}-hint`} className="mt-1 text-xs text-ink-soft">
          {hint}
        </p>
      )}
    </div>
  );

  return (
    <section id="zahlungsdaten" className="mt-8 border-t border-rule pt-6">
      <h2 className="text-sm font-semibold text-primary">Zahlungsdaten</h2>
      <p className="mt-1 text-xs text-ink-soft">
        Alles freiwillig, ein Weg genügt. Wer dir laut einer verschickten Abrechnung Geld schuldet, sieht diese Angaben in der App
        und in der Abrechnungsmail. Sobald alle an dich gezahlt haben, löscht die App sie von selbst.
      </p>
      <form action={formAction} className="mt-4 space-y-4">
        {field("wero", "Wero", "Handynummer oder E-Mail-Adresse, mit der du bei Wero angemeldet bist", {
          autoComplete: "off", spellCheck: false, autoCapitalize: "none", maxLength: 254,
        })}
        {field("iban", "IBAN", null, { autoComplete: "off", spellCheck: false, maxLength: 60, autoCapitalize: "characters" })}
        {field("account_holder", "Konto läuft auf", null, { autoComplete: "name", maxLength: 70 })}
        {field("paypal", "PayPal.Me-Name", "Steht in deinem PayPal.Me-Link hinter paypal.me/", {
          autoComplete: "off", spellCheck: false, autoCapitalize: "none", maxLength: 200,
        })}
        {state.status === "error" && (
          <p id="pay-error" className="text-sm text-danger" role="alert">
            {state.message}
          </p>
        )}
        {state.status === "ok" && (
          <p className="text-sm text-success" role="status">
            {state.cleared ? "Zahlungsdaten gelöscht."
              : `Zahlungsdaten gespeichert.${state.wero ? ` Wero: ${state.wero}` : ""}`}
          </p>
        )}
        <button
          type="submit"
          disabled={pending}
          className="min-h-touch w-full rounded-md border border-primary px-4 font-medium text-primary hover:bg-primary hover:text-paper disabled:opacity-60"
        >
          {pending ? "Speichere …" : "Zahlungsdaten speichern"}
        </button>
        <p className="text-xs text-ink-soft">Zum Löschen die Felder leeren und speichern.</p>
      </form>
    </section>
  );
}
