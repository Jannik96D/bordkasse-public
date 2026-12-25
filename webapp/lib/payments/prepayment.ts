import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { netPersonRates } from "@/lib/prepayments/net-rates";
import type { PaymentDetails } from "./details";
import { openPaymentDetails } from "./seal";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Zahlungsdaten für die Zeit VOR dem Törn: Anzahlung und weitere Zahlungen.
 *
 * Dieselbe Vorgabe und dieselbe Freigabe mit Namen wie nach der Abrechnung
 * (release.ts). Ein offener Anteil allein genügt nicht: Skipper und Admin legen
 * Anteile an und könnten sich sonst selbst einen Cent zuteilen und mitlesen.
 */

/** "plan" oder die ID einer weiteren Zahlung. */
export type DueSource = string;

export interface Due {
  source: DueSource;
  /** Wofür, z. B. „1. Anzahlung" oder „Flüge". */
  label: string;
  from: string;
  to: string;
  /** Beim Plan die nächste offene Rate, sonst der offene Rest; ohne schon Gemeldetes. */
  amount: number;
  /** Alles gemeldet, aber noch nicht bestätigt: Daten bleiben sichtbar („erst melden, dann überweisen"). */
  reported: boolean;
  /** Alles, was für diese Quelle noch nicht bestätigt bezahlt ist. */
  total: number;
}

export interface PrepaymentDues {
  dues: Due[];
  endDate: string;
  settled: boolean;
}

const cents = (n: number) => Math.round(n * 100) / 100;

/** Offene Anteile eines Törns. Wirft bei Lesefehlern. */
export async function prepaymentDues(supabase: Admin, tripId: string): Promise<PrepaymentDues | null> {
  const list = (table: string, cols: string) => supabase.from(table).select(cols).eq("trip_id", tripId);
  const [tripRes, planRes, ...lists] = await Promise.all([
    supabase.from("trips").select("skipper_id, end_date, settlement_announced_at").eq("id", tripId).maybeSingle(),
    supabase.from("prepayment_plan").select("advancer_person_id").eq("trip_id", tripId).maybeSingle(),
    list("prepayment_tranches", "id, label, percent, due_date"),
    list("prepayment_obligations", "person_id, total_amount"),
    list("v_prepayment_payments", "tranche_id, person_id, paid_amount"),
    list("prepayment_items", "id, label, payee_person_id"),
    list("prepayment_item_obligations", "item_id, person_id, amount"),
    list("v_prepayment_item_payments", "item_id, person_id, paid_amount"),
    list("trip_members", "person_id"),
    list("v_prepayment_pending", "tranche_id, person_id, amount"),
    list("v_prepayment_item_pending", "item_id, person_id, amount"),
  ]);
  const failed = [tripRes, planRes, ...lists].find((r) => r.error);
  if (failed?.error) throw new Error(failed.error.message);
  if (!tripRes.data) return null;
  type R = Record<string, string | number>;
  const [tranches, shares, paid, items, itemShares, itemPaid, members, pending, itemPending] = lists.map((r) => (r.data ?? []) as unknown as R[]);
  const crew = new Set(members.map((m) => m.person_id as string));

  const dues: Due[] = [];
  const advancer = planRes.data ? ((planRes.data.advancer_person_id ?? tripRes.data.skipper_id) as string | null) : null;
  if (advancer && crew.has(advancer)) {
    const rates = tranches.map((t) => ({ id: String(t.id), label: String(t.label), percent: Number(t.percent), due_date: String(t.due_date) }));
    for (const s of shares) {
      if (s.person_id === advancer) continue;
      const sum = (rows: R[], col: string) => (id: string) =>
        rows.filter((p) => p.tranche_id === id && p.person_id === s.person_id).reduce((a, p) => a + Number(p[col]), 0);
      const net = netPersonRates(Number(s.total_amount), rates, sum(paid, "paid_amount"), sum(pending, "amount"));
      const total = cents([...net.values()].reduce((a, r) => a + r.open, 0));
      if (total <= 0.005) continue;
      const byDate = [...rates].sort((a, b) => a.due_date.localeCompare(b.due_date));
      // Schon Gemeldetes nicht noch einmal anfordern.
      const next = byDate.find((r) => net.get(r.id)!.unreported > 0.005);
      const label = (next ?? byDate.find((r) => net.get(r.id)!.open > 0.005))!.label;
      const amount = next ? net.get(next.id)!.unreported : total;
      dues.push({ source: "plan", label, from: String(s.person_id), to: advancer, amount, reported: !next, total });
    }
  }
  for (const item of items) {
    const payee = String(item.payee_person_id);
    if (!crew.has(payee)) continue;
    for (const s of itemShares.filter((x) => x.item_id === item.id && x.person_id !== payee)) {
      const sum = (rows: R[], col: string) =>
        rows.filter((p) => p.item_id === item.id && p.person_id === s.person_id).reduce((a, p) => a + Number(p[col]), 0);
      const total = cents(Number(s.amount) - sum(itemPaid, "paid_amount"));
      if (total <= 0.005) continue;
      const rest = cents(total - sum(itemPending, "amount"));
      const reported = rest <= 0.005;
      const amount = reported ? total : rest;
      dues.push({ source: String(item.id), label: String(item.label), from: String(s.person_id), to: payee, amount, reported, total });
    }
  }
  return { dues, endDate: String(tripRes.data.end_date), settled: !!tripRes.data.settlement_announced_at };
}

const context = (tripId: string, ownerId: string) => `${tripId}:${ownerId}:prepayment`;
export { context as prepaymentSealContext };

/** So lange nach dem Ende bleiben vor dem Törn eingetragene Daten höchstens gespeichert. */
export const PREPAYMENT_DAYS_AFTER_TRIP = 30;
export const prepaymentExpired = (endDate: string, nowMs: number) =>
  nowMs >= Date.parse(`${endDate}T00:00:00Z`) + PREPAYMENT_DAYS_AFTER_TRIP * 86_400_000;

async function readRow(supabase: Admin, tripId: string, ownerId: string): Promise<{ sealed: string; payer_ids: string[] } | null> {
  const { data, error } = await supabase
    .from("trip_payment_details")
    .select("sealed, payer_ids")
    .eq("trip_id", tripId)
    .eq("person_id", ownerId)
    .eq("purpose", "prepayment")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as { sealed: string; payer_ids: string[] } | null;
}

/** Die eigenen Daten, zum Vorausfüllen nach der Abrechnung. */
export async function ownPrepaymentDetails(supabase: Admin, tripId: string, me: string): Promise<PaymentDetails | null> {
  const row = await readRow(supabase, tripId, me);
  return row ? openPaymentDetails(context(tripId, me), row.sealed) : null;
}

/** Daten der Person, der `viewerId` für `source` noch Geld schickt, wenn sie sie dafür freigegeben hat; sonst null. */
export async function prepaymentInfoFor(
  supabase: Admin,
  args: { tripId: string; viewerId: string; source: DueSource },
): Promise<{ details: PaymentDetails; due: Due } | null> {
  const due = (await prepaymentDues(supabase, args.tripId))?.dues.find(
    (d) => d.from === args.viewerId && d.source === args.source,
  );
  if (!due) return null;
  const row = await readRow(supabase, args.tripId, due.to);
  if (!row?.payer_ids.includes(args.viewerId)) return null;
  const details = openPaymentDetails(context(args.tripId, due.to), row.sealed);
  return details ? { details, due } : null;
}

/** Wer `me` noch wie viel schuldet, je Person zusammengezählt. */
export function owedTo(dues: Due[], me: string): { id: string; amount: number }[] {
  const sums = new Map<string, number>();
  for (const d of dues) if (d.to === me) sums.set(d.from, cents((sums.get(d.from) ?? 0) + d.total));
  return [...sums].map(([id, amount]) => ({ id, amount }));
}

export interface PrepaymentPageState {
  /** Offene Anteile, zu denen mir Daten freigegeben sind (ohne Inhalt). */
  myPayments: { source: DueSource; label: string; to: string }[];
  payers: { id: string; amount: number }[];
  /** null = noch nichts eingetragen. */
  releasedTo: string[] | null;
}

/** Für die Anzahlungsseite: nur WAS es gibt, nie den Inhalt. Wirft nie. */
export async function prepaymentPageState(
  supabase: Admin,
  tripId: string,
  me: string,
  nowMs: number = Date.now(),
): Promise<PrepaymentPageState | null> {
  try {
    const [all, { data, error }] = await Promise.all([
      prepaymentDues(supabase, tripId),
      supabase.from("trip_payment_details").select("person_id, payer_ids").eq("trip_id", tripId).eq("purpose", "prepayment"),
    ]);
    if (error) throw new Error(error.message);
    if (!all || prepaymentExpired(all.endDate, nowMs)) return null;
    const released = new Map((data ?? []).map((r) => [r.person_id as string, r.payer_ids as string[]]));
    return {
      myPayments: all.dues
        .filter((d) => d.from === me && released.get(d.to)?.includes(me))
        .map((d) => ({ source: d.source, label: d.reported ? `${d.label} (schon gemeldet)` : d.label, to: d.to })),
      payers: owedTo(all.dues, me),
      releasedTo: released.get(me) ?? null,
    };
  } catch (e) {
    console.error("[bordkasse:payment] Anzahlung:", e instanceof Error ? e.message : "unbekannt");
    return null;
  }
}
