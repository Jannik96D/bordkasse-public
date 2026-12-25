"use client";

import { useOptimistic, useTransition } from "react";
import { toggleDebtSettled } from "@/lib/actions/settled-debts";
import { useConfirm } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast-provider";
import { useTripVocab } from "@/components/trip-vocab-provider";
import { formatEuro } from "@/lib/utils";

/**
 * "Erledigt"-Häkchen pro Schuldenzeile. Persistiert trip-übergreifend in
 * der DB (Tabelle settled_debts) — andere Crewmitglieder sehen den Status
 * live via Realtime-Sync (RealtimeTrip).
 *
 * useOptimistic gibt sofort UI-Feedback und resettet sich beim nächsten
 * Server-Render auf den neuen `initialSettled`-Prop, falls der Server-
 * Stand abweicht (z. B. wenn jemand parallel toggelt oder der Toggle
 * fehlschlägt).
 */
export function DebtCheckbox({
  tripId,
  fromPersonId,
  toPersonId,
  amount,
  initialSettled,
  canToggle,
  settlementId,
  onBehalf = false,
  fromName,
  toName,
  lockedReason,
}: {
  tripId: string;
  fromPersonId: string;
  toPersonId: string;
  amount: number;
  initialSettled: boolean;
  canToggle: boolean;
  /** Nur bei bereits abgehakten Zahlungen. */
  settlementId?: string;
  /** Leitung hakt für zwei andere ab → vorher nachfragen. */
  onBehalf?: boolean;
  fromName: string;
  toName: string;
  /** Warum gerade niemand abhaken kann. */
  lockedReason?: string;
}) {
  const [optimisticSettled, setOptimisticSettled] = useOptimistic(initialSettled);
  const [pending, startTransition] = useTransition();
  const { show } = useToast();
  const vocab = useTripVocab();
  const { confirm, confirmDialog } = useConfirm();
  const debt = `${fromName} an ${toName}, ${formatEuro(amount)}`;

  return (
    <>
    <input
      type="checkbox"
      checked={optimisticSettled}
      disabled={pending || !canToggle}
      onChange={async (e) => {
        if (!canToggle) return;
        const next = e.target.checked;
        if (
          onBehalf &&
          !(await confirm({
            title: next ? "Stellvertretend abhaken?" : "Häkchen entfernen?",
            body: next
              ? `Hat ${fromName} die ${formatEuro(amount)} an ${toName} bezahlt? Wer eine E-Mail-Adresse hinterlegt hat, bekommt eine Mail, dass du das abgehakt hast.`
              : `Die Zahlung von ${fromName} an ${toName} über ${formatEuro(amount)} gilt danach wieder als offen.`,
            confirmLabel: next ? "Abhaken" : "Entfernen",
          }))
        ) {
          return;
        }
        startTransition(async () => {
          setOptimisticSettled(next);
          const res = await toggleDebtSettled({
            tripId,
            fromPersonId,
            toPersonId,
            amount,
            settled: next,
            settlementId,
          });
          if (!res.ok) {
            // useOptimistic fällt nach dem Transition-Ende automatisch auf
            // initialSettled zurück (kein revalidate bei Fehler) — wir müssen
            // den Haken also nicht manuell zurücksetzen, nur melden.
            show(res.message ?? "Speichern fehlgeschlagen.", { variant: "error" });
            return;
          }
          if (next) {
            const failed = res.mailsFailed ?? 0;
            // notified=false: keine Benachrichtigung verschickt (schon bezahlt,
            // Limit erreicht) → neutral, nicht „… benachrichtigt" behaupten.
            if (res.notified === false || (res.mailsSent === 0 && failed === 0)) {
              show("Als bezahlt markiert.", { variant: "success" });
              return;
            }
            show(
              failed > 0
                ? `Als bezahlt markiert. ${failed} Benachrichtigung${failed === 1 ? "" : "en"} konnte${failed === 1 ? "" : "n"} nicht zugestellt werden.`
                : `Als bezahlt markiert. ${vocab.crew} wurde benachrichtigt.`,
              { variant: failed > 0 ? "error" : "success" },
            );
          }
        });
      }}
      className="h-5 w-5 cursor-pointer rounded border-rule disabled:cursor-not-allowed disabled:opacity-50"
      aria-label={`${debt}: bezahlt`}
      title={canToggle ? undefined : (lockedReason ?? "Das Häkchen setzen nur die beiden Beteiligten oder die Leitung.")}
    />
    {confirmDialog}
    </>
  );
}
