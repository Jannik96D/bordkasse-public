import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { calculateObligations } from "@/lib/calc/prepayment-shares";
import { calculateItemObligations } from "@/lib/calc/prepayment-item-shares";
import { daysBetween } from "@/lib/utils";

type Admin = ReturnType<typeof createAdminClient>;

export interface JoinChoice {
  /** null = nach der Anzahlung wurde nicht gefragt (kein Plan). */
  plan: boolean | null;
  itemIds: string[];
}

/**
 * Nimmt eine neu hinzugefügte Person in die ausgewählten Zahlungen auf.
 * Verteilt wird auf die bisherigen Anteilsinhaber plus diese Person (Upsert,
 * nichts wird gelöscht). Liefert Hinweise, wo das nicht automatisch geht.
 */
export async function applyJoinChoice(
  supabase: Admin,
  tripId: string,
  personId: string,
  choice: JoinChoice,
): Promise<string[]> {
  const hints: string[] = [];
  const failed = "Nicht alle Zahlungen konnten angepasst werden. Bitte in den Anzahlungen prüfen.";

  if (choice.plan !== null) {
    const { error: flagErr } = await supabase
      .from("trip_members")
      .update({ in_prepayment: choice.plan })
      .eq("trip_id", tripId)
      .eq("person_id", personId);
    if (flagErr) {
      console.error("[bordkasse:db] join flag:", flagErr.message);
      return [failed];
    }
  }
  if (!choice.plan && choice.itemIds.length === 0) return hints;

  const [tripRes, membersRes] = await Promise.all([
    supabase.from("trips").select("start_date, end_date").eq("id", tripId).maybeSingle(),
    supabase.from("trip_members").select("person_id, on_board_from, on_board_to").eq("trip_id", tripId),
  ]);
  const trip = tripRes.data;
  if (tripRes.error || membersRes.error || !trip) return [failed];
  const crew = (membersRes.data ?? []).map((m) => ({
    personId: m.person_id as string,
    days: daysBetween(m.on_board_from ?? trip.start_date, m.on_board_to ?? trip.end_date),
  }));
  const withNew = (holders: string[]) => {
    const ids = new Set([...holders, personId]);
    return crew.filter((m) => ids.has(m.personId));
  };

  if (choice.plan) {
    const [planRes, oblRes] = await Promise.all([
      supabase.from("prepayment_plan").select("split_method, total_amount").eq("trip_id", tripId).maybeSingle(),
      supabase.from("prepayment_obligations").select("person_id, total_amount").eq("trip_id", tripId),
    ]);
    const plan = planRes.data;
    if (planRes.error || oblRes.error) hints.push(failed);
    else if (plan?.split_method === "gleichmaessig" || plan?.split_method === "zeitanteilig") {
      const holders = (oblRes.data ?? []).filter((o) => Number(o.total_amount) > 0).map((o) => o.person_id as string);
      const shares = calculateObligations(plan.split_method, Number(plan.total_amount), withNew(holders));
      const { error } = await supabase.from("prepayment_obligations").upsert(
        shares.map((s) => ({ trip_id: tripId, person_id: s.personId, total_amount: s.totalAmount, cabin_type_id: null })),
        { onConflict: "trip_id,person_id" },
      );
      if (error) hints.push(failed);
      else {
        const { error: markErr } = await supabase.rpc("mark_post_settlement_change", { p_trip_id: tripId });
        if (markErr) console.error("[bordkasse:db] join mark:", markErr.message);
      }
    } else if (plan) {
      hints.push("Den Betrag für die Anzahlung bitte im Anzahlungsplan eintragen.");
    }
  }

  for (const itemId of choice.itemIds) {
    const [itemRes, oblRes, providerRes] = await Promise.all([
      supabase
        .from("prepayment_items")
        .select("label, total_amount, split_type")
        .eq("id", itemId)
        .eq("trip_id", tripId)
        .maybeSingle(),
      supabase.from("prepayment_item_obligations").select("person_id, amount").eq("item_id", itemId).eq("trip_id", tripId),
      supabase
        .from("transactions")
        .select("id", { count: "exact", head: true })
        .eq("trip_id", tripId)
        .eq("item_id", itemId)
        .eq("type", "expense")
        .is("deleted_at", null),
    ]);
    const item = itemRes.data;
    if (itemRes.error || oblRes.error || providerRes.error || !item) {
      hints.push(failed);
      continue;
    }
    if ((providerRes.count ?? 0) > 0) {
      hints.push(`${item.label}: schon an den Anbieter überwiesen. Für die neue Person eine eigene weitere Zahlung anlegen.`);
      continue;
    }
    if (item.split_type === "individuell") {
      hints.push(`${item.label}: bitte den Einzelbetrag in der Zahlung eintragen.`);
      continue;
    }
    const holders = (oblRes.data ?? []).filter((o) => Number(o.amount) > 0).map((o) => o.person_id as string);
    const calc = calculateItemObligations(item.split_type, Number(item.total_amount), withNew(holders));
    if (!calc.ok) {
      hints.push(`${item.label}: ${calc.message}`);
      continue;
    }
    const { error } = await supabase.from("prepayment_item_obligations").upsert(
      calc.shares.map((s) => ({ item_id: itemId, trip_id: tripId, person_id: s.personId, amount: s.amount })),
      { onConflict: "item_id,person_id" },
    );
    if (error) {
      hints.push(failed);
      continue;
    }
    const { error: markErr } = await supabase.rpc("mark_post_settlement_change", { p_trip_id: tripId });
    if (markErr) console.error("[bordkasse:db] join mark:", markErr.message);
    // Neues Soll → Erinnerungen dürfen erneut gehen (wie beim Speichern).
    const { error: logErr } = await supabase.from("prepayment_item_reminder_log").delete().eq("item_id", itemId);
    if (logErr) console.error("[bordkasse:db] join reminder_log:", logErr.message);
  }
  return hints;
}
