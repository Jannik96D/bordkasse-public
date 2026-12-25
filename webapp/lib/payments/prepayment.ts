import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { netPersonRates } from "@/lib/prepayments/net-rates";
import type { PaymentDetails } from "./details";
import { openPaymentDetails } from "./seal";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Zahlungsdaten für die Zeit VOR dem Törn: Anzahlung und weitere Zahlungen.
 *
 * Dieselbe Vorgabe wie nach der Abrechnung: sehen darf sie nur die Person
 * selbst und wer ihr Geld schicken muss. Wer das ist, steht hier fest: alle mit
 * einem offenen Anteil. Eine Freigabe mit Namen wie bei Schulden braucht es
 * nicht, denn einen Anteil kann sich kein Crewmitglied selbst anlegen; Plan und
 * weitere Zahlungen bearbeiten nur Skipper und Admin.
 *
 * Eintragen kann sie nur die vorstreckende Person selbst, nie der Skipper für
 * sie: sonst landete das Geld womöglich bei jemand anderem.
 */

/** "plan" oder die ID einer weiteren Zahlung. */
export type DueSource = string;

export interface Due {
  source: DueSource;
  /** Wofür, z. B. „1. Anzahlung" oder „Flüge". */
  label: string;
  from: string;
  to: string;
  /** Beim Plan die nächste offene Rate, sonst der offene Rest. */
  amount: number;
}

export interface PrepaymentDues {
  dues: Due[];
  /** Personen, die etwas vorstrecken und deshalb Daten eintragen dürfen. */
  receivers: Set<string>;
  endDate: string;
}

const cents = (n: number) => Math.round(n * 100) / 100;

/** Offene Anteile eines Törns. Wirft bei Lesefehlern. */
export async function prepaymentDues(supabase: Admin, tripId: string): Promise<PrepaymentDues | null> {
  const list = (table: string, cols: string) => supabase.from(table).select(cols).eq("trip_id", tripId);
  const [tripRes, planRes, ...lists] = await Promise.all([
    supabase.from("trips").select("skipper_id, end_date").eq("id", tripId).maybeSingle(),
    supabase.from("prepayment_plan").select("advancer_person_id").eq("trip_id", tripId).maybeSingle(),
    list("prepayment_tranches", "id, label, percent, due_date"),
    list("prepayment_obligations", "person_id, total_amount"),
    list("v_prepayment_payments", "tranche_id, person_id, paid_amount"),
    list("prepayment_items", "id, label, payee_person_id"),
    list("prepayment_item_obligations", "item_id, person_id, amount"),
    list("v_prepayment_item_payments", "item_id, person_id, paid_amount"),
    list("trip_members", "person_id"),
  ]);
  const failed = [tripRes, planRes, ...lists].find((r) => r.error);
  if (failed?.error) throw new Error(failed.error.message);
  if (!tripRes.data) return null;
  type R = Record<string, string | number>;
  const [tranches, shares, paid, items, itemShares, itemPaid, members] = lists.map((r) => (r.data ?? []) as unknown as R[]);
  const crew = new Set(members.map((m) => m.person_id as string));

  const dues: Due[] = [];
  const receivers = new Set<string>();
  const advancer = planRes.data ? ((planRes.data.advancer_person_id ?? tripRes.data.skipper_id) as string | null) : null;
  if (advancer && crew.has(advancer)) {
    receivers.add(advancer);
    const rates = tranches.map((t) => ({ id: String(t.id), label: String(t.label), percent: Number(t.percent), due_date: String(t.due_date) }));
    for (const s of shares) {
      if (s.person_id === advancer) continue;
      const net = netPersonRates(Number(s.total_amount), rates, (id) =>
        paid.filter((p) => p.tranche_id === id && p.person_id === s.person_id).reduce((a, p) => a + Number(p.paid_amount), 0));
      const next = [...rates].sort((a, b) => a.due_date.localeCompare(b.due_date)).find((r) => net.get(r.id)!.open > 0.005);
      if (next) dues.push({ source: "plan", label: next.label, from: String(s.person_id), to: advancer, amount: net.get(next.id)!.open });
    }
  }
  for (const item of items) {
    const payee = String(item.payee_person_id);
    if (!crew.has(payee)) continue;
    receivers.add(payee);
    for (const s of itemShares.filter((x) => x.item_id === item.id && x.person_id !== payee)) {
      const already = itemPaid.filter((p) => p.item_id === item.id && p.person_id === s.person_id).reduce((a, p) => a + Number(p.paid_amount), 0);
      const open = cents(Number(s.amount) - already);
      if (open > 0.005) dues.push({ source: String(item.id), label: String(item.label), from: String(s.person_id), to: payee, amount: open });
    }
  }
  return { dues, receivers, endDate: String(tripRes.data.end_date) };
}

const context = (tripId: string, ownerId: string) => `${tripId}:${ownerId}:prepayment`;
export { context as prepaymentSealContext };

async function readRow(supabase: Admin, tripId: string, ownerId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("trip_payment_details")
    .select("sealed")
    .eq("trip_id", tripId)
    .eq("person_id", ownerId)
    .eq("purpose", "prepayment")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data?.sealed as string | undefined) ?? null;
}

/** Die eigenen Daten, zum Vorausfüllen. */
export async function ownPrepaymentDetails(supabase: Admin, tripId: string, me: string): Promise<PaymentDetails | null> {
  const sealed = await readRow(supabase, tripId, me);
  return sealed ? openPaymentDetails(context(tripId, me), sealed) : null;
}

/** Daten der Person, der `viewerId` für `source` noch Geld schickt; sonst null. */
export async function prepaymentInfoFor(
  supabase: Admin,
  args: { tripId: string; viewerId: string; source: DueSource },
): Promise<{ details: PaymentDetails; due: Due } | null> {
  const due = (await prepaymentDues(supabase, args.tripId))?.dues.find((d) => d.from === args.viewerId && d.source === args.source);
  if (!due) return null;
  const sealed = await readRow(supabase, args.tripId, due.to);
  const details = sealed ? openPaymentDetails(context(args.tripId, due.to), sealed) : null;
  return details ? { details, due } : null;
}

export interface PrepaymentPageState {
  /** Offene Anteile, zu denen es Daten gibt (ohne Inhalt). */
  myPayments: { source: DueSource; label: string; toName: string }[];
  /** null = ich strecke nichts vor. */
  mine: { stored: boolean; payerNames: string[] } | null;
}

/** Für die Anzahlungsseite: nur WAS es gibt, nie den Inhalt. Wirft nie. */
export async function prepaymentPageState(
  supabase: Admin,
  tripId: string,
  me: string,
  names: Map<string, string>,
): Promise<PrepaymentPageState> {
  try {
    const all = await prepaymentDues(supabase, tripId);
    if (!all) return { myPayments: [], mine: null };
    const { data, error } = await supabase
      .from("trip_payment_details").select("person_id").eq("trip_id", tripId).eq("purpose", "prepayment");
    if (error) throw new Error(error.message);
    const stored = new Set((data ?? []).map((r) => r.person_id as string));
    const name = (id: string) => names.get(id) ?? "?";
    return {
      myPayments: all.dues
        .filter((d) => d.from === me && stored.has(d.to))
        .map((d) => ({ source: d.source, label: d.label, toName: name(d.to) })),
      mine: all.receivers.has(me)
        ? { stored: stored.has(me), payerNames: [...new Set(all.dues.filter((d) => d.to === me).map((d) => name(d.from)))] }
        : null,
    };
  } catch (e) {
    console.error("[bordkasse:payment] Anzahlung:", e instanceof Error ? e.message : "unbekannt");
    return { myPayments: [], mine: null };
  }
}
