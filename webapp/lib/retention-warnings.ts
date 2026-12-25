import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { getAdminEmails } from "@/lib/auth/admin-emails";
import { appOrigin } from "@/lib/auth/origin";
import { sendMails, type MailMessage } from "@/lib/email/send";
import { renderRetentionWarningMail } from "@/lib/email/retention-warning-template";
import { getPrepaymentPoolBalances } from "@/lib/queries/prepayments";
import { formatDate } from "@/lib/utils";

/**
 * Vorwarnung vor der Zwangslöschung nach 3 Monaten (Migration 0070): Skipper und
 * Co-Skipper bekommen die nicht abgehakten Zahlungen. Ist niemand von
 * ihnen erreichbar, geht die Mail an die Admins, sonst bliebe der Törn liegen.
 *
 * Erst senden, dann `retention_delete_on` setzen: Nur eine zugestellte Mail gibt
 * die Löschung frei. Ein Abbruch dazwischen kostet höchstens eine zweite Mail.
 */

type SupabaseAdmin = ReturnType<typeof createAdminClient>;
type Due = { trip_id: string; delete_on: string };

const TIME_BUDGET_MS = 120_000;
const TIMEOUTS = { connectionTimeoutMs: 15_000, greetingTimeoutMs: 15_000, socketTimeoutMs: 30_000 };

export async function sendRetentionWarnings(
  supabase: SupabaseAdmin,
  budgetMs = TIME_BUDGET_MS,
): Promise<{ warned: number; failed: number }> {
  const result = { warned: 0, failed: 0 };
  const deadline = Date.now() + budgetMs;
  try {
    const { data, error } = await supabase.rpc("retention_warnings_due");
    if (error) throw new Error(error.message);
    for (const due of (data ?? []) as Due[]) {
      if (Date.now() > deadline) break; // Rest in der nächsten Nacht
      try {
        await warnTrip(supabase, due);
        result.warned += 1;
      } catch (e) {
        result.failed += 1;
        console.error(`[bordkasse:purge] Vorwarnung ${due.trip_id}:`, e instanceof Error ? e.message : "unbekannt");
      }
    }
  } catch (e) {
    result.failed += 1;
    console.error("[bordkasse:purge] Vorwarnungen laden:", e instanceof Error ? e.message : "unbekannt");
  }
  return result;
}

async function warnTrip(supabase: SupabaseAdmin, due: Due) {
  const id = due.trip_id;
  const [trip, members, debtRows, pool, itemSoll, itemPaid, pendingRows, plan, items] = await Promise.all([
    supabase
      .from("trips")
      .select("name, start_date, end_date, trip_type, skipper_id, settlement_announced_at")
      .eq("id", id)
      .single(),
    supabase.from("trip_members").select("person_id, is_skipper, person:persons(display_name)").eq("trip_id", id),
    supabase.rpc("simplify_debts", { p_trip_id: id }),
    getPrepaymentPoolBalances(id, supabase),
    supabase.from("prepayment_item_obligations").select("item_id, person_id, amount").eq("trip_id", id),
    supabase.from("v_prepayment_item_payments").select("item_id, person_id, paid_amount").eq("trip_id", id),
    supabase
      .from("transactions")
      .select("credit_from, amount, item_id")
      .eq("trip_id", id)
      .eq("type", "credit")
      .is("confirmed_at", null)
      .is("deleted_at", null),
    supabase.from("prepayment_plan").select("advancer_person_id").eq("trip_id", id).maybeSingle(),
    supabase.from("prepayment_items").select("id, payee_person_id").eq("trip_id", id),
  ]);
  for (const r of [trip, members, debtRows, itemSoll, itemPaid, pendingRows, plan, items]) {
    if (r.error) throw new Error(`Stand konnte nicht geladen werden (${r.error.code ?? "unbekannt"})`);
  }

  type Member = { person_id: string; is_skipper: boolean; person: { display_name: string } | null };
  const crew = (members.data ?? []) as unknown as Member[];
  const t = trip.data!;
  const nameById = new Map(crew.map((m) => [m.person_id, m.person?.display_name ?? "Unbekannt"]));

  const leadIds = [...new Set([t.skipper_id, ...crew.filter((m) => m.is_skipper).map((m) => m.person_id)])].filter(
    (id): id is string => !!id,
  );
  const { data: privs, error: privErr } = await supabase
    .from("persons_private")
    .select("person_id, email")
    .in("person_id", leadIds);
  if (privErr) throw new Error(`Adressen konnten nicht geladen werden (${privErr.code ?? "unbekannt"})`);
  const leads = (privs ?? [])
    .filter((p) => p.email)
    .map((p) => ({ email: p.email as string, name: nameById.get(p.person_id) ?? "Skipper" }));

  const name = (personId: string | null) => (personId && nameById.get(personId)) || "Unbekannt";
  // Je Topf (Anzahlung bzw. eine weitere Zahlung) und Person rechnen: zu viel gezahlte
  // Flüge decken keine offene Anzahlung. Wer vorstreckt, schuldet sich selbst nichts.
  const PLAN = "plan";
  const payee = new Map<string, string | null>([[PLAN, plan.data?.advancer_person_id ?? t.skipper_id]]);
  for (const i of items.data ?? []) payee.set(i.id, i.payee_person_id);
  const pots = new Map<string, { person: string; open: number; reported: number }>();
  const addPot = (pot: string, person: string, open: number, reported: number) => {
    if (payee.get(pot) === person) return;
    const key = `${pot}|${person}`;
    const cur = pots.get(key) ?? { person, open: 0, reported: 0 };
    pots.set(key, { person, open: cur.open + open, reported: cur.reported + reported });
  };
  for (const p of pool) addPot(PLAN, p.person_id, p.soll - p.paid, 0);
  for (const o of itemSoll.data ?? []) addPot(o.item_id, o.person_id, Number(o.amount), 0);
  for (const o of itemPaid.data ?? []) addPot(o.item_id, o.person_id, -Number(o.paid_amount), 0);
  for (const r of pendingRows.data ?? []) addPot(r.item_id ?? PLAN, r.credit_from, 0, Number(r.amount));

  const byPerson = new Map<string, { amount: number; pending: number; extra: number }>();
  for (const { person, open, reported } of pots.values()) {
    const amount = open > 0.005 ? open : 0;
    const pending = Math.min(reported, amount);
    if (amount === 0 && reported === 0) continue;
    const cur = byPerson.get(person) ?? { amount: 0, pending: 0, extra: 0 };
    byPerson.set(person, {
      amount: cur.amount + amount,
      pending: cur.pending + pending,
      extra: cur.extra + reported - pending,
    });
  }
  const openPrepayments = [...byPerson].map(([p, v]) => ({ name: name(p), ...v }));

  type Debt = { from_name: string; to_name: string; amount: number | string };
  const debts = ((debtRows.data ?? []) as Debt[]).map((d) => ({ from: d.from_name, to: d.to_name, amount: Number(d.amount) }));

  const deliver = async (to: { email: string; name: string }[]) => {
    if (to.length === 0) return false;
    const messages: MailMessage[] = to.map((r) => ({
      to: r.email,
      ...renderRetentionWarningMail({
        recipientName: r.name,
        tripName: t.name,
        tripDates: `${formatDate(t.start_date)} – ${formatDate(t.end_date)}`,
        tripType: t.trip_type === "other" ? "other" : "sailing",
        deleteOn: formatDate(due.delete_on),
        settlementAnnounced: !!t.settlement_announced_at,
        debts,
        openPrepayments,
        appUrl: `${appOrigin()}/trips/${id}`,
      }),
    }));
    return (await sendMails(messages, TIMEOUTS)).some((r) => r.ok);
  };
  const sent = (await deliver(leads)) || (await deliver(getAdminEmails().map((email) => ({ email, name: "Admin" }))));
  if (!sent) throw new Error("Keine Mail zugestellt");

  const { error } = await supabase.from("trips").update({ retention_delete_on: due.delete_on }).eq("id", id);
  if (error) throw new Error(`Löschtag konnte nicht gespeichert werden (${error.code ?? "unbekannt"})`);
}
