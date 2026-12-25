import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { getAdminEmails } from "@/lib/auth/admin-emails";
import { appOrigin } from "@/lib/auth/origin";
import { splitMailBalances } from "@/lib/calc/settlement-balances";
import { sendMails, type MailMessage } from "@/lib/email/send";
import { renderRetentionWarningMail } from "@/lib/email/retention-warning-template";
import { formatDate } from "@/lib/utils";

/**
 * Vorwarnung vor der Zwangslöschung nach 3 Monaten (Migration 0070): Skipper und
 * Co-Skipper bekommen den letzten Stand. Hat keiner von ihnen eine Adresse, geht
 * die Mail an die Admins, sonst bliebe der Törn für immer liegen.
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
  const [trip, members, total, kitty, debtRows] = await Promise.all([
    supabase
      .from("trips")
      .select("name, start_date, end_date, trip_type, skipper_id, settlement_announced_at")
      .eq("id", due.trip_id)
      .single(),
    supabase.from("trip_members").select("person_id, is_skipper, person:persons(display_name)").eq("trip_id", due.trip_id),
    supabase.from("v_balances").select("person_id, balance").eq("trip_id", due.trip_id),
    supabase.from("v_balances_bordkasse_only").select("person_id, balance").eq("trip_id", due.trip_id),
    supabase.rpc("simplify_debts", { p_trip_id: due.trip_id }),
  ]);
  for (const r of [trip, members, total, kitty, debtRows]) {
    if (r.error) throw new Error(`Stand konnte nicht geladen werden (${r.error.code ?? "unbekannt"})`);
  }

  type Member = { person_id: string; is_skipper: boolean; person: { display_name: string } | null };
  const crew = (members.data ?? []) as unknown as Member[];
  if (crew.length > 0 && (total.data ?? []).length === 0) throw new Error("Bilanz ist leer, obwohl es eine Crew gibt");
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
  let recipients = (privs ?? [])
    .filter((p) => p.email)
    .map((p) => ({ email: p.email as string, name: nameById.get(p.person_id) ?? "Skipper" }));
  if (recipients.length === 0) recipients = getAdminEmails().map((email) => ({ email, name: "Admin" }));
  if (recipients.length === 0) throw new Error("Keine Empfängeradresse");

  const toNum = (rows: unknown) =>
    ((rows ?? []) as { person_id: string; balance: number | string }[]).map((r) => ({ ...r, balance: Number(r.balance) }));
  const balances = [...splitMailBalances(toNum(total.data), toNum(kitty.data))].map(([id, b]) => ({
    name: nameById.get(id) ?? "Unbekannt",
    ...b,
  }));
  type Debt = { from_name: string; to_name: string; amount: number | string };
  const debts = ((debtRows.data ?? []) as Debt[]).map((d) => ({ from: d.from_name, to: d.to_name, amount: Number(d.amount) }));

  const messages: MailMessage[] = recipients.map((r) => ({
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
      appUrl: `${appOrigin()}/trips/${due.trip_id}`,
    }),
  }));
  const sent = await sendMails(messages, TIMEOUTS);
  if (!sent.some((r) => r.ok)) throw new Error("Keine Mail zugestellt");

  const { error } = await supabase.from("trips").update({ retention_delete_on: due.delete_on }).eq("id", due.trip_id);
  if (error) throw new Error(`Löschtag konnte nicht gespeichert werden (${error.code ?? "unbekannt"})`);
}
