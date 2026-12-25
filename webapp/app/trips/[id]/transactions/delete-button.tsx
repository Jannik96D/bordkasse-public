"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { deleteTransaction, restoreTransaction } from "@/lib/actions/transactions";
import { useConfirm } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast-provider";
import { useTripVocab } from "@/components/trip-vocab-provider";

export function DeleteButton({ transactionId, tripId }: { transactionId: string; tripId: string }) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const vocab = useTripVocab();
  const { show } = useToast();

  const undo = async () => {
    const res = await restoreTransaction(transactionId, tripId).catch(() => null);
    if (res?.ok) show("Buchung wiederhergestellt.", { variant: "success" });
    else show(res?.message ?? "Keine Verbindung. Bitte erneut versuchen.", { variant: "error" });
    router.refresh();
  };

  const handleClick = async () => {
    const ok = await confirm({
      title: "Buchung löschen?",
      body: `Die Buchung verschwindet aus der Bilanz aller ${vocab.member === "Crewmitglied" ? "Crewmitglieder" : "Mitreisenden"}.`,
      confirmLabel: "Löschen",
      danger: true,
    });
    if (!ok) return;
    startTransition(async () => {
      const res = await deleteTransaction(transactionId, tripId).catch(() => null);
      if (!res?.ok) {
        show(res?.message ?? "Keine Verbindung. Bitte erneut versuchen.", { variant: "error" });
        return;
      }
      show("Buchung gelöscht.", {
        variant: "success",
        action: res.restorable ? { label: "Rückgängig", onClick: undo } : undefined,
      });
      if (res.wasKaution) {
        // Kaution-Buchung gelöscht → Skipper zur Trip-Übersicht schicken,
        // wo der Settlement-Banner ihn an die Abrechnung erinnert.
        router.push(`/trips/${tripId}?check_settlement=1`);
      }
    });
  };

  return (
    <>
      <button
        onClick={handleClick}
        disabled={pending}
        className="inline-flex min-h-touch min-w-touch items-center justify-center rounded-md text-ink-soft hover:bg-paper-soft hover:text-danger disabled:opacity-50"
        aria-label="Buchung löschen"
      >
        <Trash2 className="h-4 w-4" />
      </button>
      {confirmDialog}
    </>
  );
}
