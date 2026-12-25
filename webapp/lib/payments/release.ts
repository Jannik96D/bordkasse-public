import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { PaymentDetails } from "./details";
import { openPaymentDetails } from "./seal";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Zahlungsdaten gehören zu EINEM Törn und tragen die Liste der Personen, für
 * die ihre Besitzerin sie freigegeben hat.
 *
 * Feste Vorgabe: sehen darf sie nur die Person selbst und wer ihr Geld schicken
 * muss. Eine Schuld allein genügt deshalb nicht: jedes Crewmitglied könnte sich
 * mit einer erfundenen Ausgabe eine anlegen. Erst die Freigabe mit Namen durch
 * die Besitzerin öffnet die Daten, und nur solange die Schuld besteht oder
 * gerade abgehakt wurde. Skipper und Admin haben keinen Sonderweg.
 */

export interface Debt {
  from_person_id: string;
  to_person_id: string;
  from_name: string;
  amount: number;
}

/** Offene Überweisungen eines Törns; wirft bei Lesefehlern. */
export async function openDebts(supabase: Admin, tripId: string): Promise<Debt[]> {
  const { data, error } = await supabase.rpc("simplify_debts", { p_trip_id: tripId });
  if (error) throw new Error(error.message);
  return ((data ?? []) as Debt[]).map((d) => ({ ...d, amount: Number(d.amount) }));
}

/** So lange nach dem eigenen Häkchen bleiben die Daten sichtbar („erst abhaken, dann überweisen"). */
export const PAID_VISIBLE_HOURS = 48;
export const paidRecently = (settledAt: string, nowMs: number) =>
  nowMs - Date.parse(settledAt) < PAID_VISIBLE_HOURS * 3_600_000;

/** Für die Schuldenseite: nur WER freigegeben hat, nie den Inhalt. */
export async function releaseState(
  supabase: Admin,
  tripId: string,
  personId: string,
): Promise<{ releasedToMe: Set<string>; myPayerIds: string[] | null }> {
  const none = { releasedToMe: new Set<string>(), myPayerIds: null };
  try {
    const { data, error } = await supabase
      .from("trip_payment_details")
      .select("person_id, payer_ids")
      .eq("trip_id", tripId)
      .eq("purpose", "settlement");
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as { person_id: string; payer_ids: string[] }[];
    return {
      releasedToMe: new Set(rows.filter((r) => r.payer_ids.includes(personId)).map((r) => r.person_id)),
      myPayerIds: rows.find((r) => r.person_id === personId)?.payer_ids ?? null,
    };
  } catch (e) {
    // Beiwerk: die Schuldenseite funktioniert auch ohne.
    console.error("[bordkasse:payment]", e instanceof Error ? e.message : "nicht lesbar");
    return none;
  }
}

/**
 * Die Zahlungsdaten von `ownerId` für `viewerId`, samt Betrag. null, wenn nicht
 * freigegeben oder keine Zahlung (mehr) zwischen den beiden besteht. Wirft bei
 * Lesefehlern.
 */
export async function paymentFor(
  supabase: Admin,
  args: { tripId: string; ownerId: string; viewerId: string },
  nowMs: number = Date.now(),
): Promise<{ details: PaymentDetails; amount: number } | null> {
  const { tripId, ownerId, viewerId } = args;
  const { data: row, error } = await supabase
    .from("trip_payment_details")
    .select("payer_ids, sealed")
    .eq("trip_id", tripId)
    .eq("person_id", ownerId)
    .eq("purpose", "settlement")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!row || !(row.payer_ids as string[]).includes(viewerId)) return null;

  let amount = (await openDebts(supabase, tripId))
    .filter((d) => d.from_person_id === viewerId && d.to_person_id === ownerId)
    .reduce((s, d) => s + d.amount, 0);
  if (amount <= 0) {
    // Gerade abgehakt, aber vielleicht noch nicht überwiesen. Danach hat die
    // Person nichts mehr zu zahlen und sieht auch nichts mehr.
    const { data: paid, error: paidErr } = await supabase
      .from("settled_debts")
      .select("amount, settled_at")
      .eq("trip_id", tripId)
      .eq("from_person_id", viewerId)
      .eq("to_person_id", ownerId)
      .eq("applies", true);
    if (paidErr) throw new Error(paidErr.message);
    amount = (paid ?? [])
      .filter((p) => paidRecently(p.settled_at as string, nowMs))
      .reduce((s, p) => s + Number(p.amount), 0);
  }
  if (amount <= 0) return null;

  const details = openPaymentDetails(`${tripId}:${ownerId}`, row.sealed as string);
  if (!details) {
    console.error("[bordkasse:payment] Zahlungsdaten nicht entschlüsselbar (Schlüssel gewechselt?)");
    return null;
  }
  return { details, amount: Math.round(amount * 100) / 100 };
}
