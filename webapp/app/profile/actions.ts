"use server";

import { z } from "zod";
import { dbErr } from "@/lib/errors";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getCurrentPerson } from "@/lib/auth/get-current-person";
import { pinAlcoholFlagInStartedTrips } from "@/lib/db/alcohol-pin";
import { prepaymentSealContext } from "@/lib/payments/prepayment";
import { openPaymentDetails } from "@/lib/payments/seal";
import { todayIso } from "@/lib/utils";

const ProfileSchema = z.object({
  display_name: z
    .string()
    .trim()
    .min(2, "Name muss mindestens 2 Zeichen haben.")
    .max(60, "Name ist zu lang."),
  is_alcoholic: z.boolean(),
});

export type ProfileState =
  | { status: "idle" }
  | { status: "ok" }
  | { status: "error"; message: string };

export async function updateProfile(
  _prev: ProfileState,
  formData: FormData,
): Promise<ProfileState> {
  const person = await getCurrentPerson();
  if (!person) return { status: "error", message: "Nicht angemeldet." };

  const parsed = ProfileSchema.safeParse({
    display_name: formData.get("display_name"),
    is_alcoholic: formData.get("is_alcoholic") === "on",
  });
  if (!parsed.success) {
    return { status: "error", message: parsed.error.issues[0]?.message ?? "Ungültige Eingabe." };
  }

  const supabase = createAdminClient();

  // Slice 9 (Sicherheitsrunde 2026-11): das Profil-Flag ist nur noch
  // Vorbelegung für künftige Törns. Ändert es sich, wird der BISHERIGE Wert
  // vorher in alle Mitgliedschaften festgeschrieben, die keinen eigenen Wert
  // haben und deren Törn begonnen hat oder Buchungen trägt — sonst zahlte
  // man mit „trinke nicht" nach dem Törn rückwirkend weniger (siehe
  // lib/db/alcohol-pin.ts). Fail-closed: scheitert das Lesen/Festschreiben,
  // wird das Profil NICHT geändert.
  const { data: current, error: curErr } = await supabase
    .from("persons")
    .select("is_alcoholic")
    .eq("id", person.id)
    .maybeSingle();
  if (curErr || !current) {
    if (curErr) console.error("[bordkasse:db] updateProfile read:", curErr.message);
    return { status: "error", message: "Profil konnte nicht geladen werden. Bitte erneut versuchen." };
  }
  const previous = (current as { is_alcoholic: boolean | null }).is_alcoholic ?? false;
  if (previous !== parsed.data.is_alcoholic) {
    const pin = await pinAlcoholFlagInStartedTrips(supabase, person.id, previous, todayIso());
    if (!pin.ok) {
      return {
        status: "error",
        message: "Die Angabe zum Alkohol konnte nicht gespeichert werden. Bitte erneut versuchen.",
      };
    }
  }

  const { error } = await supabase
    .from("persons")
    .update(parsed.data)
    .eq("id", person.id);

  if (error) return { status: "error", message: dbErr(error, "Profil konnte nicht gespeichert werden. Bitte erneut versuchen.") };

  revalidatePath("/profile");
  return { status: "ok" };
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  revalidatePath("/", "layout");
}

export type ExportResult =
  | { status: "ok"; filename: string; json: string }
  | { status: "error"; message: string };

/**
 * Self-Service-Datenexport (DSGVO Art. 20, Datenübertragbarkeit).
 *
 * Sammelt alle personenbezogenen Daten der angemeldeten Person in einem
 * maschinenlesbaren JSON und gibt es als String zurück; der Client bietet
 * es als Download an. Streng auf die eigene person.id begrenzt.
 */
export async function exportMyData(): Promise<ExportResult> {
  const person = await getCurrentPerson();
  if (!person) return { status: "error", message: "Nicht angemeldet." };

  const supabase = createAdminClient();
  const me = person.id;

  try {
    const [profile, priv, memberships, participations, obligations, itemObligations, payeeItems, paid, creditFrom, creditTo, payment] =
      await Promise.all([
        supabase.from("persons").select("id, display_name, is_alcoholic, created_at").eq("id", me).maybeSingle(),
        supabase.from("persons_private").select("last_name, email").eq("person_id", me).maybeSingle(),
        supabase
          .from("trip_members")
          .select("trip_id, on_board_from, on_board_to, is_alcoholic, is_skipper, note, trips(name, start_date, end_date)")
          .eq("person_id", me),
        supabase.from("transaction_participants").select("transaction_id, amount").eq("person_id", me),
        supabase.from("prepayment_obligations").select("trip_id, total_amount").eq("person_id", me),
        // Reise-Posten (0058): Soll je Posten, samt Bezeichnung + Fälligkeit.
        supabase
          .from("prepayment_item_obligations")
          .select("trip_id, item_id, amount, prepayment_items(label, total_amount, due_date)")
          .eq("person_id", me),
        // Posten, bei denen ich Empfänger bin (prepayment_items.payee_person_id).
        supabase
          .from("prepayment_items")
          .select("id, trip_id, label, total_amount, due_date")
          .eq("payee_person_id", me),
        supabase.from("transactions").select("id, trip_id, type, date, description, amount, tranche_id, item_id").eq("paid_by", me).is("deleted_at", null),
        supabase.from("transactions").select("id, trip_id, type, date, description, amount, tranche_id, item_id").eq("credit_from", me).is("deleted_at", null),
        supabase.from("transactions").select("id, trip_id, type, date, description, amount, tranche_id, item_id").eq("credit_to", me).is("deleted_at", null),
        supabase.from("trip_payment_details").select("trip_id, purpose, sealed").eq("person_id", me),
      ]);

    // Ein unvollständiger DSGVO-Export ist schlimmer als gar keiner: ohne
    // diese Prüfung lieferte z. B. eine fehlende Spalte (Versionsversatz
    // App ↔ DB, siehe Deploy-Reihenfolge Migration 0058) still einen Export
    // ganz ohne Buchungen.
    const failed = [profile, priv, memberships, participations, obligations, itemObligations, payeeItems, paid, creditFrom, creditTo, payment]
      .find((r) => r.error);
    if (failed?.error) throw new Error(failed.error.message);

    const data = {
      exportiert_am: new Date().toISOString(),
      hinweis:
        "Export deiner in der Bordkasse gespeicherten personenbezogenen Daten (DSGVO Art. 20).",
      profil: { ...(profile.data ?? {}), ...(priv.data ?? {}) },
      zahlungsdaten: ((payment.data ?? []) as { trip_id: string; purpose: string; sealed: string }[]).map((r) => ({
        trip_id: r.trip_id,
        zweck: r.purpose === "prepayment" ? "Anzahlung" : "Abrechnung",
        ...openPaymentDetails(r.purpose === "prepayment" ? prepaymentSealContext(r.trip_id, me) : `${r.trip_id}:${me}`, r.sealed),
      })),
      mitgliedschaften: memberships.data ?? [],
      buchungen_bezahlt: paid.data ?? [],
      gutschriften_von_mir: creditFrom.data ?? [],
      gutschriften_an_mich: creditTo.data ?? [],
      einzelanteile: participations.data ?? [],
      anzahlungs_soll: obligations.data ?? [],
      posten_soll: itemObligations.data ?? [],
      posten_als_empfaenger: payeeItems.data ?? [],
    };

    return {
      status: "ok",
      filename: `bordkasse-datenexport-${new Date().toISOString().slice(0, 10)}.json`,
      json: JSON.stringify(data, null, 2),
    };
  } catch (err) {
    console.error("[bordkasse:data-export]", err);
    return { status: "error", message: "Export fehlgeschlagen. Bitte später erneut versuchen." };
  }
}

export type DeleteAccountState =
  | { status: "idle" }
  | { status: "error"; message: string };

/**
 * Selbstservice-Kontolöschung (DSGVO Art. 17).
 *
 * Ruft die SQL-Function `admin_delete_person_data(p_person_id)` (siehe
 * Migration 0051) auf, die alles Personen-bezogene anonymisiert/löscht.
 * Anschließend wird die `auth.users`-Row über die Admin-API gelöscht und
 * der User auf die Startseite umgeleitet — die Session-Cookies sind nach
 * `deleteUser` ungültig, der nächste Request-Roundtrip schickt ihn zum
 * Login.
 *
 * Wenn der User Mitglied eines laufenden oder künftigen Trips ist (mit oder
 * ohne eigene Buchungen), wird die Löschung abgewiesen — die Anteile hängen
 * an der Mitgliedschaft, die Bilanz würde sich sonst verschieben (0063).
 *
 * ⚠️ Die Function nimmt die zu löschende Person als PARAMETER entgegen
 * statt sie serverseitig aus dem JWT zu bestimmen (die alte
 * `delete_my_account()` tat das über `auth.uid()` — das funktioniert
 * nicht, wenn die Function über den Service-Role-Client gerufen wird,
 * dessen JWT keinen zur Person passenden `sub`-Claim trägt; die Function
 * lieferte deshalb in Produktion IMMER `not_authenticated` und löschte
 * nie etwas). Die Autorisierung ("nur die eigene Person") liegt deshalb
 * hier: `person.id` kommt ausschließlich aus `getCurrentPerson()`
 * (Session-Cookie), niemals aus Nutzereingabe.
 */
export async function deleteMyAccount(
  _prev: DeleteAccountState,
  _formData: FormData,
): Promise<DeleteAccountState> {
  const person = await getCurrentPerson();
  if (!person?.auth_user_id) {
    return { status: "error", message: "Nicht angemeldet." };
  }

  const admin = createAdminClient();

  const { data: result, error: rpcErr } = await admin.rpc("admin_delete_person_data", {
    p_person_id: person.id,
  });
  if (rpcErr) {
    console.error("[bordkasse:self-delete]", person.id, rpcErr.message);
    return {
      status: "error",
      message: "Konto konnte nicht gelöscht werden. Bitte später erneut versuchen.",
    };
  }

  if (result === "has_active_bookings") {
    return {
      status: "error",
      message:
        "Du hast noch Buchungen in einem aktiven Törn. Bitte warte bis nach dem Törnende oder lass deine Buchungen vorher vom Skipper umbuchen.",
    };
  }
  if (result === "is_active_item_payee") {
    // Migration 0058: Empfänger eines Reise-Postens (z. B. Flüge) in einem
    // laufenden Törn — die Crew zahlt ihr Geld an diese Person, sie darf
    // also nicht verschwinden, auch wenn sie selbst noch nichts gebucht hat.
    return {
      status: "error",
      message:
        "Du streckst in einem laufenden Törn eine weitere Zahlung (z. B. An-/Abreise) vor. Bitte warte bis nach dem Törnende oder lass vorher vom Skipper eine andere Person als vorstreckende Person eintragen.",
    };
  }
  if (result === "is_active_member") {
    // Migration 0063: Mitglied eines laufenden oder künftigen Törns — auch
    // ohne eigene Buchung. „Gleichmäßig"/„An Bord"/„Zeitanteilig" verteilen
    // allein über die Mitgliedschaft; ein Entfernen würde die Anteile auf die
    // Crew verschieben, ein Verbleiben als anonymisiertes Mitglied würde die
    // Person an allen künftigen Ausgaben beteiligen.
    return {
      status: "error",
      message:
        "Du bist noch Crewmitglied in einem laufenden oder geplanten Törn. Bitte warte bis nach dem Törnende. Bei einem geplanten Törn kann dich der Skipper vorher aus der Crew austragen, bei einem laufenden über „Ersetzen“ (⇄) als abgereist eintragen. Bist du selbst Skipper, geht das erst nach dem Törnende.",
    };
  }
  if (result === "not_authenticated") {
    return { status: "error", message: "Nicht angemeldet." };
  }
  if (result !== "ok") {
    return {
      status: "error",
      message: `Unerwartete Antwort: ${result}. Bitte später erneut versuchen.`,
    };
  }

  // Auth-User physisch entfernen — Magic-Link-Login geht danach nicht mehr.
  const { error: authErr } = await admin.auth.admin.deleteUser(person.auth_user_id);

  const cookieClient = await createClient();
  await cookieClient.auth.signOut();
  revalidatePath("/", "layout");

  if (authErr) {
    // Personen-Daten sind bereits gelöscht/anonymisiert (RPC lief zuerst,
    // s.o.) — nur das Login-Konto selbst hängt noch. Eigene Meldung statt
    // stillem "alles ok", damit das nicht unbemerkt bleibt. `person.id` im
    // Log, damit ein Admin die verwaiste auth.users-Zeile gezielt findet
    // (es gibt aktuell keine automatische Benachrichtigung).
    console.error("[bordkasse:self-delete:auth]", person.id, authErr.message);
    redirect("/?account_deleted=1&login_cleanup_pending=1");
  }

  redirect("/?account_deleted=1");
}
