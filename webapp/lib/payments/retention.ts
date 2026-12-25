import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { openDebts } from "./release";

type Admin = ReturnType<typeof createAdminClient>;

const HOUR = 3_600_000;
/** Karenz nach dem letzten Häkchen: für Fehlklicks und „erst abhaken, dann überweisen". */
export const PAID_GRACE_HOURS = 48;
/** Spätestens dann, auch wenn jemand nie zahlt. Neu freigeben geht jederzeit. */
export const MAX_DAYS = 90;

/**
 * Löscht Zahlungsdaten, die niemand mehr braucht: alle haben gezahlt (nach der
 * Karenz) oder die Höchstdauer ist um. Täglich aus dem Purge-Cron. Wirft nie;
 * ein Fehler zählt und wird morgen erneut versucht.
 *
 * Gleich mit weg sind sie außerdem, wenn die Person sie selbst löscht, den Törn
 * verlässt, ihr Konto löscht oder der Törn gelöscht wird (FKs in 0069).
 */
export async function cleanupPaymentDetails(
  supabase: Admin,
  nowMs: number = Date.now(),
): Promise<{ deleted: number; failed: number }> {
  const result = { deleted: 0, failed: 0 };
  let rows: { trip_id: string; person_id: string; updated_at: string }[];
  try {
    const { data, error } = await supabase.from("trip_payment_details").select("trip_id, person_id, updated_at");
    if (error) throw new Error(error.message);
    rows = (data ?? []) as typeof rows;
  } catch (e) {
    console.error("[bordkasse:payment] Aufräumen:", e instanceof Error ? e.message : "unbekannt");
    return { deleted: 0, failed: 1 };
  }

  for (const row of rows) {
    try {
      if (nowMs - Date.parse(row.updated_at) < MAX_DAYS * 24 * HOUR && (await stillNeeded(supabase, row, nowMs))) continue;
      const { data, error } = await supabase
        .from("trip_payment_details")
        .delete()
        .eq("trip_id", row.trip_id)
        .eq("person_id", row.person_id)
        // Inzwischen neu freigegeben? Dann nicht anfassen.
        .eq("updated_at", row.updated_at)
        .select("person_id");
      if (error) throw new Error(error.message);
      result.deleted += data?.length ?? 0;
    } catch (e) {
      console.error("[bordkasse:payment] Aufräumen:", e instanceof Error ? e.message : "unbekannt");
      result.failed += 1;
    }
  }
  return result;
}

async function stillNeeded(
  supabase: Admin,
  row: { trip_id: string; person_id: string },
  nowMs: number,
): Promise<boolean> {
  if ((await openDebts(supabase, row.trip_id)).some((d) => d.to_person_id === row.person_id)) return true;
  const { data, error } = await supabase
    .from("settled_debts")
    .select("settled_at")
    .eq("trip_id", row.trip_id)
    .eq("to_person_id", row.person_id)
    .eq("applies", true);
  if (error) throw new Error(error.message);
  return (data ?? []).some((s) => nowMs - Date.parse(s.settled_at as string) < PAID_GRACE_HOURS * HOUR);
}
