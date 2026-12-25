import { readClient } from "@/lib/supabase/read-client";

export interface SettledPayment {
  id: string;
  from_person_id: string;
  to_person_id: string;
  amount: number;
  settled_at: string;
}

/**
 * Abgehakte Zahlungen eines Törns. Sie zählen in Bilanz und Schuldenplan als
 * echte Zahlung (Migration 0068) — `simplify_debts` liefert nur noch den Rest.
 */
export async function getSettledPayments(tripId: string): Promise<SettledPayment[]> {
  const supabase = await readClient();
  const { data, error } = await supabase
    .from("settled_debts")
    .select("id, from_person_id, to_person_id, amount, settled_at")
    .eq("trip_id", tripId)
    .eq("applies", true)
    .order("settled_at");

  // Fail-loud: ein stilles [] sähe aus, als wäre nie etwas bezahlt worden.
  if (error) throw new Error(`Abgehakte Zahlungen konnten nicht geladen werden: ${error.message}`);

  return (data ?? []).map((r) => ({ ...r, amount: Number(r.amount) }));
}
