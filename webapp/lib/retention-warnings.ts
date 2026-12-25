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
 * Co-Skipper bekommen den letzten Stand. Ist niemand von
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
  const [trip, members, kitty, debtRows, pool, itemSoll, itemPaid, pendingRows] = await Promise.all([
    supabase
      .from("trips")
      .select("name, start_date, end_date, trip_type, skipper_id, settlement_announced_at")
      .eq("id", id)
      .single(),
    supabase.from("trip_members").select("person_id, is_skipper, person:persons(display_name)").eq("trip_id", id),
    supabase.from("v_balances_bordkasse_only").select("person_id, balance").eq("trip_id", id),
    supabase.rpc("simplify_debts", { p_trip_id: id }),
    getPrepaymentPoolBalances(id, supabase),
    supabase.from("prepayment_item_obligations").select("person_id, amount").eq("trip_id", id),
    supabase.from("v_prepayment_item_payments").select("person_id, paid_amount").eq("trip_id", id),
    supabase
      .from("transactions")
      .select("credit_from, amount")
      .eq("trip_id", id)
      .eq("type", "credit")
      .is("confirmed_at", null)
      .is("deleted_at", null),
  ]);
  for (const r of [trip, members, kitty, debtRows, itemSoll, itemPaid, pendingRows]) {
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
  const kittyById = new Map((kitty.data ?? []).map((k) => [k.person_id as string, Number(k.balance)]));
  const balances = [...new Set([...nameById.keys(), ...kittyById.keys()])].map((p) => ({
    name: name(p),
    balance: kittyById.get(p) ?? 0,
  }));

  const prep = new Map(pool.map((p) => [p.person_id, { paid: p.paid, soll: p.soll }]));
  const addPrep = (personId: string, paid: number, soll: number) => {
    const cur = prep.get(personId) ?? { paid: 0, soll: 0 };
    prep.set(personId, { paid: cur.paid + paid, soll: cur.soll + soll });
  };
  for (const o of itemSoll.data ?? []) addPrep(o.person_id, 0, Number(o.amount));
  for (const o of itemPaid.data ?? []) addPrep(o.person_id, Number(o.paid_amount), 0);
  const prepayments = [...prep].map(([p, v]) => ({ name: name(p), ...v }));
  const pending = (pendingRows.data ?? []).map((t) => ({ name: name(t.credit_from), amount: Number(t.amount) }));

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
        balances,
        debts,
        prepayments,
        pending,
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
