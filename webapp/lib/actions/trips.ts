"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdmin, requireAdminOrTripCreator, requireSkipperOrAdmin, requireTripOwnerOrAdmin, isAdmin } from "@/lib/auth/authz";
import { logAudit } from "@/lib/db/audit";
import { markBalancesMayHaveChanged } from "@/lib/db/settlement-marker";
import { assertTripNotArchived } from "@/lib/auth/trip-state";
import { defaultCategoriesFor } from "@/lib/categories/defaults";
import { displayNameFromEmail, todayIso } from "@/lib/utils";
import { matchesTripName } from "@/lib/trip-name";
import { isSupportedCurrency } from "@/lib/rates/currencies";
import { dbErr } from "@/lib/errors";
import { countPendingPayments, getPrepaymentPoolBalances } from "@/lib/queries/prepayments";
import { getItemPotBalances, getItems } from "@/lib/queries/prepayment-items";
import { getSurpluses } from "@/lib/queries/surplus";

const TripName = z.string().trim().min(2, "Name muss mindestens 2 Zeichen haben.").max(80, "Höchstens 80 Zeichen.");

const TripSchema = z
  .object({
    name: TripName,
    start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum-Format YYYY-MM-DD."),
    end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum-Format YYYY-MM-DD."),
    ship_name: z.string().trim().max(80).optional().or(z.literal("")),
    // Segeltörn (Default) vs. „Andere Reise" — steuert das Wording und den
    // Ausschluss aus der Gesamtstatistik (siehe lib/trip-vocab.ts).
    trip_type: z.enum(["sailing", "other"]).default("sailing"),
    // Anzahlung vorgesehen („planned", Default) oder bewusst ohne („none").
    // „none" setzt trips.prepayment_declined_at → kein Anzahlungs-CTA auf der
    // Übersicht, kein „Anzahlungsplan anlegen"-Item in der Fortschritt-Karte.
    prepayment: z.enum(["planned", "none"]).default("planned"),
    // Wenn gesetzt, wird dieser User Skipper statt der Admin selbst —
    // damit der Admin Törns für andere anlegen kann ohne hinterher
    // wieder rausgeworfen werden zu müssen.
    skipper_email: z.string().trim().email("Ungültige Skipper-E-Mail.").optional().or(z.literal("")),
  })
  .refine((d) => d.end_date >= d.start_date, {
    message: "Törnende darf nicht vor dem Start liegen.",
    path: ["end_date"],
  });

export type TripState =
  | { status: "idle" }
  | { status: "error"; message: string };

export async function createTrip(_prev: TripState, formData: FormData): Promise<TripState> {
  const auth = await requireAdminOrTripCreator();
  if (!auth.ok) return { status: "error", message: auth.message };
  const callerIsAdmin = await isAdmin();

  const parsed = TripSchema.safeParse({
    name: formData.get("name"),
    start_date: formData.get("start_date"),
    end_date: formData.get("end_date"),
    ship_name: formData.get("ship_name") || "",
    trip_type: formData.get("trip_type") || "sailing",
    prepayment: formData.get("prepayment") || "planned",
    // Das Feld "für jemand anderen anlegen" ist nur Admins vorbehalten
    // (siehe new-trip-form.tsx) — nicht-Admin-Ersteller werden unten
    // unabhängig vom Formularinhalt immer selbst Skipper.
    skipper_email: callerIsAdmin ? formData.get("skipper_email") || "" : "",
  });
  if (!parsed.success) {
    return { status: "error", message: parsed.error.issues[0]?.message ?? "Ungültige Eingabe." };
  }

  const supabase = createAdminClient();

  // Skipper bestimmen: wenn skipper_email angegeben ist (nur für Admins
  // möglich, s.o.), dort eine Person finden oder als Ghost anlegen —
  // sonst wird der Ersteller selbst Skipper. E-Mail-Lookup geht seit
  // Migration 0013 über persons_private.
  // Fund 9 (Code-Review 2026-08): `.eq` statt `.ilike` (CITEXT ist bereits
  // case-insensitiv; ilike brachte nur unbeabsichtigte Wildcards
  // (`%`/`_`) ins Spiel) + Fehler explizit geprüft — sonst hätte ein
  // DB-Fehler still den else-Zweig ausgelöst und (statt einer klaren
  // Meldung) einen rohen UNIQUE-Violation-Fehler beim persons_private-
  // Insert weiter unten produziert.
  let skipperId = auth.personId;
  if (parsed.data.skipper_email) {
    const email = parsed.data.skipper_email;
    const { data: existingPriv, error: lookupErr } = await supabase
      .from("persons_private")
      .select("person_id")
      .eq("email", email)
      .maybeSingle();
    if (lookupErr) {
      console.error("[bordkasse:db]", lookupErr.message);
      return { status: "error", message: "Skipper-E-Mail-Suche fehlgeschlagen. Bitte erneut versuchen." };
    }
    if (existingPriv) {
      skipperId = existingPriv.person_id;
    } else {
      const fallbackName = displayNameFromEmail(email);
      const { data: created, error: pErr } = await supabase
        .from("persons")
        .insert({ display_name: fallbackName })
        .select("id")
        .single();
      if (pErr || !created) {
        return { status: "error", message: dbErr(pErr, "Skipperperson konnte nicht angelegt werden.") };
      }
      skipperId = created.id;
      const { error: privErr } = await supabase
        .from("persons_private")
        .insert({ person_id: created.id, email });
      if (privErr) {
        return { status: "error", message: dbErr(privErr, "E-Mail-Adresse konnte nicht gespeichert werden.") };
      }
    }
  }

  const { data: trip, error } = await supabase
    .from("trips")
    .insert({
      name: parsed.data.name,
      start_date: parsed.data.start_date,
      end_date: parsed.data.end_date,
      ship_name: parsed.data.ship_name || null,
      trip_type: parsed.data.trip_type,
      prepayment_declined_at:
        parsed.data.prepayment === "none" ? new Date().toISOString() : null,
      skipper_id: skipperId,
    })
    .select()
    .single();

  if (error || !trip) {
    if (error?.message) console.error("[bordkasse:db]", error.message);
    return { status: "error", message: "Törn konnte nicht angelegt werden. Bitte erneut versuchen." };
  }

  await logAudit(supabase, {
    table_name: "trips",
    operation: "INSERT",
    record_id: trip.id,
    trip_id: trip.id,
    actor_person_id: auth.personId,
    // Kein Klartext-E-Mail im Audit-Log (DSGVO) — nur die Tatsache, dass
    // eine Skipper-E-Mail beim Anlegen angegeben wurde.
    payload: { ...trip, created_for_skipper_email_provided: !!parsed.data.skipper_email },
  });

  // Skipper als erstes Crewmitglied dazuschreiben (mit is_skipper=TRUE).
  // Wenn der Admin sich selbst zum Skipper macht, ist skipperId === auth.personId.
  // Wenn der Trip für einen Freund angelegt wird, taucht der Admin nicht in
  // trip_members auf — er hat trotzdem Voll-Zugriff via ADMIN_EMAILS.
  const { error: skipperMemberErr } = await supabase.from("trip_members").insert({
    trip_id: trip.id,
    person_id: skipperId,
    is_skipper: true,
  });
  if (skipperMemberErr) {
    // Kein halb angelegter Törn ohne Skipper-Mitgliedschaft: Törn wieder
    // entfernen (noch ohne Buchungen; Audit-Eintrag bleibt als Spur).
    console.error("[bordkasse:db]", skipperMemberErr.message);
    await supabase.from("trips").delete().eq("id", trip.id);
    return { status: "error", message: "Törn konnte nicht angelegt werden. Bitte erneut versuchen." };
  }

  // Default-Kategorien anlegen (typabhängig: Segeltörn vs. Andere Reise).
  await supabase.from("trip_categories").insert(
    defaultCategoriesFor(parsed.data.trip_type).map((c, i) => ({
      trip_id: trip.id,
      name: c.name,
      icon: c.icon,
      sort_order: i + 1,
    })),
  );

  revalidatePath("/");
  redirect(`/trips/${trip.id}/settings`);
}

const DateUpdateSchema = z
  .object({
    start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum-Format YYYY-MM-DD."),
    end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum-Format YYYY-MM-DD."),
  })
  .refine((d) => d.end_date >= d.start_date, {
    message: "Törnende darf nicht vor dem Start liegen.",
    path: ["end_date"],
  });

export type DateUpdateState =
  | { status: "idle" }
  | { status: "ok" }
  | { status: "error"; message: string };

/**
 * Skipper/Admin darf das Start- und End-Datum eines Törns nachträglich
 * korrigieren — z. B. wenn der Törn verschoben oder verlängert wird.
 *
 * Hinweis: existierende Buchungen werden NICHT verschoben. Wer Buchungen
 * vor dem neuen Start-Datum hat, muss sie manuell anpassen. Anwesenheiten
 * in `trip_members.on_board_from/to` greifen weiter direkt.
 *
 * Slice 9 (Sicherheitsrunde 2026-11): das Törndatum ist Teil der
 * Anteilsrechnung (`COALESCE(on_board_from, start_date) …` in
 * `v_transaction_shares` → „An Bord"/„Zeitanteilig") — eine Änderung nach
 * der Abrechnung setzt deshalb den „Bilanz geändert"-Marker. Archivierte
 * Törns sind schreibgeschützt (D3), auch für das Datum.
 */
export async function updateTripDates(
  _prev: DateUpdateState,
  formData: FormData,
): Promise<DateUpdateState> {
  const tripId = formData.get("trip_id")?.toString() ?? "";
  if (!tripId) return { status: "error", message: "Törn-ID fehlt." };
  const auth = await requireSkipperOrAdmin(tripId);
  if (!auth.ok) return { status: "error", message: auth.message };

  const parsed = DateUpdateSchema.safeParse({
    start_date: formData.get("start_date"),
    end_date: formData.get("end_date"),
  });
  if (!parsed.success) {
    return { status: "error", message: parsed.error.issues[0]?.message ?? "Ungültige Eingabe." };
  }

  const supabase = createAdminClient();
  const archivedCheck = await assertTripNotArchived(supabase, tripId);
  if (!archivedCheck.ok) return { status: "error", message: archivedCheck.message };

  // Bisherige Daten — der Marker soll nur bei einer echten Änderung kommen.
  // Lesefehler → im Zweifel markieren (ein überflüssiger Banner ist harmlos).
  const { data: prior, error: priorErr } = await supabase
    .from("trips")
    .select("start_date, end_date")
    .eq("id", tripId)
    .maybeSingle();
  if (priorErr) console.error("[bordkasse:db] updateTripDates prior:", priorErr.message);

  const { error } = await supabase
    .from("trips")
    .update({
      start_date: parsed.data.start_date,
      end_date: parsed.data.end_date,
    })
    .eq("id", tripId);
  if (error) {
    console.error("[bordkasse:db]", error.message);
    return { status: "error", message: "Speichern fehlgeschlagen. Bitte erneut versuchen." };
  }
  const datesChanged =
    !prior ||
    (prior as { start_date: string }).start_date !== parsed.data.start_date ||
    (prior as { end_date: string }).end_date !== parsed.data.end_date;
  if (datesChanged) await markBalancesMayHaveChanged(supabase, tripId);

  await logAudit(supabase, {
    table_name: "trips",
    operation: "UPDATE",
    record_id: tripId,
    trip_id: tripId,
    actor_person_id: auth.personId,
    payload: { start_date: parsed.data.start_date, end_date: parsed.data.end_date },
  });
  revalidatePath("/");
  revalidatePath(`/trips/${tripId}`);
  revalidatePath(`/trips/${tripId}/settings`);
  return { status: "ok" };
}

export type NameUpdateState =
  | { status: "idle" }
  | { status: "ok" }
  | { status: "error"; message: string };

/** Törn-/Reisename nachträglich ändern. Archivierte Törns sind schreibgeschützt. */
export async function updateTripName(
  _prev: NameUpdateState,
  formData: FormData,
): Promise<NameUpdateState> {
  const tripId = formData.get("trip_id")?.toString() ?? "";
  if (!tripId) return { status: "error", message: "Törn-ID fehlt." };
  const auth = await requireSkipperOrAdmin(tripId);
  if (!auth.ok) return { status: "error", message: auth.message };

  const parsed = TripName.safeParse(formData.get("name"));
  if (!parsed.success) {
    return { status: "error", message: parsed.error.issues[0]?.message ?? "Ungültige Eingabe." };
  }

  const supabase = createAdminClient();
  const archivedCheck = await assertTripNotArchived(supabase, tripId);
  if (!archivedCheck.ok) return { status: "error", message: archivedCheck.message };

  const { error } = await supabase.from("trips").update({ name: parsed.data }).eq("id", tripId);
  if (error) {
    return { status: "error", message: dbErr(error, "Speichern fehlgeschlagen. Bitte erneut versuchen.") };
  }

  await logAudit(supabase, {
    table_name: "trips",
    operation: "UPDATE",
    record_id: tripId,
    trip_id: tripId,
    actor_person_id: auth.personId,
    // Ohne den Text selbst: Törnnamen können Personennamen enthalten.
    payload: { name_changed: true },
  });
  revalidatePath("/");
  revalidatePath("/stats");
  // "layout": der Name steht in der Kopfzeile aller Törn-Seiten.
  revalidatePath(`/trips/${tripId}`, "layout");
  return { status: "ok" };
}

export async function toggleArchive(
  tripId: string,
  archived: boolean,
): Promise<{ ok: boolean; message?: string }> {
  const auth = await requireSkipperOrAdmin(tripId);
  if (!auth.ok) return { ok: false, message: auth.message };
  const supabase = createAdminClient();
  const { error } = await supabase.from("trips").update({ archived }).eq("id", tripId);
  if (error) {
    console.error("[bordkasse:db]", error.message);
    return { ok: false, message: "Speichern fehlgeschlagen. Bitte erneut versuchen." };
  }
  await logAudit(supabase, {
    table_name: "trips",
    operation: "UPDATE",
    record_id: tripId,
    trip_id: tripId,
    actor_person_id: auth.personId,
    payload: { archived },
  });
  revalidatePath("/");
  revalidatePath(`/trips/${tripId}`);
  return { ok: true };
}

/**
 * Reise-Typ umschalten (Segeltörn ↔ Andere Reise). Steuert Wording in der
 * Oberfläche und den Ausschluss aus der Gesamtstatistik. Nur Skipper/Admin.
 */
export async function updateTripType(
  tripId: string,
  tripType: "sailing" | "other",
): Promise<{ ok: boolean; message?: string }> {
  if (tripType !== "sailing" && tripType !== "other") {
    return { ok: false, message: "Ungültige Reise-Art." };
  }
  const auth = await requireSkipperOrAdmin(tripId);
  if (!auth.ok) return { ok: false, message: auth.message };
  const supabase = createAdminClient();
  const { error } = await supabase.from("trips").update({ trip_type: tripType }).eq("id", tripId);
  if (error) {
    console.error("[bordkasse:db]", error.message);
    return { ok: false, message: "Speichern fehlgeschlagen. Bitte erneut versuchen." };
  }
  await logAudit(supabase, {
    table_name: "trips",
    operation: "UPDATE",
    record_id: tripId,
    trip_id: tripId,
    actor_person_id: auth.personId,
    payload: { trip_type: tripType },
  });
  revalidatePath("/");
  revalidatePath(`/trips/${tripId}`);
  revalidatePath(`/trips/${tripId}/settings`);
  return { ok: true };
}

/**
 * Entscheidung „Anzahlung vorgesehen / bewusst ohne" nachträglich ändern
 * (Settings-Sektion „Anzahlungsplan"). `declined=true` blendet den
 * Anzahlungs-CTA auf der Übersicht und das „Anzahlungsplan anlegen"-Item
 * der Fortschritt-Karte aus; ein existierender Plan gewinnt immer
 * (savePrepaymentPlan löscht das Flag beim Speichern).
 */
export async function setPrepaymentDeclined(
  tripId: string,
  declined: boolean,
): Promise<{ ok: boolean; message?: string }> {
  const auth = await requireSkipperOrAdmin(tripId);
  if (!auth.ok) return { ok: false, message: auth.message };
  const supabase = createAdminClient();
  const { error } = await supabase
    .from("trips")
    .update({ prepayment_declined_at: declined ? new Date().toISOString() : null })
    .eq("id", tripId);
  if (error) {
    console.error("[bordkasse:db]", error.message);
    return { ok: false, message: "Speichern fehlgeschlagen. Bitte erneut versuchen." };
  }
  await logAudit(supabase, {
    table_name: "trips",
    operation: "UPDATE",
    record_id: tripId,
    trip_id: tripId,
    actor_person_id: auth.personId,
    payload: { prepayment_declined: declined },
  });
  revalidatePath(`/trips/${tripId}`);
  revalidatePath(`/trips/${tripId}/settings`);
  return { ok: true };
}

/**
 * Fremdwährungen des Törns festlegen (Migration 0041). Leere Liste = reiner
 * Euro-Törn → in der Buchungsmaske erscheint kein Währungswähler. Nur die
 * kuratierten, vom Kurs-Anbieter abgedeckten Codes sind erlaubt. Nur
 * Skipper/Admin.
 */
export async function updateTripCurrencies(
  tripId: string,
  codes: string[],
): Promise<{ ok: boolean; message?: string }> {
  const auth = await requireSkipperOrAdmin(tripId);
  if (!auth.ok) return { ok: false, message: auth.message };
  // Nur unterstützte Codes, dedupliziert, stabile Reihenfolge egal.
  const clean = Array.from(new Set(codes.filter(isSupportedCurrency)));
  const supabase = createAdminClient();
  const { error } = await supabase.from("trips").update({ foreign_currencies: clean }).eq("id", tripId);
  if (error) {
    console.error("[bordkasse:db]", error.message);
    return { ok: false, message: "Speichern fehlgeschlagen. Bitte erneut versuchen." };
  }
  await logAudit(supabase, {
    table_name: "trips",
    operation: "UPDATE",
    record_id: tripId,
    trip_id: tripId,
    actor_person_id: auth.personId,
    payload: { foreign_currencies: clean },
  });
  revalidatePath(`/trips/${tripId}`);
  revalidatePath(`/trips/${tripId}/settings`);
  revalidatePath(`/trips/${tripId}/transactions/new`);
  return { ok: true };
}

const OPEN_PAYMENTS_MSG = {
  pool: "Die Anzahlung ist noch nicht ausgeglichen. Bitte alle Beiträge der Crew erfassen und die Selbstverrechnung der vorstreckenden Person eintragen. Ist eine Einzahlung zu hoch, bitte entfernen und passend neu erfassen.",
  pending:
    "Zur Anzahlung gibt es gemeldete Zahlungen, die noch offen sind. Bitte zuerst bestätigen oder ablehnen.",
  items:
    "Bei den weiteren Zahlungen sind noch Beträge offen. Bitte die Zahlungen der Crew und die Überweisung an den Anbieter erfassen, bis alles ausgeglichen ist.",
} as const;

/**
 * Steht in Anzahlung oder weiteren Zahlungen noch Geld aus? `purge_trip_data`
 * prüft nur die Bordkasse-Schulden, deshalb hier für jedes sofortige Löschen.
 *
 * „Offen" = irgendeine Person mit Saldo ≠ 0 (>0,5 ct) im Pool bzw. in den
 * weiteren Zahlungen: Soll nicht gedeckt ODER Überzahlung nicht zurückgegeben.
 * Nicht erkannt wird eine Anbieter-Überweisung mit Rate, die jemand anderes als
 * die vorstreckende Person bezahlt hat (steht nur in der Gesamtbilanz).
 * Lesefehler → "error", der Aufrufer darf dann nicht löschen (fail-closed).
 */
async function findOpenTripPayments(tripId: string): Promise<keyof typeof OPEN_PAYMENTS_MSG | "error" | null> {
  try {
    const [pool, items, surpluses, itemViews, pending] = await Promise.all([
      getPrepaymentPoolBalances(tripId),
      getItemPotBalances(tripId),
      getSurpluses(tripId),
      getItems(tripId),
      countPendingPayments(tripId),
    ]);
    // Der Pool kennt nur bestätigte Zahlungen.
    if (pending > 0) return "pending";
    // Ein in die Bordkasse übernommener Überschuss (v_surplus) ist nicht offen:
    // ihn deckt die Schuldenprüfung in purge_trip_data ab.
    for (const s of surpluses) {
      if (s.item_id === null) continue;
      items.set(s.person_id, (items.get(s.person_id) ?? 0) - s.amount);
      items.set(s.advancer_id, (items.get(s.advancer_id) ?? 0) + s.amount);
    }
    const planSurplus = (id: string) =>
      surpluses.filter((s) => s.item_id === null && s.person_id === id).reduce((sum, s) => sum + s.amount, 0);
    if (pool.some((b) => Math.abs(b.balance - planSurplus(b.person_id)) > 0.005)) return "pool";
    if ([...items.values()].some((v) => Math.abs(v) > 0.005)) return "items";
    // Die Salden oben kennen nur Buchungen. Ein Anteil, zu dem es noch keine
    // bestätigte Zahlung gibt, taucht dort nicht auf. Der eigene Anteil der
    // vorstreckenden Person ist keine Schuld gegenüber anderen.
    const unpaid = itemViews.some((it) =>
      it.cells.some((c) => c.person_id !== it.payee_person_id && (c.soll - c.paid > 0.005 || c.pending > 0.005)),
    );
    if (unpaid) return "items";
    return null;
  } catch (e) {
    console.error("[bordkasse:purge]", e instanceof Error ? e.message : "unbekannt");
    return "error";
  }
}

/**
 * Manueller DSGVO-Purge eines einzelnen Trips — für Skipper/Admin, wenn
 * der automatische Cron mal nicht greift oder vor Ablauf der 30-Tage-Frist
 * gelöscht werden soll.
 *
 * Bei `force=false` (Default) gelten die normalen Cron-Bedingungen
 * (Retention-Frist + Settlement-Flag + alle Schulden bezahlt). Mit
 * `force=true` überspringt der Skipper Retention + Settlement, aber
 * NICHT die Schulden-Prüfung — sonst gingen offene Zahlungen verloren.
 *
 * `force=true` ist unwiderruflich und darf nur der Original-Skipper bzw. ein
 * Admin auslösen (Sicherheitsrunde 2026-11, Slice 6) und blockt zusätzlich,
 * solange Anzahlungs-Pool oder weitere Zahlungen nicht ausgeglichen sind —
 * `all_debts_settled` (SQL) sieht diese beiden Töpfe nicht.
 */
export type PurgeResult =
  | { ok: true; message: string }
  | { ok: false; message: string };

export async function purgeTripNow(tripId: string, force: boolean): Promise<PurgeResult> {
  // Server Actions sind per HTTP mit beliebigen Argumenten aufrufbar: nur ein
  // echtes Boolean zählt. null/undefined/"true" würden sonst den Owner-Guard
  // umgehen UND als NULL an purge_trip_data gehen, wo `IF NOT p_force` bei NULL
  // die Frist-/Abrechnungsprüfung überspringt (= Force ohne Guard).
  if (typeof force !== "boolean") return { ok: false, message: "Ungültige Anfrage." };
  const isForce = force === true;

  const auth = isForce ? await requireTripOwnerOrAdmin(tripId) : await requireSkipperOrAdmin(tripId);
  if (!auth.ok) {
    return {
      ok: false,
      message: isForce ? "Sofort löschen darf nur der ursprüngliche Skipper oder ein Admin." : auth.message,
    };
  }

  if (isForce) {
    const open = await findOpenTripPayments(tripId);
    if (open === "error") {
      return { ok: false, message: "Der Zahlungsstand konnte nicht geprüft werden. Bitte erneut versuchen." };
    }
    if (open) {
      return { ok: false, message: `${OPEN_PAYMENTS_MSG[open]} Alternativ nach der Abrechnung und 30 Tagen normal löschen.` };
    }
  }

  const supabase = createAdminClient();
  const { data, error } = await supabase.rpc("purge_trip_data", {
    p_trip_id: tripId,
    p_force: isForce,
  });
  if (error) {
    console.error("[bordkasse:db]", error.message);
    return { ok: false, message: "Löschung fehlgeschlagen. Bitte erneut versuchen." };
  }
  const result = data as unknown as string;
  switch (result) {
    case "ok":
      await logAudit(supabase, {
        table_name: "trips",
        operation: "DELETE",
        record_id: tripId,
        trip_id: tripId,
        actor_person_id: auth.personId,
        payload: { manual_purge: true, forced: isForce },
      });
      revalidatePath("/");
      revalidatePath(`/trips/${tripId}`);
      revalidatePath(`/trips/${tripId}/settings`);
      return { ok: true, message: "Personenbezogene Daten gelöscht. Statistik bleibt anonymisiert erhalten." };
    case "not_found":
      return { ok: false, message: "Törn nicht gefunden." };
    case "already_purged":
      return { ok: false, message: "Daten dieses Törns wurden bereits gelöscht." };
    case "too_young":
    case "no_settlement": {
      // Den Hinweis auf das vorzeitige Löschen bekommt nur, wer es auch darf
      // (Eigentümer/Admin, Slice 6) — ein Co-Skipper sähe sonst einen Weg,
      // der ihm verwehrt ist. Im Force-Modus kommen beide Codes nicht vor.
      const canForce = isForce || (await requireTripOwnerOrAdmin(tripId).catch(() => ({ ok: false }))).ok;
      const base =
        result === "too_young"
          ? "Die 30-Tage-Frist nach Törnende ist noch nicht erreicht."
          : "Bitte zuerst die Abrechnung verschicken. Danach kann gelöscht werden.";
      const hint = canForce
        ? result === "too_young"
          ? " Mit „Trotzdem jetzt löschen“ überspringst du die Frist."
          : " Mit „Trotzdem jetzt löschen“ geht es auch ohne Abrechnung."
        : " Vorzeitig löschen kann nur der ursprüngliche Skipper oder ein Admin.";
      return { ok: false, message: base + hint };
    }
    case "debts_open":
      return { ok: false, message: "Es gibt noch offene Schulden: Alle Bezahlt-Häkchen müssen gesetzt sein, bevor gelöscht werden kann." };
    default:
      return { ok: false, message: `Unerwartete Antwort der Datenbank: ${result}` };
  }
}

/**
 * Admin schaltet für eine einzelne Person frei/aus, ob sie eigene Törns
 * anlegen darf (Migration 0045). Nur Admin — siehe app/admin/page.tsx.
 */
export async function setCanCreateTrips(
  personId: string,
  value: boolean,
): Promise<{ ok: boolean; message?: string }> {
  const auth = await requireAdmin();
  if (!auth.ok) return { ok: false, message: auth.message };
  const supabase = createAdminClient();
  const { error } = await supabase.from("persons").update({ can_create_trips: value }).eq("id", personId);
  if (error) {
    console.error("[bordkasse:db]", error.message);
    return { ok: false, message: "Speichern fehlgeschlagen. Bitte erneut versuchen." };
  }
  await logAudit(supabase, {
    table_name: "persons",
    operation: "UPDATE",
    record_id: personId,
    trip_id: null,
    actor_person_id: auth.personId,
    payload: { can_create_trips: value },
  });
  revalidatePath("/admin");
  return { ok: true };
}

/**
 * Törn HART löschen (kein Soft-Delete, `DELETE FROM trips`) — anders als
 * `toggleArchive`/`purgeTripNow` unwiderruflich und ohne DSGVO-Fristlogik.
 *
 * Fund 2 (Sanierungsplan PR 9a): bisher durfte jeder Co-Skipper
 * (`requireSkipperOrAdmin`) das auslösen, ohne jede Prüfung auf vorhandene
 * Buchungen oder eine bereits verschickte Abrechnung. Jetzt:
 *   1. Nur der ORIGINAL-Skipper (`trips.skipper_id`) oder ein globaler Admin
 *      (`requireTripOwnerOrAdmin`) — ein Co-Skipper wird abgewiesen.
 *   2. Vor der Abrechnung nur, solange keine nicht-gelöschten Buchungen
 *      existieren.
 *   3. Abgerechnete, beendete Törns (z. B. Test-Törns, die nicht in der
 *      Statistik stehen sollen) mitsamt Buchungen und Statistik, wenn der
 *      Törnname als Bestätigung mitkommt und kein Geld mehr offen ist.
 *      Dafür läuft zuerst `purge_trip_data` (prüft die Schulden in derselben
 *      DB-Transaktion und räumt verwaiste Personen samt E-Mail auf, die ein
 *      bloßes DELETE stehen ließe), danach fällt die Törn-Zeile und per
 *      CASCADE auch die Statistik.
 */
export async function deleteTrip(
  tripId: string,
  confirmName?: string,
): Promise<{ ok: boolean; message?: string }> {
  const auth = await requireTripOwnerOrAdmin(tripId);
  if (!auth.ok) return { ok: false, message: auth.message };
  const supabase = createAdminClient();

  const { data: trip, error: tripErr } = await supabase
    .from("trips")
    .select("name, end_date, settlement_announced_at, retention_purged_at")
    .eq("id", tripId)
    .maybeSingle();
  if (tripErr || !trip) {
    console.error("[bordkasse:db]", tripErr?.message ?? "trip not found");
    return { ok: false, message: "Törn nicht gefunden." };
  }

  if (trip.settlement_announced_at || trip.retention_purged_at) {
    const wiped = await wipeSettledTrip(supabase, tripId, trip, confirmName);
    if (!wiped.ok) return wiped;
    const { error } = await supabase.from("trips").delete().eq("id", tripId);
    if (error) {
      console.error("[bordkasse:db]", error.message);
      revalidatePath("/");
      revalidatePath(`/trips/${tripId}`, "layout");
      return {
        ok: false,
        message:
          "Die personenbezogenen Daten sind gelöscht, der Törn selbst steht aber noch in der Statistik. " +
          "Ein Admin kann ihn in den Einstellungen des Törns endgültig löschen.",
      };
    }
    return finishTripDelete(supabase, tripId, auth.personId);
  }

  const { count: txCount, error: txErr } = await supabase
    .from("transactions")
    .select("*", { count: "exact", head: true })
    .eq("trip_id", tripId)
    .is("deleted_at", null);
  if (txErr) {
    console.error("[bordkasse:db]", txErr.message);
    return { ok: false, message: "Prüfung auf vorhandene Buchungen fehlgeschlagen. Bitte erneut versuchen." };
  }
  if ((txCount ?? 0) > 0) {
    return {
      ok: false,
      message:
        "Dieser Törn hat noch Buchungen und ist nicht abgerechnet. Lösche zuerst die Buchungen oder " +
        "verschicke nach Törnende die Abrechnung, danach kannst du den Törn löschen.",
    };
  }

  // Grill-Review-Fund (PR 9a): TOCTOU-Fenster zwischen dem Buchungs-Check
  // oben und dem DELETE unten — legt jemand in diesem Fenster eine neue
  // Buchung an, würde transactions.trip_id ON DELETE CASCADE (0001_init.sql)
  // sie unbemerkt mitlöschen, obwohl der Check sie hätte verhindern sollen.
  // Unmittelbar vor dem DELETE erneut prüfen, engt das Fenster auf die Zeit
  // zwischen dieser zweiten Prüfung und dem DELETE-Statement selbst ein
  // (keine echte DB-Transaktion über den Service-Role-Client verfügbar,
  // gleiches Restrisiko wie an anderen Stellen dieser Codebase dokumentiert,
  // z. B. lib/actions/prepayments.ts:replaceMember).
  const { count: txRecheck, error: txRecheckErr } = await supabase
    .from("transactions")
    .select("*", { count: "exact", head: true })
    .eq("trip_id", tripId)
    .is("deleted_at", null);
  if (txRecheckErr) {
    console.error("[bordkasse:db]", txRecheckErr.message);
    return { ok: false, message: "Prüfung auf vorhandene Buchungen fehlgeschlagen. Bitte erneut versuchen." };
  }
  if ((txRecheck ?? 0) > 0) {
    return {
      ok: false,
      message:
        "Dieser Törn hat inzwischen eine neue Buchung bekommen. Bitte Seite neu laden und erneut versuchen.",
    };
  }

  const { error } = await supabase.from("trips").delete().eq("id", tripId);
  if (error) {
    console.error("[bordkasse:db]", error.message);
    return { ok: false, message: "Löschen fehlgeschlagen. Bitte erneut versuchen." };
  }

  return finishTripDelete(supabase, tripId, auth.personId);
}

/** Prüft und leert einen abgerechneten Törn, bevor `deleteTrip` die Zeile löscht. */
async function wipeSettledTrip(
  supabase: ReturnType<typeof createAdminClient>,
  tripId: string,
  trip: { name: string; end_date: string; retention_purged_at: string | null },
  confirmName: unknown,
): Promise<{ ok: boolean; message?: string }> {
  const purged = !!trip.retention_purged_at;
  if (!purged && trip.end_date >= todayIso()) {
    return {
      ok: false,
      message: "Die Abrechnung ist schon verschickt, der Törn läuft aber noch. Löschen geht ab dem Tag nach Törnende.",
    };
  }
  if (!matchesTripName(confirmName, trip.name)) {
    return {
      ok: false,
      message: "Der eingegebene Name passt nicht zum Törn. Bitte Seite neu laden und den Namen zur Bestätigung eingeben.",
    };
  }
  if (purged) return { ok: true };

  const open = await findOpenTripPayments(tripId);
  if (open === "error") {
    return { ok: false, message: "Der Zahlungsstand konnte nicht geprüft werden. Bitte erneut versuchen." };
  }
  if (open) return { ok: false, message: OPEN_PAYMENTS_MSG[open] };

  const { data, error } = await supabase.rpc("purge_trip_data", { p_trip_id: tripId, p_force: true });
  if (error) {
    console.error("[bordkasse:db]", error.message);
    return { ok: false, message: "Löschen fehlgeschlagen. Bitte erneut versuchen." };
  }
  const result = data as unknown as string;
  // already_purged: der nächtliche Cron war zwischen Lesen und Aufruf schneller.
  if (result === "ok" || result === "already_purged") return { ok: true };
  if (result === "debts_open") {
    return {
      ok: false,
      message: "Es gibt noch offene Schulden. Setze zuerst auf der Schulden-Seite alle Bezahlt-Häkchen, dann kannst du den Törn löschen.",
    };
  }
  console.error("[bordkasse:db]", "purge_trip_data:", result);
  return { ok: false, message: "Löschen fehlgeschlagen. Bitte erneut versuchen." };
}

async function finishTripDelete(
  supabase: ReturnType<typeof createAdminClient>,
  tripId: string,
  actorPersonId: string,
): Promise<{ ok: boolean; message?: string }> {
  // trip_id bleibt bewusst `null`: audit_log.trip_id trägt
  // `REFERENCES trips(id) ON DELETE SET NULL` (Migration 0006) — selbst ein
  // Insert MIT der echten tripId vor dem DELETE würde vom nachfolgenden
  // Trip-Delete durch genau diesen Cascade wieder auf NULL gesetzt (er
  // betrifft jede audit_log-Zeile, die auf den jetzt gelöschten Trip zeigt,
  // nicht nur ältere). Das Endergebnis wäre identisch — eine Umstellung der
  // Reihenfolge würde hier also nichts verbessern.
  await logAudit(supabase, {
    table_name: "trips",
    operation: "DELETE",
    record_id: tripId,
    trip_id: null,
    actor_person_id: actorPersonId,
  });
  revalidatePath("/");
  revalidatePath("/stats");
  return { ok: true };
}
