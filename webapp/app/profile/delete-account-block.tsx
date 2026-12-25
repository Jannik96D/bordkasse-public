"use client";

import { useActionState, useState } from "react";
import { Trash2, AlertTriangle } from "lucide-react";
import { deleteMyAccount, type DeleteAccountState } from "./actions";
import { cleanupOnLogout } from "@/lib/offline/logout-cleanup";
import { deleteThenCleanup } from "@/lib/offline/person-switch";
import { DisclosureSummary } from "@/components/disclosure-summary";

const initial: DeleteAccountState = { status: "idle" };

/**
 * Self-Service-Kontolöschung im Profil. Ausgeklappter `<details>`-Block
 * mit Warntext + Bestätigungs-Checkbox + Lösch-Button. Die Bestätigung
 * verhindert versehentliche Klicks; die Server-Action prüft zusätzlich
 * serverseitig, ob die Person noch Mitglied eines laufenden oder künftigen
 * Trips ist (Rückgabecode `is_active_member`, Migration 0063).
 *
 * Nach erfolgreicher Löschung redirected die Action auf
 * `/?account_deleted=1` — der User landet auf der Startseite, ist
 * abgemeldet und kann sich mit derselben Mail nicht mehr einloggen
 * (Whitelist greift nicht mehr, persons_private ist leer).
 */
export function DeleteAccountBlock() {
  // Slice 12: aufräumen NUR bei Erfolg (bei Ablehnung bleibt der Nutzer
  // eingeloggt und behält Caches/Push-Abo). Bei Erfolg mit Redirect räumt der
  // PersonSwitchGuard auf; das Push-Abo braucht keine Session mehr, die
  // Server-Zeile löscht die Löschfunktion selbst.
  const [state, formAction, pending] = useActionState(
    (prev: DeleteAccountState, formData: FormData) =>
      deleteThenCleanup(() => deleteMyAccount(prev, formData), cleanupOnLogout),
    initial,
  );
  const [confirmed, setConfirmed] = useState(false);

  return (
    <details className="mt-12 group rounded-md border border-rule bg-paper-soft p-4">
      <DisclosureSummary className="text-sm font-medium text-ink-soft group-open:text-danger">
        <Trash2 className="inline h-4 w-4 mr-1" />
        Konto löschen
      </DisclosureSummary>
      <div className="mt-4 space-y-3 text-sm">
        <div className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger/5 p-3">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden />
          <div className="text-xs text-ink">
            <p className="font-medium text-danger">Endgültig — keine Wiederherstellung.</p>
            <p className="mt-1 text-ink-soft">
              Beim Löschen werden deine E-Mail-Adresse, dein Nachname und dein Login
              entfernt. In vergangenen Törns mit Buchungen bleibst du als
              „Ehemaliges Crewmitglied“ in der Crew, damit sich die Bilanz der
              anderen nicht verschiebt.
            </p>
            <p className="mt-2 text-ink-soft">
              <strong>Voraussetzung:</strong> Du bist in keinem laufenden oder
              geplanten Törn mehr Crewmitglied. Sonst zuerst das Törnende abwarten
              oder deinen Skipper bitten, dich auszutragen (geplanter Törn) bzw.
              per „Ersetzen“ (⇄) als abgereist einzutragen (laufender Törn).
            </p>
          </div>
        </div>

        <label className="flex items-start gap-2 text-xs text-ink-soft">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-rule text-danger focus:ring-danger"
          />
          <span>
            Ich bin sicher, dass ich mein Konto löschen will. Mir ist klar,
            dass das nicht rückgängig gemacht werden kann.
          </span>
        </label>

        <form action={formAction}>
          <button
            type="submit"
            disabled={!confirmed || pending}
            className="inline-flex items-center gap-1.5 rounded-md bg-danger px-3 py-1.5 text-xs font-medium text-paper disabled:cursor-not-allowed disabled:opacity-40 hover:bg-danger/90"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden />
            {pending ? "Lösche …" : "Konto endgültig löschen"}
          </button>
        </form>

        {state.status === "error" && (
          <p className="text-xs text-danger" role="alert">{state.message}</p>
        )}
      </div>
    </details>
  );
}
