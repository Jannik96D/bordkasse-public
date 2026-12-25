"use client";

import { useActionState, useState, useTransition } from "react";
import {
  deletePrepaymentDetails, loadOwnPaymentDetails, savePrepaymentDetails, type OwnDetails, type ReleaseState,
} from "@/lib/actions/payment-details";
import { PaymentFields, usePaymentFields } from "@/components/payment-fields";
import { useConfirm } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast-provider";
import { cn } from "@/lib/utils";

const initial: ReleaseState = { status: "idle" };
const secondary =
  "min-h-touch rounded-md border border-primary px-4 font-medium text-primary hover:bg-primary hover:text-paper disabled:opacity-60";

/** Für Personen, die etwas vorstrecken: eigene Zahlungsdaten eintragen. */
export function PrepaymentDetails({
  tripId, stored, payerNames,
}: { tripId: string; stored: boolean; payerNames: string[] }) {
  const [form, setForm] = useState<OwnDetails | null>(null);
  const [pending, startTransition] = useTransition();
  const { confirm, confirmDialog } = useConfirm();
  const { show } = useToast();

  const openForm = () =>
    startTransition(async () => {
      const res = await loadOwnPaymentDetails(tripId).catch(() => null);
      setForm(res ?? { wero: "", iban: "", account_holder: "", paypal: "" });
    });
  const remove = async () => {
    const ok = await confirm({
      title: "Zahlungsdaten löschen?",
      body: "Danach sieht sie niemand mehr. Du kannst sie jederzeit neu eingeben.",
      confirmLabel: "Löschen",
      danger: true,
    });
    if (!ok) return;
    startTransition(async () => {
      const res = await deletePrepaymentDetails(tripId).catch(() => null);
      show(res?.ok ? "Zahlungsdaten gelöscht." : (res?.message ?? "Keine Verbindung. Bitte erneut versuchen."), {
        variant: res?.ok ? "success" : "error",
      });
    });
  };

  return (
    <section aria-label="Deine Zahlungsdaten" className="mb-4 rounded-md border border-rule bg-paper-soft p-3 text-sm">
      <p>
        {stored
          ? "Du streckst vor. Deine Zahlungsdaten sind eingetragen."
          : "Du streckst vor. Trag ein, wohin die anderen ihren Anteil schicken sollen."}
      </p>
      <p className="mt-1 text-ink-soft">
        {payerNames.length > 0
          ? `Sehen kann sie nur, wer dir noch einen Anteil schuldet. Gerade: ${payerNames.join(", ")}.`
          : "Sehen kann sie nur, wer dir einen Anteil schuldet. Gerade ist nichts offen."}
      </p>
      {form ? (
        <DetailsForm tripId={tripId} defaults={form} onClose={() => setForm(null)} />
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" onClick={openForm} disabled={pending} className={secondary}>
            {stored ? "Ändern" : "Zahlungsdaten eintragen"}
          </button>
          {stored && (
            <button
              type="button"
              onClick={remove}
              disabled={pending}
              className="min-h-touch rounded-md px-3 font-medium text-ink-soft underline underline-offset-2 hover:text-danger disabled:opacity-60"
            >
              Löschen
            </button>
          )}
        </div>
      )}
      {confirmDialog}
    </section>
  );
}

function DetailsForm({ tripId, defaults, onClose }: { tripId: string; defaults: OwnDetails; onClose: () => void }) {
  const { show } = useToast();
  const [state, formAction, pending] = useActionState(async (prev: ReleaseState, fd: FormData) => {
    const res = await savePrepaymentDetails(prev, fd);
    if (res.status === "ok") {
      show("Zahlungsdaten gespeichert.", { variant: "success" });
      onClose();
    }
    return res;
  }, initial);
  const fields = usePaymentFields(defaults);
  return (
    <form action={formAction} className="mt-3 space-y-3 border-t border-rule pt-3">
      <input type="hidden" name="trip_id" value={tripId} />
      <p className="text-ink-soft">
        Ein Weg genügt. Die Daten werden verschlüsselt gespeichert, stehen in keiner Mail und werden gelöscht, wenige
        Tage nachdem alle Anteile da sind, spätestens 30 Tage nach dem Ende.
      </p>
      <PaymentFields {...fields} state={state} />
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={pending}
          className={cn("min-h-touch rounded-md bg-primary px-4 font-medium text-paper hover:bg-navy-dark disabled:opacity-60")}
        >
          {pending ? "Speichere …" : "Speichern"}
        </button>
        <button type="button" onClick={onClose} className="min-h-touch rounded-md px-3 font-medium text-ink-soft hover:text-ink">
          Abbrechen
        </button>
      </div>
    </form>
  );
}
