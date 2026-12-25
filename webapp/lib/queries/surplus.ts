import { readClient } from "@/lib/supabase/read-client";

export interface Surplus {
  person_id: string;
  advancer_id: string;
  amount: number;
  /** NULL = Anzahlungsplan, sonst die weitere Zahlung. */
  item_id: string | null;
}

/** Mehrbeträge, die in die Bordkasse übernommen werden (View `v_surplus`, 0068). */
export async function getSurpluses(tripId: string): Promise<Surplus[]> {
  const supabase = await readClient();
  const { data, error } = await supabase
    .from("v_surplus")
    .select("person_id, advancer_id, amount, item_id")
    .eq("trip_id", tripId);
  if (error) throw new Error(`Mehrbeträge konnten nicht geladen werden: ${error.message}`);
  return (data ?? []).map((r) => ({ ...r, amount: Number(r.amount) }));
}
