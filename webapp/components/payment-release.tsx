"use client";

import { useActionState, useState, useTransition } from "react";
import {
  deletePaymentDetails, extendPaymentRelease, loadOwnPaymentDetails, releasePaymentDetails, type OwnDetails, type PaymentPurpose, type ReleaseState,
} from "@/lib/actions/payment-details";
import { PaymentFields, usePaymentFields } from "@/components/payment-fields";
import { useConfirm } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast-provider";
import { cn, formatEuro } from "@/lib/utils";

type Payer = { id: string; name: string; amount: number; hasLogin: boolean };

const DELETED_WHEN: Record<PaymentPurpose, string> = {
  prepayment: "wenige Tage nachdem abgerechnet ist und alle gezahlt haben, spätestens 30 Tage nach dem Ende",
  settlement: "wenige Tage nachdem alle gezahlt haben, spätestens nach 90 Tagen",
};

const list = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} und ${names.at(-1)}`;

const box = "mb-4 rounded-md border border-rule bg-paper-soft p-3 text-sm";
const secondary =
  "min-h-touch rounded-md border border-primary px-4 font-medium text-primary hover:bg-primary hover:text-paper disabled:opacity-60";

/** Für Personen, die Geld bekommen (vorgestreckt oder nach der Abrechnung): eigene Zahlungsdaten freigeben. */
export function PaymentRelease({
  tripId,
  purpose = "settlement",
  payers: all,
  releasedTo,
  changed = false,
}: {
  tripId: string;
  purpose?: PaymentPurpose;
  /** Wer mir gerade Geld schuldet. */
  payers: Payer[];
  /** Für wen schon freigegeben ist; null = noch nichts eingetragen. */
  releasedTo: string[] | null;
  /** Seit der letzten Abrechnungsmail wurde etwas geändert. */
  changed?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [defaults, setDefaults] = useState<OwnDetails | null>(null);
  const [pending, startTransition] = useTransition();
  const { confirm, confirmDialog } = useConfirm();
  const { show } = useToast();

  const payers = all.filter((p) => p.hasLogin);
  const noLogin = all.filter((p) => !p.hasLogin);
  // Ohne Login kann niemand die Daten abrufen (und der Skipper könnte sich als
  // diese Person anmelden): siehe confirmedPayers.
  const noLoginHint = noLogin.length > 0 && (
    <p className="mt-2 text-ink-soft">
      {list(noLogin.map((p) => p.name))} {noLogin.length === 1 ? "hat" : "haben"} sich noch nicht angemeldet. Sag dort
      selbst Bescheid, wohin das Geld gehen soll.
    </p>
  );
  const changedHint = changed && (
    <p className="mt-2">Seit der letzten Abrechnungsmail wurde etwas geändert. Prüfe, ob Namen und Beträge stimmen.</p>
  );

  if (releasedTo === null) {
    if (all.length === 0) return null;
    return (
      <div className={box}>
        <p>
          Du bekommst Geld von <strong>{list(all.map((p) => p.name))}</strong>.
        </p>
        {noLoginHint}
        {payers.length > 0 && changedHint}
        {payers.length === 0 ? null : open ? (
          <ReleaseForm tripId={tripId} purpose={purpose} payers={payers} defaults={defaults} onClose={() => setOpen(false)} />
        ) : (
          <button type="button" disabled={pending}
            // Vor dem Törn schon eingetragen? Dann nicht noch einmal tippen lassen.
            onClick={() =>
              startTransition(async () => {
                setDefaults(await loadOwnPaymentDetails(tripId).catch(() => null));
                setOpen(true);
              })
            }
            className={cn(secondary, "mt-2")}
          >
            Zahlungsdaten freigeben
          </button>
        )}
      </div>
    );
  }

  const added = payers.filter((p) => !releasedTo.includes(p.id));
  const seeing = payers.filter((p) => releasedTo.includes(p.id));
  const run = (action: () => Promise<{ ok: boolean; message?: string }>, done: string) =>
    startTransition(async () => {
      const res = await action().catch(() => ({ ok: false, message: "Keine Verbindung. Bitte erneut versuchen." }));
      show(res.ok ? done : (res.message ?? "Das hat nicht geklappt."), { variant: res.ok ? "success" : "error" });
    });

  return (
    <div className={box}>
      <p>
        {seeing.length > 0 ? (
          <>
            Deine Zahlungsdaten sind für <strong>{list(seeing.map((p) => p.name))}</strong> freigegeben. Sie werden
            gelöscht, {DELETED_WHEN[purpose]}.
          </>
        ) : (
          `Von denen, für die du deine Zahlungsdaten freigegeben hast, schuldet dir niemand mehr etwas. Sie werden gelöscht, ${DELETED_WHEN[purpose]}.`
        )}
      </p>
      {noLoginHint}
      {added.length > 0 && (
        <>
          <p className="mt-2">Neu dazugekommen. Gib die Daten nur frei, wenn {purpose === "prepayment" ? "der Anteil" : "die Schuld"} stimmt:</p>
          {changedHint}
        </>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {added.map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={pending}
            onClick={() => run(() => extendPaymentRelease(tripId, [p.id], purpose), "Freigegeben.")}
            className={secondary}
          >
            Für {p.name} freigeben ({formatEuro(p.amount)})
          </button>
        ))}
        <button
          type="button"
          disabled={pending}
          onClick={async () => {
            const ok = await confirm({
              title: "Zahlungsdaten löschen?",
              body: "Danach sieht sie niemand mehr. Du kannst sie jederzeit neu eingeben.",
              confirmLabel: "Löschen",
              danger: true,
            });
            if (ok) run(() => deletePaymentDetails(tripId, purpose), "Zahlungsdaten gelöscht.");
          }}
          className="-ml-1 min-h-touch rounded-md px-1 font-medium text-ink-soft underline underline-offset-2 hover:text-danger disabled:opacity-60"
        >
          Zahlungsdaten löschen
        </button>
      </div>
      {confirmDialog}
    </div>
  );
}

const initial: ReleaseState = { status: "idle" };

function ReleaseForm({
  tripId, purpose, payers, defaults, onClose,
}: { tripId: string; purpose: PaymentPurpose; payers: Payer[]; defaults: OwnDetails | null; onClose: () => void }) {
  const [state, formAction, pending] = useActionState(releasePaymentDetails, initial);
  const fields = usePaymentFields(defaults);
  const [chosen, setChosen] = useState(() => payers.map((p) => p.id));
  const names = payers.filter((p) => chosen.includes(p.id)).map((p) => p.name);

  return (
    <form action={formAction} className="mt-3 space-y-3 border-t border-rule pt-3">
      <input type="hidden" name="trip_id" value={tripId} />
      <input type="hidden" name="purpose" value={purpose} />
      <fieldset>
        <legend className="font-medium">Wer soll sie sehen?</legend>
        {payers.map((p) => (
          <label key={p.id} className="flex min-h-touch cursor-pointer items-center gap-3">
            <input
              type="checkbox"
              name="payer_ids"
              value={p.id}
              checked={chosen.includes(p.id)}
              onChange={(e) => setChosen((c) => (e.target.checked ? [...c, p.id] : c.filter((x) => x !== p.id)))}
              className="h-5 w-5 accent-primary"
            />
            <span className="flex-1">{p.name}</span>
            <span className="tabular-nums">{formatEuro(p.amount)}</span>
          </label>
        ))}
      </fieldset>
      <p className="text-ink-soft">
        Ein Weg genügt. Die Daten werden verschlüsselt gespeichert und gelöscht, {DELETED_WHEN[purpose]}.
      </p>
      {defaults && purpose === "settlement" && <p className="text-ink-soft">Übernommen aus deinen Angaben vor dem Törn. Stimmt das noch?</p>}
      <PaymentFields {...fields} state={state} />
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={pending || names.length === 0}
          className="min-h-touch rounded-md bg-primary px-4 font-medium text-paper hover:bg-navy-dark disabled:opacity-60"
        >
          {pending ? "Gebe frei …" : names.length > 0 ? `Für ${list(names)} freigeben` : "Bitte jemanden auswählen"}
        </button>
        <button type="button" onClick={onClose} className="min-h-touch rounded-md px-3 font-medium text-ink-soft hover:text-ink">
          Abbrechen
        </button>
      </div>
    </form>
  );
}
