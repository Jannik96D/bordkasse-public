"use client";

import { useActionState, useState, useTransition } from "react";
import {
  deletePaymentDetails, extendPaymentRelease, releasePaymentDetails, type ReleaseState,
} from "@/lib/actions/payment-details";
import { useConfirm } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast-provider";
import { cn, formatEuro } from "@/lib/utils";

type Payer = { id: string; name: string; amount: number; hasLogin: boolean };

const DELETED_WHEN = "wenige Tage nachdem alle gezahlt haben, spätestens nach 90 Tagen";

const list = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} und ${names.at(-1)}`;

const box = "mb-4 rounded-md border border-rule bg-paper-soft p-3 text-sm";
const secondary =
  "min-h-touch rounded-md border border-primary px-4 font-medium text-primary hover:bg-primary hover:text-paper disabled:opacity-60";

/** Für Personen, die nach der Abrechnung Geld bekommen: eigene Zahlungsdaten freigeben. */
export function PaymentRelease({
  tripId,
  payers: all,
  releasedTo,
  knownWero = "",
  changed = false,
}: {
  tripId: string;
  /** Wer mir gerade Geld schuldet. */
  payers: Payer[];
  /** Für wen schon freigegeben ist; null = noch nichts eingetragen. */
  releasedTo: string[] | null;
  /** Eigener Wero-Kontakt aus dem Anzahlungsplan, zum Vorausfüllen. */
  knownWero?: string;
  /** Seit der letzten Abrechnungsmail wurde etwas geändert. */
  changed?: boolean;
}) {
  const [open, setOpen] = useState(false);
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
          <ReleaseForm tripId={tripId} payers={payers} knownWero={knownWero} onClose={() => setOpen(false)} />
        ) : (
          <button type="button" onClick={() => setOpen(true)} className={cn(secondary, "mt-2")}>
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
            gelöscht, {DELETED_WHEN}.
          </>
        ) : (
          `Von denen, für die du deine Zahlungsdaten freigegeben hast, schuldet dir niemand mehr etwas. Sie werden gelöscht, ${DELETED_WHEN}.`
        )}
      </p>
      {noLoginHint}
      {added.length > 0 && (
        <>
          <p className="mt-2">Neu dazugekommen. Gib die Daten nur frei, wenn die Schuld stimmt:</p>
          {changedHint}
        </>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {added.map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={pending}
            onClick={() => run(() => extendPaymentRelease(tripId, [p.id]), "Freigegeben.")}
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
            if (ok) run(() => deletePaymentDetails(tripId), "Zahlungsdaten gelöscht.");
          }}
          className="min-h-touch rounded-md px-3 font-medium text-ink-soft underline underline-offset-2 hover:text-danger disabled:opacity-60"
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
  tripId, payers, knownWero, onClose,
}: { tripId: string; payers: Payer[]; knownWero: string; onClose: () => void }) {
  const [state, formAction, pending] = useActionState(releasePaymentDetails, initial);
  // Kontrolliert: React leert unkontrollierte Felder nach jeder Form-Action,
  // auch nach einem Fehler.
  const [values, setValues] = useState({ wero: knownWero, iban: "", account_holder: "", paypal: "" });
  const [chosen, setChosen] = useState(() => payers.map((p) => p.id));
  const names = payers.filter((p) => chosen.includes(p.id)).map((p) => p.name);
  const errorField = state.status === "error" ? state.field : undefined;

  const field = (name: keyof typeof values, label: string, hint: string | null, extra: React.ComponentProps<"input">) => (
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
    <form action={formAction} className="mt-3 space-y-3 border-t border-rule pt-3">
      <input type="hidden" name="trip_id" value={tripId} />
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
        Ein Weg genügt. Die Daten werden verschlüsselt gespeichert und gelöscht, {DELETED_WHEN}.
      </p>
      {field("wero", "Wero", knownWero
        ? "Aus deinem Anzahlungsplan übernommen. Stimmt das noch?"
        : "Handynummer oder E-Mail-Adresse, mit der du bei Wero angemeldet bist", {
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
