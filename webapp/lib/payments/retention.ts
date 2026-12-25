import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Zahlungsdaten werden nur gebraucht, bis nach der Abrechnung alle gezahlt
 * haben. Danach löscht die App sie von selbst:
 *   • sofort, wenn das letzte offene Häkchen an die Person gesetzt wird
 *     (deleteSettledPaymentDetails, aus toggleDebtSettled),
 *   • täglich im Purge-Cron für alles andere (cleanupPaymentDetails).
 */

const DAY = 86_400_000;
/** Ohne passenden Törn bleiben neu eingetragene Daten höchstens so lange. */
const UNUSED_DAYS = 7;
/** Nicht abgerechnete Törns zählen nur so lange nach Törnende als Grund zum Aufheben. */
const UNSETTLED_TRIP_DAYS = 60;

interface TripRow {
  id: string;
  end_date: string;
  settlement_announced_at: string | null;
}

async function activeTrips(supabase: Admin, personId: string): Promise<TripRow[]> {
  const { data: rows, error } = await supabase.from("trip_members").select("trip_id").eq("person_id", personId);
  if (error) throw new Error(error.message);
  const ids = (rows ?? []).map((r) => r.trip_id as string);
  if (ids.length === 0) return [];
  const { data: trips, error: tripErr } = await supabase
    .from("trips")
    .select("id, end_date, settlement_announced_at")
    .in("id", ids)
    .is("retention_purged_at", null);
  if (tripErr) throw new Error(tripErr.message);
  return (trips ?? []) as TripRow[];
}

/** Bekommt die Person in einem abgerechneten Törn noch Geld? */
async function stillGetsMoney(supabase: Admin, personId: string, trips: TripRow[]): Promise<boolean> {
  for (const t of trips) {
    if (!t.settlement_announced_at) continue;
    const { data, error } = await supabase.rpc("simplify_debts", { p_trip_id: t.id });
    if (error) throw new Error(error.message);
    if (((data ?? []) as { to_person_id: string }[]).some((d) => d.to_person_id === personId)) return true;
  }
  return false;
}

async function remove(supabase: Admin, personId: string, updatedAt?: string): Promise<boolean> {
  let q = supabase.from("person_payment_details").delete().eq("person_id", personId);
  // Zwischen Prüfung und Löschen neu gespeichert? Dann nicht anfassen.
  if (updatedAt) q = q.eq("updated_at", updatedAt);
  const { error } = await q;
  if (error) throw new Error(error.message);
  return true;
}

/** Nach einem Bezahlt-Häkchen: hat die Person alles bekommen, sind ihre Daten weg. Wirft nie. */
export async function deleteSettledPaymentDetails(supabase: Admin, personId: string): Promise<void> {
  try {
    if (await stillGetsMoney(supabase, personId, await activeTrips(supabase, personId))) return;
    await remove(supabase, personId);
  } catch (e) {
    // Der Purge-Cron holt es nachts nach.
    console.error("[bordkasse:payment] Löschen nach Zahlung:", e instanceof Error ? e.message : "unbekannt");
  }
}

/** Täglicher Lauf. Wirft nie; ein Fehler zählt und wird morgen erneut versucht. */
export async function cleanupPaymentDetails(
  supabase: Admin,
  nowMs: number = Date.now(),
): Promise<{ deleted: number; failed: number }> {
  const result = { deleted: 0, failed: 0 };
  let rows: { person_id: string; updated_at: string }[];
  try {
    const { data, error } = await supabase.from("person_payment_details").select("person_id, updated_at");
    if (error) throw new Error(error.message);
    rows = (data ?? []) as typeof rows;
  } catch (e) {
    console.error("[bordkasse:payment] Aufräumen:", e instanceof Error ? e.message : "unbekannt");
    return { deleted: 0, failed: 1 };
  }

  for (const row of rows) {
    try {
      const trips = await activeTrips(supabase, row.person_id);
      if (await stillGetsMoney(supabase, row.person_id, trips)) continue;
      const updated = Date.parse(row.updated_at);
      const usedInSettlement = trips.some(
        (t) => t.settlement_announced_at && Date.parse(t.settlement_announced_at) >= updated,
      );
      if (!usedInSettlement) {
        const waitingForSettlement = trips.some(
          (t) => !t.settlement_announced_at && Date.parse(`${t.end_date}T00:00:00Z`) >= nowMs - UNSETTLED_TRIP_DAYS * DAY,
        );
        if (waitingForSettlement || nowMs - updated < UNUSED_DAYS * DAY) continue;
      }
      await remove(supabase, row.person_id, row.updated_at);
      result.deleted += 1;
    } catch (e) {
      console.error("[bordkasse:payment] Aufräumen:", e instanceof Error ? e.message : "unbekannt");
      result.failed += 1;
    }
  }
  return result;
}
