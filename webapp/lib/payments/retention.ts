import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { prepaymentDues, prepaymentExpired } from "./prepayment";
import { openDebts } from "./release";

type Admin = ReturnType<typeof createAdminClient>;

const HOUR = 3_600_000;
/**
 * So lange muss durchgehend „niemand schuldet mir mehr etwas" gelten. Sonst
 * könnte schon eine kurzzeitig falsche Buchung oder ein Fehlklick die Daten
 * kosten. 47 statt 48 Stunden, weil der tägliche Lauf nie sekundengenau startet.
 */
export const IDLE_HOURS = 47;
/** Spätestens dann, auch wenn jemand nie zahlt. Neu freigeben geht jederzeit. */
export const MAX_DAYS = 90;

interface Row {
  trip_id: string;
  person_id: string;
  purpose: "settlement" | "prepayment";
  updated_at: string;
  idle_since: string | null;
}

/**
 * Löscht Zahlungsdaten, die niemand mehr braucht. Täglich aus dem Purge-Cron:
 * der erste Lauf ohne offene Schuld merkt sich den Zeitpunkt (`idle_since`),
 * ein späterer löscht; wird dazwischen wieder etwas offen, beginnt es von vorn.
 * Wirft nie; ein Fehler zählt und wird morgen erneut versucht.
 *
 * Gleich mit weg sind sie außerdem, wenn die Person sie selbst löscht, den Törn
 * verlässt, ihr Konto löscht oder der Törn gelöscht wird (FKs in 0069).
 */
export async function cleanupPaymentDetails(
  supabase: Admin,
  nowMs: number = Date.now(),
): Promise<{ deleted: number; failed: number }> {
  const result = { deleted: 0, failed: 0 };
  let rows: Row[];
  try {
    const { data, error } = await supabase
      .from("trip_payment_details")
      .select("trip_id, person_id, purpose, updated_at, idle_since");
    if (error) throw new Error(error.message);
    rows = (data ?? []) as Row[];
  } catch (e) {
    console.error("[bordkasse:payment] Aufräumen:", e instanceof Error ? e.message : "unbekannt");
    return { deleted: 0, failed: 1 };
  }

  for (const row of rows) {
    try {
      if (await isDue(supabase, row, nowMs)) result.deleted += await remove(supabase, row);
    } catch (e) {
      console.error("[bordkasse:payment] Aufräumen:", e instanceof Error ? e.message : "unbekannt");
      result.failed += 1;
    }
  }
  return result;
}

async function isDue(supabase: Admin, row: Row, nowMs: number): Promise<boolean> {
  let open: boolean;
  if (row.purpose === "prepayment") {
    const all = await prepaymentDues(supabase, row.trip_id);
    if (!all) return true;
    if (prepaymentExpired(all.endDate, nowMs)) return true;
    // Bis zur Abrechnung behalten, auch wenn alle Anteile da sind: dann sieht sie
    // niemand mehr, aber das Freigabeformular füllt sich danach von selbst aus.
    open =
      !all.settled ||
      all.dues.some((d) => d.to === row.person_id) ||
      (await openDebts(supabase, row.trip_id)).some((d) => d.to_person_id === row.person_id);
  } else {
    if (nowMs - Date.parse(row.updated_at) >= MAX_DAYS * 24 * HOUR) return true;
    open = (await openDebts(supabase, row.trip_id)).some((d) => d.to_person_id === row.person_id);
  }
  if (!open && row.idle_since) return nowMs - Date.parse(row.idle_since) >= IDLE_HOURS * HOUR;
  const idle_since = open ? null : new Date(nowMs).toISOString();
  if (idle_since !== row.idle_since) {
    const { error } = await supabase
      .from("trip_payment_details")
      .update({ idle_since })
      .eq("trip_id", row.trip_id)
      .eq("person_id", row.person_id)
      .eq("purpose", row.purpose)
      .eq("updated_at", row.updated_at);
    if (error) throw new Error(error.message);
  }
  return false;
}

async function remove(supabase: Admin, row: Row): Promise<number> {
  const { data, error } = await supabase
    .from("trip_payment_details")
    .delete()
    .eq("trip_id", row.trip_id)
    .eq("person_id", row.person_id)
    .eq("purpose", row.purpose)
    // Inzwischen neu freigegeben? Dann nicht anfassen.
    .eq("updated_at", row.updated_at)
    .select("person_id");
  if (error) throw new Error(error.message);
  return data?.length ?? 0;
}
