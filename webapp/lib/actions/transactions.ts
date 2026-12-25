"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { getCurrentPerson } from "@/lib/auth/get-current-person";
import {
  isAdmin,
  requireMember,
  requireSkipperOrAdmin,
  requireSkipperAdminOrAdvancer,
} from "@/lib/auth/authz";
import {
  trancheBelongsToTrip,
  personsBelongToTrip,
  categoryBelongsToTrip,
  CROSS_TRIP_PERSON_MSG,
  CATEGORY_TRIP_MSG,
} from "@/lib/auth/cross-trip";
import { assertTripNotArchived } from "@/lib/auth/trip-state";
import { logAudit } from "@/lib/db/audit";
import { markBalancesMayHaveChanged } from "@/lib/db/settlement-marker";
import { tripVocab } from "@/lib/trip-vocab";
import { formatDate, round2 } from "@/lib/utils";
import { resolveExpenseCurrency, resolveCreditCurrency } from "@/lib/rates/resolve";
import { ExpenseSchema, CreditSchema } from "@/lib/validation/transaction-schema";

const TransactionId = z.string().uuid();

export type TxState =
  | { status: "idle" }
  | { status: "ok" }
  | {
      status: "error";
      message: string;
      field?: string;
      /** Pro-Feld-Fehlermeldungen (Feldname → Text), damit das Formular sie
       *  direkt unter dem betroffenen Feld zeigen kann statt nur gesammelt. */
      fieldErrors?: Record<string, string>;
    };

/**
 * Baut aus einem ZodError eine Fehler-TxState mit allen Feld-Fehlern (erster
 * Fehler pro Feld). `message`/`field` bleiben für die generische Anzeige +
 * Fokus-Scroll erhalten.
 */
function zodErrorState(error: z.ZodError): TxState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path[0]?.toString();
    if (key && !fieldErrors[key]) fieldErrors[key] = issue.message;
  }
  const first = error.issues[0];
  return {
    status: "error",
    message: first?.message ?? "Ungültige Eingabe.",
    field: first?.path?.[0]?.toString(),
    fieldErrors,
  };
}

// Postgres-Fehlercode für UNIQUE-Verletzung — siehe
// https://www.postgresql.org/docs/current/errcodes-appendix.html
const PG_UNIQUE_VIOLATION = "23505";

// Eine Buchung einer Anzahlungstranche zuzuordnen (= Anzahlungspool) ist
// dieselbe Rolle vorbehalten, der das UI das Tranche-Feld überhaupt zeigt:
// Skipper / Admin / Vorstrecker. Da Server Actions mit dem Service-Role-Client
// schreiben (RLS umgangen), muss dieser Rollen-Check im App-Layer passieren.
const TRANCHE_AUTHZ_MSG =
  "Nur Skipper, Admin oder die vorstreckende Person dürfen eine Buchung einer Anzahlungstranche zuordnen.";

// Reise-Posten (0058, PR4a): Vorab-Validierungen für die DB-Regeln
// tx_pool_exclusive / tx_item_credit_direct / tx_item_credit_payee — sonst
// sähe die Crew nur „Speichern fehlgeschlagen" (generischer DB-Fehler).
const POOL_EXCLUSIVE_MSG =
  "Diese Buchung gehört zu einer weiteren Zahlung und kann nicht zusätzlich einer Anzahlungstranche zugeordnet werden.";
// Eine Rückzahlung „An Alle" mit Rate ließe sich niemandem zuordnen
// (v_pool_credits rechnet je empfangender Person).
const TRANCHE_CREDIT_DIRECT_MSG =
  "Eine Gutschrift mit Anzahlungsrate geht immer an eine einzelne Person, nicht an alle.";
const ITEM_CREDIT_DIRECT_MSG =
  "Diese Gutschrift gehört zu einer weiteren Zahlung und kann nicht an „Alle“ gehen.";
const ITEM_CREDIT_PAYEE_MSG =
  "Diese Gutschrift gehört zu einer weiteren Zahlung und muss an die vorstreckende Person gehen.";
const ITEM_EXPENSE_LOCKED_MSG =
  "Diese Ausgabe ist die Überweisung an den Anbieter einer weiteren Zahlung. Betrag, Zahler und Aufteilung ergeben sich daraus " +
  "und lassen sich hier nicht ändern — lösche die Überweisung und erfasse sie bei der weiteren Zahlung neu. Beschreibung, Kategorie und Datum " +
  "kannst du ändern.";

/**
 * Übersetzt die Posten-/Topf-Fehler aus 0058 in verständliche Meldungen
 * (Gürtel zur Vorab-Validierung: greift bei einem Race zwischen Prüfung und
 * Update). Alles andere → `fallback`.
 */
function poolErrorMessage(error: { message: string } | null, fallback: string): string {
  const msg = error?.message ?? "";
  if (msg.includes("tx_pool_exclusive")) return POOL_EXCLUSIVE_MSG;
  if (msg.includes("tx_item_credit_direct")) return ITEM_CREDIT_DIRECT_MSG;
  if (msg.includes("prepayment_item_credit_wrong_payee")) return ITEM_CREDIT_PAYEE_MSG;
  if ((error as { code?: string } | null)?.code === "40P01" || msg.includes("deadlock detected")) {
    console.error("[bordkasse:db]", msg);
    return "Gerade wurde gleichzeitig etwas geändert. Bitte erneut versuchen.";
  }
  return dbErrorMessage(error, fallback);
}

/**
 * Validiert, dass der Anteil pro Beteiligter mindestens 1 Cent ergibt.
 * Per-Person ist bereits durch das Zod-Refine abgesichert. Für die anderen
 * Splits brauchen wir die Crew-Größe vom Trip.
 */
async function checkMinShare(
  supabase: ReturnType<typeof createAdminClient>,
  tripId: string,
  data: {
    amount: number;
    split_type: "equal" | "on_board" | "time_proportional" | "individual" | "per_person";
    participant_ids: string[];
  },
): Promise<{ ok: true } | { ok: false; message: string; field: string }> {
  if (data.split_type === "per_person") return { ok: true };
  let nActive: number;
  if (data.split_type === "individual") {
    nActive = data.participant_ids.length;
  } else {
    const { count } = await supabase
      .from("trip_members")
      .select("*", { count: "exact", head: true })
      .eq("trip_id", tripId);
    nActive = count ?? 0;
  }
  if (nActive < 1) return { ok: true }; // keine Crew — andere Validierungen fangen das ab
  if (data.amount / nActive < 0.01) {
    return {
      ok: false,
      message: `Anteil pro Person wäre unter 1 Cent (${nActive} Beteiligte). Bitte Betrag erhöhen oder weniger Personen.`,
      field: "amount",
    };
  }
  return { ok: true };
}

/**
 * „An Bord" verteilt auf die am Buchungstag Anwesenden — ist an diesem Tag
 * NIEMAND an Bord, bliebe die Ausgabe unallokiert beim Zahler hängen (keine
 * Shares in v_transaction_shares, Bilanz-Summe ≠ 0). Das trifft zwei Fälle:
 *   1. Datum außerhalb des Törnzeitraums (Anzahlung/Versicherung/Nachzügler).
 *   2. Datum INNERHALB des Zeitraums, aber vor dem ersten bzw. nach dem
 *      letzten Anwesenheitsfenster der Crew (z. B. Charter-Übergabetag, an
 *      dem noch niemand `on_board_from` erreicht hat) — Fund C-1.
 * Alle anderen Aufteilungen sind datumsunabhängig und dürfen vor/nach dem Törn
 * gebucht werden.
 */
async function checkOnBoardDate(
  supabase: ReturnType<typeof createAdminClient>,
  tripId: string,
  data: {
    date: string;
    split_type: "equal" | "on_board" | "time_proportional" | "individual" | "per_person";
  },
  /** Mit Rate zählen nur Personen in der Anzahlung (0068, wie v_transaction_shares). */
  trancheId: string | null = null,
): Promise<{ ok: true } | { ok: false; message: string; field: string }> {
  if (data.split_type !== "on_board") return { ok: true };
  const { data: trip } = await supabase
    .from("trips")
    .select("start_date, end_date, trip_type")
    .eq("id", tripId)
    .single();
  // Trip-Existenz sichert requireMember ab; ohne Daten lieber durchlassen
  // als eine valide Buchung zu blockieren.
  if (!trip) return { ok: true };

  const outOfRange = data.date < trip.start_date || data.date > trip.end_date;

  // Innerhalb des Zeitraums prüfen, ob am Buchungstag überhaupt jemand an Bord
  // ist — dieselbe Fensterlogik wie v_transaction_shares:
  // COALESCE(on_board_from, start_date) ≤ date ≤ COALESCE(on_board_to, end_date).
  let nobodyAboard = outOfRange;
  if (!outOfRange) {
    const { data: members } = await supabase
      .from("trip_members")
      .select("on_board_from, on_board_to, in_prepayment")
      .eq("trip_id", tripId);
    const anyPresent = (members ?? []).some((m) => {
      if (trancheId && m.in_prepayment === false) return false;
      const from = m.on_board_from ?? trip.start_date;
      const to = m.on_board_to ?? trip.end_date;
      return data.date >= from && data.date <= to;
    });
    // Keine Crew erfasst → andere Validierungen fangen das ab; nicht hier blocken.
    nobodyAboard = (members?.length ?? 0) > 0 && !anyPresent;
  }

  if (nobodyAboard) {
    // Wording folgt dem Reise-Typ: bei „Andere Reise" heißt die Aufteilung
    // im UI „Anwesend" statt „An Bord" (tripVocab) — die Fehlermeldung muss
    // denselben Begriff verwenden, sonst findet die Person den Tab nicht.
    const vocab = tripVocab(trip.trip_type === "other" ? "other" : "sailing");
    const nobody = trip.trip_type === "other" ? "niemand anwesend" : "niemand an Bord";
    const hint = outOfRange
      ? `braucht ein Datum im ${vocab.trip}zeitraum`
      : `an diesem Tag ist noch niemand ${vocab.onBoard.toLowerCase()}`;
    return {
      ok: false,
      field: "date",
      message: `Am gewählten Datum ist ${nobody} — „${vocab.onBoard}“ ${hint}. Bitte Datum anpassen oder eine andere Aufteilung (z. B. Gleichmäßig) wählen.`,
    };
  }
  return { ok: true };
}

// Cross-Trip-Schutz (trancheBelongsToTrip / personsBelongToTrip /
// CROSS_TRIP_PERSON_MSG) liegt in @/lib/auth/cross-trip — geteilt mit
// lib/actions/prepayments.ts, damit beide Schreibpfade dieselbe Invariante
// erzwingen.

/**
 * Generisches deutsches Fallback für unbehandelte PostgREST-/Postgres-Fehler.
 * Der Original-Fehler wird in der Server-Konsole geloggt; die Crew sieht eine
 * neutrale Meldung statt englischer DB-Internals.
 */
function dbErrorMessage(error: { message: string } | null, fallback: string): string {
  if (error?.message) console.error("[bordkasse:db]", error.message);
  return fallback;
}

// Setzt `trips.changes_pending_since` nach der Abrechnung („Bilanz hat sich
// geändert"-Banner). Geteilter Helfer seit Slice 9, siehe
// lib/db/settlement-marker.ts — Fehler werden geloggt, bremsen die Action nicht.
const markPostSettlementChange = markBalancesMayHaveChanged;

/**
 * Hat sich an einer Buchung etwas geändert, das die **Bilanz** beeinflusst?
 *
 * Reine Umbenennung (`description`) oder Umkategorisierung (`category_id`)
 * verschieben keinen einzigen Cent zwischen Personen — dafür soll der
 * "Bilanz hat sich seit der Abrechnung geändert"-Banner NICHT erscheinen.
 * Beide Felder werden hier bewusst NICHT verglichen.
 */
function participantSignature(
  parts: { person_id: string; amount: number | null }[],
): string {
  return parts
    .map((p) => `${p.person_id}:${p.amount == null ? "" : round2(p.amount)}`)
    .sort()
    .join("|");
}

interface ExpenseBalanceFields {
  date: string;
  paid_by: string;
  amount: number;
  alcohol_amount: number;
  tip_amount: number;
  tip_distribution: string;
  split_type: string;
  tranche_id: string | null;
  /** Reise-Posten (0058) — eigener Topf wie die Tranche. */
  item_id: string | null;
  participants: { person_id: string; amount: number | null }[];
}

/**
 * Bilanz-relevant bei Ausgaben: Datum (steuert "An Bord"), Bezahler, Betrag,
 * Alkohol-/Trinkgeld-Anteil, Trinkgeld-Verteilung, Aufteilungsart,
 * Tranchen-Zuordnung (Pool ↔ Bordkasse),
 * Posten-Zuordnung und die Beteiligten samt Anteilen.
 */
function expenseBalanceChanged(before: ExpenseBalanceFields, after: ExpenseBalanceFields): boolean {
  return (
    before.date !== after.date ||
    before.paid_by !== after.paid_by ||
    round2(before.amount) !== round2(after.amount) ||
    round2(before.alcohol_amount) !== round2(after.alcohol_amount) ||
    round2(before.tip_amount) !== round2(after.tip_amount) ||
    before.tip_distribution !== after.tip_distribution ||
    before.split_type !== after.split_type ||
    (before.tranche_id ?? null) !== (after.tranche_id ?? null) ||
    (before.item_id ?? null) !== (after.item_id ?? null) ||
    participantSignature(before.participants) !== participantSignature(after.participants)
  );
}

interface CreditBalanceFields {
  amount: number;
  credit_from: string;
  credit_to: string | null;
  tranche_id: string | null;
  /** Reise-Posten (0058). */
  item_id: string | null;
}

/**
 * Bilanz-relevant bei Gutschriften: Betrag, Von/An und Tranchen-Zuordnung
 * bzw. Posten-Zuordnung.
 * Das Datum ist bei Gutschriften rein informativ (keine datumsabhängige
 * Aufteilung) und zählt daher NICHT.
 */
function creditBalanceChanged(before: CreditBalanceFields, after: CreditBalanceFields): boolean {
  return (
    round2(before.amount) !== round2(after.amount) ||
    before.credit_from !== after.credit_from ||
    (before.credit_to ?? null) !== (after.credit_to ?? null) ||
    (before.tranche_id ?? null) !== (after.tranche_id ?? null) ||
    (before.item_id ?? null) !== (after.item_id ?? null)
  );
}

/** Neue Beteiligten-Signatur einer Ausgabe aus den Formularwerten. */
function newExpenseParticipants(
  splitType: string,
  participantIds: string[],
  participantAmounts: { person_id: string; amount: number }[],
): { person_id: string; amount: number | null }[] {
  if (splitType === "individual") {
    return participantIds.map((id) => ({ person_id: id, amount: null }));
  }
  if (splitType === "per_person") {
    return participantAmounts
      .filter((p) => p.amount > 0)
      .map((p) => ({ person_id: p.person_id, amount: p.amount }));
  }
  return [];
}

// Fremdwährungs-Umrechnung (resolveExpenseCurrency / resolveCreditCurrency)
// liegt in @/lib/rates/resolve — pure Funktionen, unit-getestet. EUR bleibt
// die einzige Bilanz-Wahrheit; die Herkunft (original_*/exchange_rate/
// rate_source) wird dort abgeleitet, inkl. Bank-Override (rate_source='bank').

/** Zeitstempel der Bankkurs-Bestätigung: gesetzt, sobald der tatsächliche
 *  Bankbetrag nachgetragen wurde (rate_source='bank'), sonst null. */
function rateConfirmedAt(source: string | null): string | null {
  return source === "bank" ? new Date().toISOString() : null;
}

// ── Geteilte Bausteine für die drei Buchungs-Schreibpfade ────────────────
// createExpense/updateExpense/replayPendingTransaction (bzw. die Credit-
// Pendants) teilten vorher wortgleiche Blöcke. Hier einmal die gemeinsamen
// Teile; die pro Aufrufer UNTERSCHIEDLICHEN, sicherheitsrelevanten Felder
// (idempotency_key, tranche_id) bleiben BEWUSST am Call-Site explizit — so ist
// sofort sichtbar, dass der Replay-Pfad tranche_id NICHT übernimmt (S-1) und
// der Update-Pfad keinen idempotency_key trägt.

/** Roher Feld-Zugriff: FormData.get(key) bzw. formObject[key]. Zod preprocesst. */
type FieldGet = (key: string) => string | string[] | File | null | undefined;

/** Gemeinsame Ausgabe-Felder für ExpenseSchema (ohne idempotency_key/tranche_id). */
function expenseCommonInput(get: FieldGet, participantIds: string[]) {
  return {
    trip_id: get("trip_id"),
    date: get("date"),
    description: get("description"),
    category_id: get("category_id") || null,
    paid_by: get("paid_by"),
    amount: get("amount"),
    alcohol_amount: get("alcohol_amount") || 0,
    tip_amount: get("tip_amount") || 0,
    tip_distribution: get("tip_distribution") || "proportional",
    split_type: get("split_type"),
    participant_ids: participantIds,
    participant_amounts: get("participant_amounts"),
    original_currency: get("original_currency"),
    exchange_rate: get("exchange_rate"),
    rate_source: get("rate_source"),
    bank_eur_amount: get("bank_eur_amount"),
    bank_foreign_amount: get("bank_foreign_amount"),
  };
}

/** Gemeinsame Gutschrift-Felder für CreditSchema (ohne idempotency_key/tranche_id).
 *  `creditTo` ist bereits aufgelöst ("ALL" → null). */
function creditCommonInput(get: FieldGet, creditTo: string | null) {
  return {
    trip_id: get("trip_id"),
    date: get("date"),
    description: get("description") || "",
    amount: get("amount"),
    credit_from: get("credit_from"),
    credit_to: creditTo,
    original_currency: get("original_currency"),
    exchange_rate: get("exchange_rate"),
    rate_source: get("rate_source"),
    bank_eur_amount: get("bank_eur_amount"),
    bank_foreign_amount: get("bank_foreign_amount"),
  };
}

type ParticipantResult = { error: { message: string } | null } | null;

/** Schreibt die Beteiligten-Zeilen einer Ausgabe (individual → nur person_id,
 *  per_person → + amount/original_amount). Gibt das Insert-Ergebnis zurück
 *  (`null`, wenn kein Insert nötig). Identisch in create/update/replay. */
async function insertParticipants(
  supabase: ReturnType<typeof createAdminClient>,
  transactionId: string,
  splitType: string,
  participantIds: string[],
  perPerson: { person_id: string; amount: number; original_amount: number | null }[],
): Promise<ParticipantResult> {
  if (splitType === "individual" && participantIds.length > 0) {
    return await supabase
      .from("transaction_participants")
      .insert(participantIds.map((pid) => ({ transaction_id: transactionId, person_id: pid })));
  }
  if (splitType === "per_person" && perPerson.length > 0) {
    return await supabase.from("transaction_participants").insert(
      perPerson.map((p) => ({
        transaction_id: transactionId,
        person_id: p.person_id,
        amount: p.amount,
        original_amount: p.original_amount,
      })),
    );
  }
  return null;
}

/** „An Alle"-Gutschrift (credit_to = null) braucht ≥ 2 Crewmitglieder, sonst
 *  bliebe die Bilanz unausgeglichen. Nur die Prüfung — die (pro Aufrufer leicht
 *  unterschiedliche) Fehlermeldung bleibt am Call-Site. */
async function crewCountAtLeastTwo(
  supabase: ReturnType<typeof createAdminClient>,
  tripId: string,
): Promise<boolean> {
  const { count } = await supabase
    .from("trip_members")
    .select("*", { count: "exact", head: true })
    .eq("trip_id", tripId);
  return (count ?? 0) > 1;
}

export async function createExpense(_prev: TxState, formData: FormData): Promise<TxState> {
  const person = await getCurrentPerson();
  if (!person) return { status: "error", message: "Nicht angemeldet." };

  const participantIds = formData.getAll("participant_ids").map(String).filter(Boolean);

  const parsed = ExpenseSchema.safeParse({
    ...expenseCommonInput((k) => formData.get(k), participantIds),
    tranche_id: formData.get("tranche_id") || null,
    idempotency_key: formData.get("idempotency_key") || undefined,
  });
  if (!parsed.success) {
    return zodErrorState(parsed.error);
  }

  const { participant_ids, participant_amounts, idempotency_key, tranche_id: trancheId,
    original_currency, exchange_rate, rate_source, bank_eur_amount, bank_foreign_amount, ...txData } = parsed.data;

  // Fremdwährung → EUR umrechnen + Herkunft ableiten. Bei "Pro Person" wird der
  // Gesamtbetrag aus den Einzelbeträgen abgeleitet (Anzeige/DB konsistent),
  // Trinkgeld nur dort sinnvoll, sonst 0. EUR ist die Bilanz-Wahrheit.
  const cur = resolveExpenseCurrency({
    split_type: txData.split_type,
    amount: txData.amount,
    alcohol_amount: txData.alcohol_amount,
    tip_amount: txData.tip_amount,
    original_currency,
    exchange_rate,
    rate_source,
    bank_eur_amount,
    bank_foreign_amount,
    participant_amounts,
  });
  txData.amount = cur.amount;
  txData.alcohol_amount = cur.alcohol_amount;
  txData.tip_amount = cur.tip_amount;

  const memberCheck = await requireMember(txData.trip_id);
  if (!memberCheck.ok) return { status: "error", message: memberCheck.message };

  const supabase = createAdminClient();

  // Schreibschutz für archivierte Törns (Sanierungsplan D3) — NACH dem
  // Auth-Guard, VOR jeder Schreib-Operation.
  const archivedCheck = await assertTripNotArchived(supabase, txData.trip_id);
  if (!archivedCheck.ok) return { status: "error", message: archivedCheck.message };

  // Min-1-Cent-pro-Person-Check vor dem Insert.
  const minCheck = await checkMinShare(supabase, txData.trip_id, {
    amount: txData.amount,
    split_type: txData.split_type,
    participant_ids,
  });
  if (!minCheck.ok) return { status: "error", message: minCheck.message, field: minCheck.field };

  const dateCheck = await checkOnBoardDate(supabase, txData.trip_id, txData, trancheId ?? null);
  if (!dateCheck.ok) return { status: "error", message: dateCheck.message, field: dateCheck.field };

  if (!(await trancheBelongsToTrip(supabase, trancheId, txData.trip_id))) {
    return { status: "error", message: "Ungültige Tranche für diesen Törn." };
  }

  // Eine Tranche zuzuordnen ist Skipper/Admin/Vorstrecker vorbehalten — das
  // bloße `requireMember` oben genügt nur für gewöhnliche Bordkasse-Buchungen.
  // So kann kein normales Crewmitglied (das das UI-Feld gar nicht sieht) per
  // manipuliertem Request eine Ausgabe in den Anzahlungspool schieben.
  if (trancheId) {
    const trancheAuth = await requireSkipperAdminOrAdvancer(txData.trip_id);
    if (!trancheAuth.ok) return { status: "error", message: TRANCHE_AUTHZ_MSG };
  }

  if (
    !(await personsBelongToTrip(
      supabase,
      [txData.paid_by, ...participant_ids, ...participant_amounts.map((p) => p.person_id)],
      txData.trip_id,
    ))
  ) {
    return { status: "error", message: CROSS_TRIP_PERSON_MSG };
  }

  if (!(await categoryBelongsToTrip(supabase, txData.category_id, txData.trip_id))) {
    return { status: "error", message: CATEGORY_TRIP_MSG };
  }

  const { data: tx, error } = await supabase
    .from("transactions")
    .insert({
      ...txData,
      type: "expense",
      created_by: person.id,
      idempotency_key,
      tranche_id: trancheId ?? null,
      original_currency: cur.original_currency,
      original_amount: cur.original_amount,
      exchange_rate: cur.exchange_rate,
      rate_source: cur.rate_source,
      rate_confirmed_at: rateConfirmedAt(cur.rate_source),
    })
    .select("id")
    .single();

  if (error?.code === PG_UNIQUE_VIOLATION && idempotency_key) {
    // Retry des Clients — Buchung ist schon angelegt, wir leiten einfach weiter.
    revalidatePath(`/trips/${txData.trip_id}/transactions`);
    redirect(`/trips/${txData.trip_id}/transactions?toast=expense-created`);
  }
  if (error || !tx) {
    return { status: "error", message: dbErrorMessage(error, "Buchung konnte nicht angelegt werden. Bitte erneut versuchen.") };
  }

  const partRes = await insertParticipants(supabase, tx.id, txData.split_type, participant_ids, cur.perPerson);
  if (partRes?.error) {
    // Anteile konnten nicht geschrieben werden → die Buchung wäre falsch
    // aufgeteilt. Rollback der gerade erzeugten Buchung (gibt den
    // idempotency_key wieder frei → Retry erzeugt eine saubere Buchung)
    // statt stillem "Erfolg" mit fehlenden Anteilen.
    await supabase.from("transactions").delete().eq("id", tx.id);
    return {
      status: "error",
      message: dbErrorMessage(partRes.error, "Buchung konnte nicht vollständig gespeichert werden. Bitte erneut versuchen."),
    };
  }

  await logAudit(supabase, {
    table_name: "transactions",
    operation: "INSERT",
    record_id: tx.id,
    trip_id: txData.trip_id,
    actor_person_id: person.id,
    payload: { type: "expense", ...txData, participant_ids, participant_amounts },
  });

  await markPostSettlementChange(supabase, txData.trip_id);
  revalidatePath(`/trips/${txData.trip_id}/transactions`);
  revalidatePath(`/trips/${txData.trip_id}/balance`);
  revalidatePath(`/trips/${txData.trip_id}/debts`);
  redirect(`/trips/${txData.trip_id}/transactions?toast=expense-created`);
}

export async function createCredit(_prev: TxState, formData: FormData): Promise<TxState> {
  const person = await getCurrentPerson();
  if (!person) return { status: "error", message: "Nicht angemeldet." };

  const creditToRaw = formData.get("credit_to")?.toString() ?? "";
  const creditTo = creditToRaw === "ALL" ? null : creditToRaw;

  const parsed = CreditSchema.safeParse({
    ...creditCommonInput((k) => formData.get(k), creditTo),
    tranche_id: formData.get("tranche_id") || null,
    idempotency_key: formData.get("idempotency_key") || undefined,
  });
  if (!parsed.success) {
    return zodErrorState(parsed.error);
  }

  const skipperCheck = await requireSkipperOrAdmin(parsed.data.trip_id);
  if (!skipperCheck.ok) return { status: "error", message: skipperCheck.message };

  const supabase = createAdminClient();

  const archivedCheck = await assertTripNotArchived(supabase, parsed.data.trip_id);
  if (!archivedCheck.ok) return { status: "error", message: archivedCheck.message };

  // „An Alle" (credit_to IS NULL) braucht ≥ 2 Crewmitglieder, sonst kann
  // die Bilanz nicht ausgeglichen werden (creditFrom bekommt +amount, aber
  // niemand bekommt es gegengebucht).
  if (parsed.data.credit_to == null && !(await crewCountAtLeastTwo(supabase, parsed.data.trip_id))) {
    return {
      status: "error",
      message: '„An Alle"-Gutschriften brauchen mindestens 2 Crewmitglieder. Wähle, wer das Geld bekommt.',
      field: "credit_to",
    };
  }

  if (parsed.data.tranche_id && !parsed.data.credit_to) {
    return { status: "error", message: TRANCHE_CREDIT_DIRECT_MSG, field: "credit_to" };
  }
  if (!(await trancheBelongsToTrip(supabase, parsed.data.tranche_id, parsed.data.trip_id))) {
    return { status: "error", message: "Ungültige Tranche für diesen Törn." };
  }

  if (
    !(await personsBelongToTrip(
      supabase,
      [parsed.data.credit_from, parsed.data.credit_to],
      parsed.data.trip_id,
    ))
  ) {
    return { status: "error", message: CROSS_TRIP_PERSON_MSG };
  }

  const creditCur = resolveCreditCurrency({
    amount: parsed.data.amount,
    original_currency: parsed.data.original_currency,
    exchange_rate: parsed.data.exchange_rate,
    rate_source: parsed.data.rate_source,
    bank_eur_amount: parsed.data.bank_eur_amount,
    bank_foreign_amount: parsed.data.bank_foreign_amount,
  });

  const { data: tx, error } = await supabase
    .from("transactions")
    .insert({
      trip_id: parsed.data.trip_id,
      type: "credit",
      date: parsed.data.date,
      description: parsed.data.description || "Gutschrift",
      amount: creditCur.amount,
      credit_from: parsed.data.credit_from,
      credit_to: parsed.data.credit_to,
      credit_to_all: parsed.data.credit_to == null,
      tranche_id: parsed.data.tranche_id ?? null,
      created_by: person.id,
      idempotency_key: parsed.data.idempotency_key,
      original_currency: creditCur.original_currency,
      original_amount: creditCur.original_amount,
      exchange_rate: creditCur.exchange_rate,
      rate_source: creditCur.rate_source,
      rate_confirmed_at: rateConfirmedAt(creditCur.rate_source),
    })
    .select("id")
    .single();
  if (error?.code === PG_UNIQUE_VIOLATION && parsed.data.idempotency_key) {
    revalidatePath(`/trips/${parsed.data.trip_id}/transactions`);
    redirect(`/trips/${parsed.data.trip_id}/transactions?toast=credit-created`);
  }
  if (error || !tx) return { status: "error", message: dbErrorMessage(error, "Gutschrift konnte nicht angelegt werden. Bitte erneut versuchen.") };

  // Grill-Review-Fund (PR 7, Fund 4): description enthält bei Gutschriften
  // systematisch Namen im Klartext ("Crewwechsel: X übernimmt Anzahlung für
  // Y") — dieselbe Begründung, aus der Migration 0054 (D5) description beim
  // Purge nur bei Gutschriften nullt. Der Audit-Log-Eintrag trüge diesen
  // Klartext sonst bis zum Purge weiter (Monate/Jahre bei laufenden Törns).
  const { description: _creditDescription, ...creditAuditPayload } = parsed.data;
  await logAudit(supabase, {
    table_name: "transactions",
    operation: "INSERT",
    record_id: tx.id,
    trip_id: parsed.data.trip_id,
    actor_person_id: person.id,
    payload: { type: "credit", ...creditAuditPayload },
  });

  await markPostSettlementChange(supabase, parsed.data.trip_id);
  revalidatePath(`/trips/${parsed.data.trip_id}/transactions`);
  revalidatePath(`/trips/${parsed.data.trip_id}/balance`);
  revalidatePath(`/trips/${parsed.data.trip_id}/debts`);
  redirect(`/trips/${parsed.data.trip_id}/transactions?toast=credit-created`);
}

/**
 * Berechtigung zum Editieren / Löschen einer Transaktion: entweder Skipper
 * oder Admin des Trips, oder die Person, die die Buchung erstellt hat.
 *
 * Fund 12 (Sanierungsplan PR 3): der Ersteller-Zweig verlangt zusätzlich,
 * dass der Ersteller noch MITGLIED dieses Törns ist — wurde er zwischenzeitlich
 * entfernt (removeMember), soll das alte Ersteller-Recht nicht fortbestehen.
 * Bewusst NUR dieser Zweig: ein globaler `requireMember`-Aufruf für die ganze
 * Funktion wäre falsch, weil `requireMember` keinen Admin-Bypass kennt und
 * damit den Skipper-/Admin-Zweig unnötig einschränken würde.
 */
async function canEditTransaction(
  tripId: string,
  createdBy: string | null,
  currentPersonId: string,
): Promise<boolean> {
  if (createdBy && createdBy === currentPersonId) {
    const supabase = createAdminClient();
    const { data: member } = await supabase
      .from("trip_members")
      .select("person_id")
      .eq("trip_id", tripId)
      .eq("person_id", createdBy)
      .maybeSingle();
    if (member) return true;
  }
  const skipperCheck = await requireSkipperOrAdmin(tripId);
  if (skipperCheck.ok) return true;
  return await isAdmin();
}

export async function updateExpense(_prev: TxState, formData: FormData): Promise<TxState> {
  const person = await getCurrentPerson();
  if (!person) return { status: "error", message: "Nicht angemeldet." };

  const txIdParse = TransactionId.safeParse(formData.get("transaction_id"));
  if (!txIdParse.success) return { status: "error", message: "Ungültige Buchungs-ID." };
  const transactionId = txIdParse.data;

  const participantIds = formData.getAll("participant_ids").map(String).filter(Boolean);
  const parsed = ExpenseSchema.safeParse({
    ...expenseCommonInput((k) => formData.get(k), participantIds),
    // KEIN idempotency_key beim Edit (kein Doppel-Submit-Schutz nötig);
    // tranche_id nur, weil das Edit-Feld die Anzahlungspool-Zuordnung ändern darf.
    tranche_id: formData.get("tranche_id") || null,
  });
  if (!parsed.success) {
    return zodErrorState(parsed.error);
  }
  const { participant_ids, participant_amounts, idempotency_key: _ignored, tranche_id: trancheId,
    original_currency, exchange_rate, rate_source, bank_eur_amount, bank_foreign_amount, ...txData } = parsed.data;
  void _ignored;

  const cur = resolveExpenseCurrency({
    split_type: txData.split_type,
    amount: txData.amount,
    alcohol_amount: txData.alcohol_amount,
    tip_amount: txData.tip_amount,
    original_currency,
    exchange_rate,
    rate_source,
    bank_eur_amount,
    bank_foreign_amount,
    participant_amounts,
  });
  txData.amount = cur.amount;
  txData.alcohol_amount = cur.alcohol_amount;
  txData.tip_amount = cur.tip_amount;

  const supabase = createAdminClient();
  const { data: existing } = await supabase
    .from("transactions")
    .select(
      "created_by, type, trip_id, deleted_at, description, category_id, date, paid_by, amount, alcohol_amount, tip_amount, tip_distribution, split_type, tranche_id, item_id, original_currency, original_amount, exchange_rate, rate_source, rate_confirmed_at",
    )
    .eq("id", transactionId)
    .maybeSingle();
  if (!existing || existing.deleted_at) return { status: "error", message: "Buchung nicht gefunden." };
  if (existing.trip_id !== txData.trip_id) {
    return { status: "error", message: "Buchung gehört nicht zu diesem Törn." };
  }
  if (existing.type !== "expense") {
    return { status: "error", message: "Diese Buchung ist keine Ausgabe." };
  }

  // Beteiligte VOR dem Neuschreiben laden — für den Bilanz-Diff (s. u.) UND
  // als Snapshot für den Rollback (Fund S-4), falls das Neusetzen scheitert.
  const { data: existingParts } = await supabase
    .from("transaction_participants")
    .select("person_id, amount, original_amount")
    .eq("transaction_id", transactionId);
  if (!(await canEditTransaction(txData.trip_id, existing.created_by, person.id))) {
    return { status: "error", message: "Nur Skipper, Admin oder die Person, die gebucht hat, dürfen ändern." };
  }

  const archivedCheck = await assertTripNotArchived(supabase, txData.trip_id);
  if (!archivedCheck.ok) return { status: "error", message: archivedCheck.message };

  // Wurde eine Kaution-Buchung berührt? (alte oder neue Kategorie = "Kaution")
  // Dann nach dem Speichern den Skipper an die Abrechnung erinnern.
  const touchedKaution = await isKautionCategory(
    supabase,
    txData.trip_id,
    existing.category_id,
    txData.category_id,
  );

  // Min-1-Cent-pro-Person-Check vor dem Update.
  const minCheck = await checkMinShare(supabase, txData.trip_id, {
    amount: txData.amount,
    split_type: txData.split_type,
    participant_ids,
  });
  if (!minCheck.ok) return { status: "error", message: minCheck.message, field: minCheck.field };

  // Tranche-Zuordnung darf nur ändern, wer das Feld auch sieht
  // (Skipper/Admin/Vorstrecker). Andere Editoren — z.B. der Ersteller einer
  // gewöhnlichen Ausgabe — bekommen das Feld nicht gerendert; für sie bleibt
  // die bestehende Zuordnung unverändert, statt sie über das fehlende
  // Input-Feld (tranche_id = null) versehentlich aus dem Anzahlungspool zu
  // lösen. Der `tranche_field_present`-Marker unterscheidet „Feld da, bewusst
  // auf Keine gesetzt" von „Feld gar nicht angezeigt".
  const trancheFieldPresent = formData.get("tranche_field_present") === "1";
  let trancheToSave: string | null = existing.tranche_id ?? null;
  if (trancheFieldPresent && (trancheId ?? null) !== (existing.tranche_id ?? null)) {
    const trancheAuth = await requireSkipperAdminOrAdvancer(txData.trip_id);
    if (!trancheAuth.ok) return { status: "error", message: TRANCHE_AUTHZ_MSG };
    if (!(await trancheBelongsToTrip(supabase, trancheId, txData.trip_id))) {
      return { status: "error", message: "Ungültige Tranche für diesen Törn." };
    }
    trancheToSave = trancheId ?? null;
  }

  const dateCheck = await checkOnBoardDate(supabase, txData.trip_id, txData, trancheToSave);
  if (!dateCheck.ok) return { status: "error", message: dateCheck.message, field: dateCheck.field };

  if (
    !(await personsBelongToTrip(
      supabase,
      [txData.paid_by, ...participant_ids, ...participant_amounts.map((p) => p.person_id)],
      txData.trip_id,
    ))
  ) {
    return { status: "error", message: CROSS_TRIP_PERSON_MSG };
  }

  if (!(await categoryBelongsToTrip(supabase, txData.category_id, txData.trip_id))) {
    return { status: "error", message: CATEGORY_TRIP_MSG };
  }

  // Bilanz-Diff VOR dem Update (für den Posten-Schutz unten und den
  // Settlement-Banner am Ende). Reine Umbenennung/Umkategorisierung zählt
  // nicht.
  //
  // `item_id` ist im generischen Edit UNVERÄNDERLICH (PR4a): das Formular
  // schickt kein item_id, und dieser Pfad liest keins. Eine Posten-Ausgabe
  // muss `paid_by` = Empfänger und per_person-Anteile = Soll tragen, sonst
  // geht die Gesamtbilanz nach vollständiger Zahlung nicht auf 0 — das kann
  // nur recordItemProviderPayment garantieren (lib/actions/prepayment-items.ts).
  // Zuordnen/Lösen läuft deshalb ausschließlich über die Posten-Actions.
  const balanceChanged = expenseBalanceChanged(
    {
      date: existing.date,
      paid_by: existing.paid_by,
      amount: existing.amount,
      alcohol_amount: existing.alcohol_amount ?? 0,
      tip_amount: existing.tip_amount ?? 0,
      tip_distribution: existing.tip_distribution ?? "proportional",
      split_type: existing.split_type,
      tranche_id: existing.tranche_id,
      item_id: existing.item_id ?? null,
      participants: existingParts ?? [],
    },
    {
      date: txData.date,
      paid_by: txData.paid_by,
      amount: txData.amount,
      alcohol_amount: txData.alcohol_amount,
      tip_amount: txData.tip_amount,
      tip_distribution: txData.tip_distribution,
      split_type: txData.split_type,
      tranche_id: trancheToSave,
      item_id: existing.item_id ?? null,
      // EUR-Anteile (nicht die Fremdbeträge) vergleichen — sonst gälte eine
      // Fremdwährungs-Buchung immer als „geändert".
      participants: newExpenseParticipants(txData.split_type, participant_ids, cur.perPerson),
    },
  );

  if (existing.item_id) {
    // tx_pool_exclusive: Posten UND Tranche gleichzeitig verbietet die DB.
    if (trancheToSave) return { status: "error", message: POOL_EXCLUSIVE_MSG, field: "tranche_id" };
    // Bilanzrelevante Änderung an einer Anbieter-Zahlung würde die
    // per_person-Anteile vom Soll lösen. Das Datum ist bei per_person
    // bilanzneutral (keine datumsabhängige Aufteilung) und bleibt erlaubt.
    const relevantChange = expenseBalanceChanged(
      {
        date: "",
        paid_by: existing.paid_by,
        amount: existing.amount,
        alcohol_amount: existing.alcohol_amount ?? 0,
        tip_amount: existing.tip_amount ?? 0,
        tip_distribution: existing.tip_distribution ?? "proportional",
        split_type: existing.split_type,
        tranche_id: null,
        item_id: null,
        participants: existingParts ?? [],
      },
      {
        date: "",
        paid_by: txData.paid_by,
        amount: txData.amount,
        alcohol_amount: txData.alcohol_amount,
        tip_amount: txData.tip_amount,
        tip_distribution: txData.tip_distribution,
        split_type: txData.split_type,
        tranche_id: null,
        item_id: null,
        participants: newExpenseParticipants(txData.split_type, participant_ids, cur.perPerson),
      },
    );
    if (relevantChange) return { status: "error", message: ITEM_EXPENSE_LOCKED_MSG };
  }

  const { error } = await supabase
    .from("transactions")
    .update({
      date: txData.date,
      description: txData.description,
      category_id: txData.category_id,
      paid_by: txData.paid_by,
      amount: txData.amount,
      alcohol_amount: txData.alcohol_amount,
      tip_amount: txData.tip_amount,
      tip_distribution: txData.tip_distribution,
      split_type: txData.split_type,
      tranche_id: trancheToSave,
      original_currency: cur.original_currency,
      original_amount: cur.original_amount,
      exchange_rate: cur.exchange_rate,
      rate_source: cur.rate_source,
      rate_confirmed_at: rateConfirmedAt(cur.rate_source),
    })
    .eq("id", transactionId)
    .eq("trip_id", txData.trip_id);
  if (error) return { status: "error", message: poolErrorMessage(error, "Speichern fehlgeschlagen. Bitte erneut versuchen.") };

  // Rollback-Helfer (Fund S-4): stellt die Buchungszeile auf ihren Vorzustand
  // zurück. Es gibt über den Service-Role-Client keine echte Transaktion um
  // Row-Update + Participants-Rewrite; scheitert einer der Participants-
  // Schritte, hätte die Buchung sonst NEUEN Betrag/Split, aber falsche/keine
  // Anteile → Bilanz-Summe ≠ 0.
  const restoreRow = async () => {
    await supabase
      .from("transactions")
      .update({
        date: existing.date,
        description: existing.description,
        category_id: existing.category_id,
        paid_by: existing.paid_by,
        amount: existing.amount,
        alcohol_amount: existing.alcohol_amount,
        tip_amount: existing.tip_amount,
        tip_distribution: existing.tip_distribution,
        split_type: existing.split_type,
        tranche_id: existing.tranche_id,
        original_currency: existing.original_currency,
        original_amount: existing.original_amount,
        exchange_rate: existing.exchange_rate,
        rate_source: existing.rate_source,
        rate_confirmed_at: existing.rate_confirmed_at,
      })
      .eq("id", transactionId)
      .eq("trip_id", txData.trip_id);
  };

  // Participants neu setzen — bei Wechsel der Aufteilung müssen alte raus.
  const delRes = await supabase
    .from("transaction_participants")
    .delete()
    .eq("transaction_id", transactionId);
  if (delRes.error) {
    // Zeile war schon aktualisiert, Anteile aber noch unangetastet → nur die
    // Zeile zurückrollen, damit sie wieder zu den (unveränderten) Anteilen passt.
    await restoreRow();
    return {
      status: "error",
      message: dbErrorMessage(delRes.error, "Speichern fehlgeschlagen. Bitte erneut versuchen."),
    };
  }
  const partRes = await insertParticipants(supabase, transactionId, txData.split_type, participant_ids, cur.perPerson);
  if (partRes?.error) {
    // Anteile sind jetzt gelöscht und der Neu-Insert scheiterte → Zeile UND
    // alte Anteile wiederherstellen, damit die Buchung konsistent bleibt.
    await restoreRow();
    if (existingParts && existingParts.length > 0) {
      await supabase
        .from("transaction_participants")
        .insert(
          existingParts.map((p) => ({
            transaction_id: transactionId,
            person_id: p.person_id,
            amount: p.amount,
            original_amount: p.original_amount,
          })),
        );
    }
    return {
      status: "error",
      message: dbErrorMessage(partRes.error, "Speichern fehlgeschlagen — die Aufteilung konnte nicht aktualisiert werden. Bitte erneut versuchen."),
    };
  }

  await logAudit(supabase, {
    table_name: "transactions",
    operation: "UPDATE",
    record_id: transactionId,
    trip_id: txData.trip_id,
    actor_person_id: person.id,
    payload: { type: "expense", ...txData, participant_ids, participant_amounts },
  });

  // Banner nur, wenn sich tatsächlich die Bilanz ändert — reine Umbenennung
  // oder Umkategorisierung soll keine Update-Mail-Aufforderung auslösen
  // (balanceChanged wurde vor dem Update berechnet).
  if (balanceChanged) await markPostSettlementChange(supabase, txData.trip_id);
  revalidatePath(`/trips/${txData.trip_id}/transactions`);
  revalidatePath(`/trips/${txData.trip_id}/balance`);
  revalidatePath(`/trips/${txData.trip_id}/debts`);
  // Bei Kaution-Buchungs-Edit: zurück zur Trip-Übersicht mit Settlement-Hinweis,
  // damit der Skipper nicht vergisst die Abrechnung zu starten. Der toast-Param
  // sorgt dafür, dass die Erfolgs-Rückmeldung trotz Redirect nicht verloren geht.
  if (touchedKaution) {
    redirect(`/trips/${txData.trip_id}?check_settlement=1&toast=expense-updated`);
  }
  redirect(`/trips/${txData.trip_id}/transactions?toast=expense-updated`);
}

export type DeleteResult =
  | { ok: true; wasKaution: boolean; /** Über restoreTransaction rückgängig zu machen. */ restorable: boolean }
  | { ok: false; message: string };

/**
 * Prüft, ob eine der angegebenen category_ids zur "Kaution"-Default-Kategorie
 * gehört. Wir matchen am Kategorie-Namen (statt einer harten ID), weil jeder
 * Trip seine eigenen Kategorie-Rows hat. Custom-Namen mit "Kaution" zählen
 * auch (z. B. "Kautionsschaden"), um false-negatives bei umbenannten
 * Default-Kategorien zu vermeiden.
 */
async function isKautionCategory(
  supabase: ReturnType<typeof createAdminClient>,
  tripId: string,
  ...categoryIds: Array<string | null | undefined>
): Promise<boolean> {
  const ids = categoryIds.filter((id): id is string => !!id);
  if (ids.length === 0) return false;
  const { data } = await supabase
    .from("trip_categories")
    .select("name")
    .eq("trip_id", tripId)
    .in("id", ids);
  return (data ?? []).some((c) => /kaution/i.test(c.name ?? ""));
}

export async function updateCredit(_prev: TxState, formData: FormData): Promise<TxState> {
  const person = await getCurrentPerson();
  if (!person) return { status: "error", message: "Nicht angemeldet." };

  const txIdParse = TransactionId.safeParse(formData.get("transaction_id"));
  if (!txIdParse.success) return { status: "error", message: "Ungültige Buchungs-ID." };
  const transactionId = txIdParse.data;

  const creditToRaw = formData.get("credit_to")?.toString() ?? "";
  const creditTo = creditToRaw === "ALL" ? null : creditToRaw;

  const parsed = CreditSchema.safeParse({
    ...creditCommonInput((k) => formData.get(k), creditTo),
    // KEIN idempotency_key beim Edit; tranche_id änderbar (Pool-Zuordnung).
    tranche_id: formData.get("tranche_id") || null,
  });
  if (!parsed.success) {
    return zodErrorState(parsed.error);
  }

  const supabase = createAdminClient();
  const { data: existing } = await supabase
    .from("transactions")
    .select("created_by, type, trip_id, deleted_at, amount, credit_from, credit_to, tranche_id, item_id")
    .eq("id", transactionId)
    .maybeSingle();
  if (!existing || existing.deleted_at) return { status: "error", message: "Buchung nicht gefunden." };
  if (existing.trip_id !== parsed.data.trip_id) {
    return { status: "error", message: "Buchung gehört nicht zu diesem Törn." };
  }
  if (existing.type !== "credit") {
    return { status: "error", message: "Diese Buchung ist keine Gutschrift." };
  }

  // Gutschriften ändern ist — wie das Anlegen — Skipper/Admin-only, OHNE
  // Ersteller-Ausnahme (Fund 3, Code-Review 2026-08). Der Ersteller-Vorrang
  // aus canEditTransaction ist für Ausgaben gedacht; bei Gutschriften griff
  // er auch für submitSelfPayment (jedes Crewmitglied, created_by = es
  // selbst) — ein Crewmitglied konnte damit die eigene, bereits vom
  // Vorstrecker BESTÄTIGTE Anzahlungsmeldung nachträglich frei verändern
  // (Betrag, credit_from/credit_to inkl. „An Alle", tranche_id).
  const skipperCheck = await requireSkipperOrAdmin(parsed.data.trip_id);
  if (!skipperCheck.ok) {
    return { status: "error", message: "Nur Skipper oder Admin dürfen eine Gutschrift ändern." };
  }

  const archivedCheck = await assertTripNotArchived(supabase, parsed.data.trip_id);
  if (!archivedCheck.ok) return { status: "error", message: archivedCheck.message };

  // „An Alle"-Validierung wie bei createCredit
  if (parsed.data.credit_to == null && !(await crewCountAtLeastTwo(supabase, parsed.data.trip_id))) {
    return {
      status: "error",
      message: '„An Alle"-Gutschriften brauchen mindestens 2 Crewmitglieder. Wähle, wer das Geld bekommt.',
      field: "credit_to",
    };
  }

  // Tranche-Zuordnung darf nur ändern, wer das Feld auch sieht (Skipper/
  // Admin/Vorstrecker) — analog updateExpense. Der `tranche_field_present`-
  // Marker unterscheidet „Feld da, bewusst auf Keine gesetzt" von „Feld gar
  // nicht angezeigt" (z. B. Törn ohne Tranchen): im zweiten Fall bleibt die
  // bestehende Zuordnung unangetastet, statt sie über ein serverseitig
  // fehlendes tranche_id versehentlich aus dem Anzahlungspool zu lösen.
  const trancheFieldPresent = formData.get("tranche_field_present") === "1";
  let trancheToSave: string | null = existing.tranche_id ?? null;
  if (trancheFieldPresent && (parsed.data.tranche_id ?? null) !== (existing.tranche_id ?? null)) {
    const trancheAuth = await requireSkipperAdminOrAdvancer(parsed.data.trip_id);
    if (!trancheAuth.ok) return { status: "error", message: TRANCHE_AUTHZ_MSG };
    if (!(await trancheBelongsToTrip(supabase, parsed.data.tranche_id, parsed.data.trip_id))) {
      return { status: "error", message: "Ungültige Tranche für diesen Törn." };
    }
    trancheToSave = parsed.data.tranche_id ?? null;
  }
  if (trancheToSave && !parsed.data.credit_to) {
    return { status: "error", message: TRANCHE_CREDIT_DIRECT_MSG, field: "credit_to" };
  }

  if (
    !(await personsBelongToTrip(
      supabase,
      [parsed.data.credit_from, parsed.data.credit_to],
      parsed.data.trip_id,
    ))
  ) {
    return { status: "error", message: CROSS_TRIP_PERSON_MSG };
  }

  // Posten-Gutschrift (0058, PR4a): `item_id` bleibt im generischen Edit
  // UNVERÄNDERLICH (nicht aus dem Formular gelesen, siehe updateExpense) —
  // Betrag/Datum/Von dürfen sich ändern, aber die DB-Regeln des Postens
  // werden hier vorab geprüft, damit die Crew eine verständliche Meldung
  // statt eines generischen DB-Fehlers sieht.
  if (existing.item_id) {
    if (trancheToSave) return { status: "error", message: POOL_EXCLUSIVE_MSG, field: "tranche_id" };
    if (parsed.data.credit_to == null) {
      return { status: "error", message: ITEM_CREDIT_DIRECT_MSG, field: "credit_to" };
    }
    const { data: itemRow, error: itemErr } = await supabase
      .from("prepayment_items")
      .select("payee_person_id")
      .eq("id", existing.item_id)
      .eq("trip_id", parsed.data.trip_id)
      .maybeSingle();
    if (itemErr) return { status: "error", message: dbErrorMessage(itemErr, "Weitere Zahlung konnte nicht geladen werden.") };
    if (itemRow && parsed.data.credit_to !== itemRow.payee_person_id) {
      return { status: "error", message: ITEM_CREDIT_PAYEE_MSG, field: "credit_to" };
    }
  }

  const creditCur = resolveCreditCurrency({
    amount: parsed.data.amount,
    original_currency: parsed.data.original_currency,
    exchange_rate: parsed.data.exchange_rate,
    rate_source: parsed.data.rate_source,
    bank_eur_amount: parsed.data.bank_eur_amount,
    bank_foreign_amount: parsed.data.bank_foreign_amount,
  });

  // Materielle Änderung einer tranche-getaggten Gutschrift (vor ODER nach
  // dem Edit tranche-getaggt) entwertet eine bestehende Bestätigung — der
  // Vorstrecker hat einen ANDEREN Betrag/eine andere Zuordnung bestätigt.
  // Ohne Reset bliebe eine nachträglich hochgesetzte Anzahlung fälschlich
  // als „bestätigt" stehen.
  // Dasselbe gilt für Posten-Gutschriften (item_id, 0058): auch dort hat der
  // Empfänger einen konkreten Betrag bestätigt.
  const balanceChanged = creditBalanceChanged(
    {
      amount: existing.amount,
      credit_from: existing.credit_from,
      credit_to: existing.credit_to,
      tranche_id: existing.tranche_id,
      item_id: existing.item_id ?? null,
    },
    {
      amount: creditCur.amount,
      credit_from: parsed.data.credit_from,
      credit_to: parsed.data.credit_to,
      tranche_id: trancheToSave,
      item_id: existing.item_id ?? null,
    },
  );
  const resetConfirmation =
    balanceChanged && (existing.tranche_id != null || trancheToSave != null || existing.item_id != null);

  const { error } = await supabase
    .from("transactions")
    .update({
      date: parsed.data.date,
      description: parsed.data.description || "Gutschrift",
      amount: creditCur.amount,
      credit_from: parsed.data.credit_from,
      credit_to: parsed.data.credit_to,
      credit_to_all: parsed.data.credit_to == null,
      tranche_id: trancheToSave,
      original_currency: creditCur.original_currency,
      original_amount: creditCur.original_amount,
      exchange_rate: creditCur.exchange_rate,
      rate_source: creditCur.rate_source,
      rate_confirmed_at: rateConfirmedAt(creditCur.rate_source),
      ...(resetConfirmation ? { confirmed_at: null } : {}),
    })
    .eq("id", transactionId)
    .eq("trip_id", parsed.data.trip_id);
  if (error) return { status: "error", message: poolErrorMessage(error, "Speichern fehlgeschlagen. Bitte erneut versuchen.") };

  // Grill-Review-Fund (PR 7, Fund 4): description ausklammern, siehe
  // createCredit oben.
  const { description: _creditDescriptionUpd, ...creditAuditPayloadUpd } = parsed.data;
  await logAudit(supabase, {
    table_name: "transactions",
    operation: "UPDATE",
    record_id: transactionId,
    trip_id: parsed.data.trip_id,
    actor_person_id: person.id,
    payload: { type: "credit", ...creditAuditPayloadUpd },
  });

  // balanceChanged wurde bereits vor dem Update berechnet (für den
  // confirmed_at-Reset) — hier nur noch für den Settlement-Update-Banner
  // wiederverwendet (s. updateExpense): reine Umbenennung soll keine
  // Update-Mail-Aufforderung auslösen.
  if (balanceChanged) await markPostSettlementChange(supabase, parsed.data.trip_id);
  revalidatePath(`/trips/${parsed.data.trip_id}/transactions`);
  revalidatePath(`/trips/${parsed.data.trip_id}/balance`);
  revalidatePath(`/trips/${parsed.data.trip_id}/debts`);
  redirect(`/trips/${parsed.data.trip_id}/transactions?toast=credit-updated`);
}

/**
 * Soft-Delete: setzt deleted_at-Timestamp statt zu löschen. Bilanz, Schulden
 * und Listen filtern deleted_at IS NULL und behandeln den Eintrag als weg —
 * physisch bleibt er aber erhalten und ist über das Audit-Log nachvollziehbar.
 *
 * Liefert `wasKaution=true` zurück, wenn die gelöschte Buchung eine
 * Kaution-Kategorie hatte — der Client kann dann zur Trip-Übersicht
 * navigieren und den Skipper an die Abrechnung erinnern.
 */
export async function deleteTransaction(
  transactionId: string,
  tripId: string,
): Promise<DeleteResult> {
  // Fund 43 (Sanierungsplan PR 3, Grill-Review): `requireMember` sperrt einen
  // globalen Admin aus, der (noch) nicht Crew dieses Törns ist — laut
  // App-Konzept soll Admin aber überall Zugriff haben. Lockerung auf
  // "Mitglied des Trips ODER globaler Admin".
  let auth = await requireMember(tripId);
  if (!auth.ok) {
    if (await isAdmin()) {
      const person = await getCurrentPerson();
      if (person) auth = { ok: true, personId: person.id };
    }
  }
  if (!auth.ok) return { ok: false, message: auth.message };
  const supabase = createAdminClient();

  const archivedCheck = await assertTripNotArchived(supabase, tripId);
  if (!archivedCheck.ok) return { ok: false, message: archivedCheck.message };

  const { data: existing } = await supabase
    .from("transactions")
    .select("category_id, trip_id, created_by, type, item_id, tranche_id, credit_from, deleted_at")
    .eq("id", transactionId)
    .maybeSingle();
  // IDOR-Schutz: requireMember(tripId) prüft nur die Mitgliedschaft im
  // übergebenen Törn. Ohne diese Zugehörigkeits-Prüfung könnte ein Mitglied
  // von Törn A eine beliebige fremde transactionId (Törn B) löschen.
  if (!existing || existing.trip_id !== tripId || existing.deleted_at) {
    return { ok: false, message: "Diese Buchung gibt es nicht mehr. Bitte Seite neu laden." };
  }
  // Löschen darf nur, wer auch editieren darf: Ersteller, Skipper oder Admin.
  // Vorher reichte bloße Mitgliedschaft — die destruktive Aktion war damit
  // schwächer geschützt als das Editieren derselben Buchung (Fund S-2).
  //
  // Fund D (Sanierungsplan PR 9b): für GUTSCHRIFTEN gilt bewusst eine engere
  // Regel als für Ausgaben — OHNE Ersteller-Ausnahme, nur Skipper/Admin.
  // `updateCredit` (siehe dortiger Kommentar zu Fund 3, Code-Review 2026-08)
  // verweigert dem Ersteller absichtlich das Editieren einer Gutschrift,
  // weil sonst ein Crewmitglied seine EIGENE, vom Vorstrecker bereits
  // bestätigte Anzahlungsmeldung (submitSelfPayment, created_by = es selbst)
  // nachträglich frei verändern könnte. `canEditTransaction`s Ersteller-Zweig
  // ist für Ausgaben gedacht und griff bisher unverändert auch beim LÖSCHEN
  // von Gutschriften — Löschen ist dabei mindestens so sensibel wie Ändern
  // (die Buchung verschwindet aus Anzahlungspool/Matrix/Bilanz), aber sogar
  // NIEDRIGER geschützt gewesen als das von updateCredit verweigerte Editieren.
  const canDelete =
    existing.type === "credit"
      ? (await requireSkipperOrAdmin(tripId)).ok
      : await canEditTransaction(tripId, existing.created_by, auth.personId);
  if (!canDelete) {
    return { ok: false, message: "Du darfst diese Buchung nicht löschen." };
  }
  const wasKaution = await isKautionCategory(supabase, tripId, existing.category_id);
  const { error: delErr } = await supabase
    .from("transactions")
    .update({
      deleted_at: new Date().toISOString(),
      // Für restoreTransaction (0069): Topf zum Zeitpunkt des Löschens.
      deleted_pool: existing.item_id ? "item" : existing.tranche_id ? "tranche" : "bordkasse",
    })
    .eq("id", transactionId)
    .eq("trip_id", tripId);
  if (delErr) {
    return { ok: false, message: dbErrorMessage(delErr, "Löschen fehlgeschlagen. Bitte erneut versuchen.") };
  }
  await logAudit(supabase, {
    table_name: "transactions",
    operation: "DELETE",
    record_id: transactionId,
    trip_id: tripId,
    actor_person_id: auth.personId,
  });
  // Posten-Gutschrift gelöscht (PR5, Review): der Anteil der Person ist
  // wieder offen → ihren item_crew_3d-Dedup-Eintrag für diesen Posten räumen,
  // damit der Cron sie im Fenster erneut erinnert. Best effort.
  if (existing.type === "credit" && existing.item_id && existing.credit_from) {
    const { error: logErr } = await supabase
      .from("prepayment_item_reminder_log")
      .delete()
      .eq("trip_id", tripId)
      .eq("item_id", existing.item_id)
      .eq("person_id", existing.credit_from)
      .eq("reminder_type", "item_crew_3d");
    if (logErr) console.error("[bordkasse:db] item reminder_log cleanup:", logErr.message);
  }
  await markPostSettlementChange(supabase, tripId);
  revalidatePath(`/trips/${tripId}/transactions`);
  revalidatePath(`/trips/${tripId}/balance`);
  revalidatePath(`/trips/${tripId}/debts`);
  return {
    ok: true,
    wasKaution,
    // Dieselben Regeln wie in restoreTransaction, sonst liefe „Rückgängig" in
    // eine Fehlermeldung.
    restorable:
      !existing.item_id &&
      (!existing.tranche_id || (existing.type === "expense" && (await requireSkipperAdminOrAdvancer(tripId)).ok)),
  };
}

/**
 * Gelöschte Buchung zurückholen. Gleiche Rechte wie beim Löschen: Ausgaben
 * Ersteller/Skipper/Admin, Gutschriften Skipper/Admin.
 *
 * Nur Bordkasse-Buchungen und Anbieter-Überweisungen mit Rate. Einzahlungen zu
 * Anzahlung oder weiteren Zahlungen werden neu erfasst: an ihnen hängen
 * Selbstmeldung, vorstreckende Person und Soll, die sich inzwischen geändert
 * haben können. Weil sich seit dem Löschen auch Crew, Törndatum und Raten
 * ändern können, laufen dieselben Prüfungen wie beim Anlegen — sonst ginge die
 * Bilanz nicht mehr auf 0 auf.
 */
export async function restoreTransaction(
  transactionId: string,
  tripId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!TransactionId.safeParse(transactionId).success || !TransactionId.safeParse(tripId).success) {
    return { ok: false, message: "Ungültige Anfrage." };
  }
  let auth = await requireMember(tripId);
  if (!auth.ok && (await isAdmin())) {
    const person = await getCurrentPerson();
    if (person) auth = { ok: true, personId: person.id };
  }
  if (!auth.ok) return { ok: false, message: auth.message };
  const supabase = createAdminClient();

  const archivedCheck = await assertTripNotArchived(supabase, tripId);
  if (!archivedCheck.ok) return { ok: false, message: archivedCheck.message };

  const { data: tx, error: readErr } = await supabase
    .from("transactions")
    .select(
      "id, type, date, split_type, paid_by, credit_from, credit_to, credit_to_all, created_by, tranche_id, item_id, deleted_at, deleted_pool",
    )
    .eq("id", transactionId)
    .eq("trip_id", tripId)
    .maybeSingle();
  if (readErr) return { ok: false, message: dbErrorMessage(readErr, "Wiederherstellen fehlgeschlagen. Bitte erneut versuchen.") };
  if (!tx) return { ok: false, message: "Buchung nicht gefunden. Bitte Seite neu laden." };
  if (!tx.deleted_at) return { ok: true }; // Doppelklick / schon zurückgeholt

  const mayRestore =
    tx.type === "credit"
      ? (await requireSkipperOrAdmin(tripId)).ok
      : await canEditTransaction(tripId, tx.created_by, auth.personId);
  if (!mayRestore) return { ok: false, message: "Du darfst diese Buchung nicht wiederherstellen." };

  const again = "Bitte erfasse die Buchung neu.";
  const fromPool = tx.deleted_pool === "tranche" && tx.type === "expense";
  if (tx.item_id || (tx.deleted_pool !== "bordkasse" && !fromPool)) {
    return { ok: false, message: `Diese Buchung lässt sich nicht wiederherstellen. ${again}` };
  }
  if (fromPool) {
    if (!tx.tranche_id) {
      return { ok: false, message: `Die Anzahlungsrate dieser Buchung gibt es nicht mehr. ${again}` };
    }
    // Wie beim Zuordnen einer Rate (createExpense): nicht für jedes Crewmitglied.
    const poolAuth = await requireSkipperAdminOrAdvancer(tripId);
    if (!poolAuth.ok) return { ok: false, message: poolAuth.message };
  }

  const { data: parts, error: partErr } = await supabase
    .from("transaction_participants")
    .select("person_id")
    .eq("transaction_id", transactionId);
  if (partErr) return { ok: false, message: dbErrorMessage(partErr, "Wiederherstellen fehlgeschlagen. Bitte erneut versuchen.") };
  const participantIds = (parts ?? []).map((p) => p.person_id as string);

  const payer = tx.type === "expense" ? tx.paid_by : tx.credit_from;
  // Nach dem Zusammenführen zweier Personen möglich: von A an A.
  if (tx.type === "credit" && tx.credit_from && tx.credit_from === tx.credit_to) {
    return { ok: false, message: `Diese Gutschrift geht inzwischen an dieselbe Person. ${again}` };
  }
  const needsParticipants = tx.split_type === "individual" || tx.split_type === "per_person";
  const incomplete =
    !payer ||
    (tx.type === "credit" && !tx.credit_to && !tx.credit_to_all) ||
    (tx.type === "expense" && needsParticipants && participantIds.length === 0);
  if (
    incomplete ||
    !(await personsBelongToTrip(supabase, [tx.paid_by, tx.credit_from, tx.credit_to, ...participantIds], tripId))
  ) {
    return { ok: false, message: `Eine beteiligte Person ist nicht mehr dabei. ${again}` };
  }
  if (tx.type === "credit" && tx.credit_to_all && !(await crewCountAtLeastTwo(supabase, tripId))) {
    return { ok: false, message: "Eine Gutschrift „An Alle“ braucht mindestens zwei Personen." };
  }
  if (tx.type === "expense") {
    const onBoard = await checkOnBoardDate(supabase, tripId, { date: tx.date, split_type: tx.split_type }, tx.tranche_id);
    if (!onBoard.ok) {
      return { ok: false, message: `Am ${formatDate(tx.date)} ist inzwischen niemand mehr anwesend. ${again}` };
    }
  }

  // Der Filter wiederholt den gelesenen Stand: von zwei gleichzeitigen Klicks
  // schreibt nur einer, und eine inzwischen gelöschte Rate (FK setzt
  // tranche_id auf NULL) lässt die Überweisung nicht in die Bordkasse rutschen.
  let update = supabase
    .from("transactions")
    .update({ deleted_at: null, deleted_pool: null })
    .eq("id", transactionId)
    .eq("trip_id", tripId)
    .eq("deleted_pool", tx.deleted_pool)
    .not("deleted_at", "is", null);
  if (fromPool) update = update.eq("tranche_id", tx.tranche_id);
  const { data: restored, error } = await update.select("id");
  if (error) return { ok: false, message: dbErrorMessage(error, "Wiederherstellen fehlgeschlagen. Bitte erneut versuchen.") };
  if (!restored || restored.length === 0) {
    const { data: now } = await supabase
      .from("transactions").select("deleted_at").eq("id", transactionId).eq("trip_id", tripId).maybeSingle();
    if (now && !now.deleted_at) return { ok: true };
    return { ok: false, message: "Gerade wurde gleichzeitig etwas geändert. Bitte Seite neu laden." };
  }
  await logAudit(supabase, {
    table_name: "transactions",
    operation: "UPDATE",
    record_id: transactionId,
    trip_id: tripId,
    actor_person_id: auth.personId,
    payload: { restored: true },
  });
  await markPostSettlementChange(supabase, tripId);
  revalidatePath(`/trips/${tripId}`);
  revalidatePath(`/trips/${tripId}/transactions`);
  revalidatePath(`/trips/${tripId}/balance`);
  revalidatePath(`/trips/${tripId}/debts`);
  revalidatePath(`/trips/${tripId}/prepayments`);
  return { ok: true };
}

/**
 * Replay einer offline erfassten Buchung von der Outbox aus.
 * Macht KEINEN Redirect — wird vom Client-Sync ohne Navigation aufgerufen.
 * Idempotency-Key verhindert Duplikate, falls dieselbe Buchung schon
 * in einer anderen Session synchronisiert wurde — in dem Fall trägt die
 * Antwort zusätzlich `duplicate: true` (Fund 4, PR 5), damit der Sync-Layer
 * das von einem echten Neu-Insert unterscheiden kann; der Outbox-Eintrag wird
 * in BEIDEN Fällen entfernt (`ok: true`), nie als Dauerfehler stehen gelassen.
 */
export async function replayPendingTransaction(
  kind: "expense" | "credit",
  formObject: Record<string, string | string[]>,
): Promise<{ ok: true; duplicate?: boolean } | { ok: false; message: string }> {
  const person = await getCurrentPerson();
  if (!person) return { ok: false, message: "Nicht angemeldet." };

  const tripId = String(formObject.trip_id ?? "");
  if (!tripId) return { ok: false, message: "Ungültige Daten." };
  // Gutschriften nur Skipper/Admin, Ausgaben jeder Crew-Member.
  const authCheck = kind === "credit"
    ? await requireSkipperOrAdmin(tripId)
    : await requireMember(tripId);
  if (!authCheck.ok) return { ok: false, message: authCheck.message };

  const supabase = createAdminClient();

  // Ein Draft kann offline erfasst worden sein, während der Törn noch nicht
  // archiviert war, und erst beim Reconnect (deutlich später) synchronisiert
  // werden — der Törn kann inzwischen archiviert worden sein. Klare Meldung
  // statt stillem Erfolg, damit der Sync-Layer den Eintrag nicht kommentarlos
  // verschluckt.
  const archivedCheck = await assertTripNotArchived(supabase, tripId);
  if (!archivedCheck.ok) return { ok: false, message: archivedCheck.message };

  if (kind === "expense") {
    // Fund 1 (PR 5): aus der Outbox gelesenes `participant_ids` ist nicht
    // garantiert ein Array — ein aus einem gespeicherten Objekt gelesener
    // Einzelwert kann ein blanker String sein (anders als `FormData.getAll`,
    // das immer ein Array liefert). Normalisieren, statt blind zu casten.
    const rawParticipantIds = formObject.participant_ids;
    const participantIds = Array.isArray(rawParticipantIds)
      ? rawParticipantIds
      : rawParticipantIds
        ? [rawParticipantIds]
        : [];
    // KEIN tranche_id und KEIN item_id im Replay (S-1, PR4a): eine offline
    // erfasste Ausgabe darf weder in den Anzahlungspool noch in einen Posten
    // geschoben werden — die Auslassung ist hier bewusst. Eine Posten-Zahlung
    // wird online über die Posten-Actions gebucht.
    const parsed = ExpenseSchema.safeParse({
      ...expenseCommonInput((k) => formObject[k], participantIds),
      idempotency_key: formObject.idempotency_key || undefined,
    });
    if (!parsed.success) {
      return { ok: false, message: parsed.error.issues[0]?.message ?? "Ungültige Eingabe." };
    }
    const { participant_ids, participant_amounts, idempotency_key,
      original_currency, exchange_rate, rate_source, bank_eur_amount, bank_foreign_amount, ...txData } = parsed.data;

    const cur = resolveExpenseCurrency({
      split_type: txData.split_type,
      amount: txData.amount,
      alcohol_amount: txData.alcohol_amount,
      tip_amount: txData.tip_amount,
      original_currency,
      exchange_rate,
      rate_source,
      bank_eur_amount,
      bank_foreign_amount,
      participant_amounts,
    });
    txData.amount = cur.amount;
    txData.alcohol_amount = cur.alcohol_amount;
    txData.tip_amount = cur.tip_amount;

    // Dieselben Server-Guards wie in createExpense — der Replay-Pfad ist eine
    // exportierte Server-Action mit beliebigem JSON und darf nicht schwächer
    // validieren (Fund S-1). tranche_id wird hier bewusst NICHT geparst, daher
    // keine Anzahlungspool-Injektion möglich und kein Tranche-Authz nötig.
    const minCheck = await checkMinShare(supabase, txData.trip_id, {
      amount: txData.amount,
      split_type: txData.split_type,
      participant_ids,
    });
    if (!minCheck.ok) return { ok: false, message: minCheck.message };

    const dateCheck = await checkOnBoardDate(supabase, txData.trip_id, txData);
    if (!dateCheck.ok) return { ok: false, message: dateCheck.message };

    if (
      !(await personsBelongToTrip(
        supabase,
        [txData.paid_by, ...participant_ids, ...participant_amounts.map((p) => p.person_id)],
        txData.trip_id,
      ))
    ) {
      return { ok: false, message: CROSS_TRIP_PERSON_MSG };
    }

    if (!(await categoryBelongsToTrip(supabase, txData.category_id, txData.trip_id))) {
      return { ok: false, message: CATEGORY_TRIP_MSG };
    }

    const { data: tx, error } = await supabase
      .from("transactions")
      .insert({
        ...txData,
        type: "expense",
        created_by: person.id,
        idempotency_key,
        original_currency: cur.original_currency,
        original_amount: cur.original_amount,
        exchange_rate: cur.exchange_rate,
        rate_source: cur.rate_source,
        rate_confirmed_at: rateConfirmedAt(cur.rate_source),
      })
      .select("id")
      .single();
    if (error?.code === PG_UNIQUE_VIOLATION && idempotency_key) {
      revalidatePath(`/trips/${txData.trip_id}/transactions`);
      return { ok: true, duplicate: true };
    }
    if (error || !tx) {
      return { ok: false, message: dbErrorMessage(error, "Serverfehler") };
    }
    const partRes = await insertParticipants(supabase, tx.id, txData.split_type, participant_ids, cur.perPerson);
    if (partRes?.error) {
      // Rollback: Buchung löschen, damit der idempotency_key frei wird und der
      // nächste Replay einen sauberen Versuch macht. Sonst griffe oben der
      // Unique-Violation-Kurzschluss und die Anteile fehlten dauerhaft.
      await supabase.from("transactions").delete().eq("id", tx.id);
      return { ok: false, message: dbErrorMessage(partRes.error, "Aufteilung fehlgeschlagen") };
    }
    await logAudit(supabase, {
      table_name: "transactions",
      operation: "INSERT",
      record_id: tx.id,
      trip_id: txData.trip_id,
      actor_person_id: person.id,
      payload: { type: "expense", source: "outbox-replay", ...txData, participant_ids, participant_amounts },
    });
    await markPostSettlementChange(supabase, txData.trip_id);
    revalidatePath(`/trips/${txData.trip_id}/transactions`);
    revalidatePath(`/trips/${txData.trip_id}/balance`);
    revalidatePath(`/trips/${txData.trip_id}/debts`);
    return { ok: true };
  }

  // credit
  const creditToRaw = String(formObject.credit_to ?? "");
  // Fund 3 (PR 5): NUR das explizite Literal "ALL" bedeutet "An Alle" (→ null).
  // Ein leerer String heißt "nichts ausgewählt" und muss leer bleiben, damit
  // CreditSchema (requiredUuid().nullable()) ihn als ungültig ablehnt — sonst
  // würde ein vergessenes Empfänger-Feld beim Replay stillschweigend zu einer
  // "An Alle"-Gutschrift (gleiche Regel wie in createCredit/updateCredit).
  const creditTo = creditToRaw === "ALL" ? null : creditToRaw;
  // KEIN tranche_id / item_id im Replay (S-1, PR4a), wie beim Ausgabe-Zweig.
  const parsed = CreditSchema.safeParse({
    ...creditCommonInput((k) => formObject[k], creditTo),
    idempotency_key: formObject.idempotency_key || undefined,
  });
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Ungültige Eingabe." };
  }

  // „An Alle"-Validierung wie in createCredit (siehe oben).
  if (parsed.data.credit_to == null && !(await crewCountAtLeastTwo(supabase, parsed.data.trip_id))) {
    return {
      ok: false,
      message: '„An Alle"-Gutschriften brauchen mindestens 2 Crewmitglieder. Wähle, wer das Geld bekommt.',
    };
  }

  // Cross-Trip-Personen-Schutz wie in createCredit (Fund S-1).
  if (
    !(await personsBelongToTrip(
      supabase,
      [parsed.data.credit_from, parsed.data.credit_to],
      parsed.data.trip_id,
    ))
  ) {
    return { ok: false, message: CROSS_TRIP_PERSON_MSG };
  }

  const creditCur = resolveCreditCurrency({
    amount: parsed.data.amount,
    original_currency: parsed.data.original_currency,
    exchange_rate: parsed.data.exchange_rate,
    rate_source: parsed.data.rate_source,
    bank_eur_amount: parsed.data.bank_eur_amount,
    bank_foreign_amount: parsed.data.bank_foreign_amount,
  });
  const { data: tx, error } = await supabase
    .from("transactions")
    .insert({
      trip_id: parsed.data.trip_id,
      type: "credit",
      date: parsed.data.date,
      description: parsed.data.description || "Gutschrift",
      amount: creditCur.amount,
      credit_from: parsed.data.credit_from,
      credit_to: parsed.data.credit_to,
      credit_to_all: parsed.data.credit_to == null,
      created_by: person.id,
      idempotency_key: parsed.data.idempotency_key,
      original_currency: creditCur.original_currency,
      original_amount: creditCur.original_amount,
      exchange_rate: creditCur.exchange_rate,
      rate_source: creditCur.rate_source,
      rate_confirmed_at: rateConfirmedAt(creditCur.rate_source),
    })
    .select("id")
    .single();
  if (error?.code === PG_UNIQUE_VIOLATION && parsed.data.idempotency_key) {
    revalidatePath(`/trips/${parsed.data.trip_id}/transactions`);
    return { ok: true, duplicate: true };
  }
  if (error || !tx) return { ok: false, message: dbErrorMessage(error, "Serverfehler") };
  // Grill-Review-Fund (PR 7, Fund 4): description ausklammern, siehe
  // createCredit oben.
  const { description: _creditDescriptionReplay, ...creditAuditPayloadReplay } = parsed.data;
  await logAudit(supabase, {
    table_name: "transactions",
    operation: "INSERT",
    record_id: tx.id,
    trip_id: parsed.data.trip_id,
    actor_person_id: person.id,
    payload: { type: "credit", source: "outbox-replay", ...creditAuditPayloadReplay },
  });
  await markPostSettlementChange(supabase, parsed.data.trip_id);
  revalidatePath(`/trips/${parsed.data.trip_id}/transactions`);
  revalidatePath(`/trips/${parsed.data.trip_id}/balance`);
  revalidatePath(`/trips/${parsed.data.trip_id}/debts`);
  return { ok: true };
}
