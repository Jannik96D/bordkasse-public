import type { createAdminClient } from "@/lib/supabase/admin";
import { appOrigin } from "@/lib/auth/origin";
import { renderDebtReminderMail } from "@/lib/email/debt-reminder-template";
import type { DebtItem } from "@/lib/email/debt-lines";
import { buildDebtPayment } from "@/lib/email/payment-options";
import { resolveReplyTo } from "@/lib/email/reply-to";
import { sendMails, type MailAttachment, type MailMessage } from "@/lib/email/send";
import { debtReminderPush } from "@/lib/notify/payloads";
import { sendPushToPersons } from "@/lib/notify/web-push";
import { getPaymentDetails } from "@/lib/payments/store";
import type { ItemReminderRunResult } from "@/lib/prepayments/item-reminder-cron";
import { formatDate } from "@/lib/utils";

type SupabaseAdmin = ReturnType<typeof createAdminClient>;

/** So lange nach der letzten Abrechnungsmail wird erinnert. */
export const DEBT_REMINDER_AFTER_DAYS = 7;
/** Danach nicht mehr: sonst bekämen beim ersten Lauf auch uralte Törns Post. */
export const DEBT_REMINDER_MAX_DAYS = 30;

const DAY = 86_400_000;
const TIMEOUTS = { connectionTimeoutMs: 10_000, greetingTimeoutMs: 10_000, socketTimeoutMs: 20_000 };
/** Neue Törns nur innerhalb dieses Budgets beginnen; der Rest kommt morgen dran. */
export const DEBT_TIME_BUDGET_MS = 60_000;

interface Trip {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  trip_type: string | null;
  settlement_mail_sent_at: string;
  last_settlement_resend_at: string | null;
}

/** Fällig ab 7 Tagen nach der jüngsten Abrechnungs- oder Update-Mail. */
export function debtReminderDue(
  t: Pick<Trip, "settlement_mail_sent_at" | "last_settlement_resend_at">,
  nowMs: number,
): boolean {
  const last = Math.max(
    Date.parse(t.settlement_mail_sent_at),
    t.last_settlement_resend_at ? Date.parse(t.last_settlement_resend_at) : 0,
  );
  const age = nowMs - last;
  return age >= DEBT_REMINDER_AFTER_DAYS * DAY && age <= DEBT_REMINDER_MAX_DAYS * DAY;
}

/**
 * Erinnert einmal je Törn alle Personen, die nach der Abrechnung noch etwas
 * zahlen müssen (Mail + Push). Teil des täglichen Erinnerungs-Crons, wirft nie.
 *
 * Dedup über `trips.debt_reminded_at`, atomar VOR dem Versand gesetzt: bricht
 * der Lauf danach ab, geht eine Erinnerung verloren, statt dass sie jeden Tag
 * neu kommt. Kommt gar keine Mail an, wird der Eintrag zurückgenommen.
 *
 * Archivierte Törns zählen mit: archiviert wird oft, bevor alle gezahlt haben,
 * und das Abhaken bleibt dort möglich.
 */
export async function runDebtReminders(
  supabase: SupabaseAdmin,
  nowMs: number,
  budgetMs = DEBT_TIME_BUDGET_MS,
): Promise<ItemReminderRunResult> {
  const result: ItemReminderRunResult = { processed: 0, sent: 0, skipped: 0, failed: 0, errors: [] };
  const fail = (message: string, log?: string) => {
    if (log) console.error("[bordkasse:cron] debt reminders:", log);
    result.failed += 1;
    result.errors.push({ type: "debt", message, kind: "failed" });
  };
  const deadline = Date.now() + budgetMs;

  let trips: Trip[] = [];
  try {
    const { data, error } = await supabase
      .from("trips")
      .select("id, name, start_date, end_date, trip_type, settlement_mail_sent_at, last_settlement_resend_at")
      .not("settlement_mail_sent_at", "is", null)
      .is("debt_reminded_at", null)
      .is("retention_purged_at", null)
      // Seit der Abrechnung geändert, Update-Mail noch nicht raus: die Beträge
      // passten nicht zur letzten Mail. Mit der Update-Mail beginnt die Woche neu.
      .is("changes_pending_since", null);
    if (error) {
      fail("Laden der Törns fehlgeschlagen", error.message);
      return result;
    }
    trips = ((data ?? []) as Trip[]).filter((t) => debtReminderDue(t, nowMs));
  } catch (e) {
    fail("Laden der Törns fehlgeschlagen", e instanceof Error ? e.message : "unbekannt");
    return result;
  }

  for (const trip of trips) {
    if (Date.now() > deadline) {
      result.errors.push({ type: "debt", message: "Zeitbudget erreicht, Rest morgen", kind: "skipped" });
      break;
    }
    try {
      await remindTrip(supabase, trip, nowMs, result, fail);
    } catch (e) {
      fail("Unerwarteter Fehler beim Versand", e instanceof Error ? e.message : "unbekannt");
    }
  }
  return result;
}

async function remindTrip(
  supabase: SupabaseAdmin,
  trip: Trip,
  nowMs: number,
  result: ItemReminderRunResult,
  fail: (message: string, log?: string) => void,
) {
  const { data: debtRows, error: debtErr } = await supabase.rpc("simplify_debts", { p_trip_id: trip.id });
  if (debtErr) return fail("Schulden konnten nicht geladen werden", debtErr.message);
  type Debt = { from_person_id: string; from_name: string; to_person_id: string; to_name: string; amount: number | string };
  const debts = ((debtRows ?? []) as Debt[]).map((d) => ({ ...d, amount: Number(d.amount) }));
  if (debts.length === 0) return;

  const debtorIds = [...new Set(debts.map((d) => d.from_person_id))];
  const { data: privs, error: privErr } = await supabase
    .from("persons_private")
    .select("person_id, email")
    .in("person_id", debtorIds);
  if (privErr) return fail("Adressen konnten nicht geladen werden", privErr.code ?? "unbekannt");
  const emailById = new Map((privs ?? []).filter((p) => p.email).map((p) => [p.person_id as string, p.email as string]));

  result.processed += debtorIds.length;
  result.skipped += debtorIds.filter((id) => !emailById.has(id)).length;
  const recipients = debtorIds.filter((id) => emailById.has(id));
  if (recipients.length === 0) return;

  const details = await getPaymentDetails(supabase, debts.map((d) => d.to_person_id));
  const replyTo = await resolveReplyTo(supabase, trip.id);
  const appUrl = `${appOrigin()}/trips/${trip.id}/debts`;

  const jobs: { personId: string; total: number; message: MailMessage }[] = [];
  for (const personId of recipients) {
    const mine = debts.filter((d) => d.from_person_id === personId);
    const items: DebtItem[] = [];
    const attachments: MailAttachment[] = [];
    for (const d of mine) {
      const { payment, attachments: qr } = await buildDebtPayment(details.get(d.to_person_id), {
        amount: d.amount, tripName: trip.name, payerName: d.from_name, cid: `giro-${items.length}`,
      });
      attachments.push(...qr);
      items.push({ counterparty_name: d.to_name, amount: d.amount, direction: "owes", payment });
    }
    const mail = renderDebtReminderMail({
      recipientName: mine[0].from_name,
      tripName: trip.name,
      tripDates: `${formatDate(trip.start_date)} – ${formatDate(trip.end_date)}`,
      debts: items,
      appUrl,
      tripType: trip.trip_type === "other" ? "other" : "sailing",
    });
    jobs.push({
      personId,
      total: mine.reduce((s, d) => s + d.amount, 0),
      message: { to: emailById.get(personId)!, ...mail, replyTo, ...(attachments.length > 0 ? { attachments } : {}) },
    });
  }

  const claimedAt = new Date(nowMs).toISOString();
  const { data: claimed, error: claimErr } = await supabase
    .from("trips")
    .update({ debt_reminded_at: claimedAt })
    .eq("id", trip.id)
    .is("debt_reminded_at", null)
    .select("id");
  if (claimErr) return fail("Erinnerung konnte nicht vorgemerkt werden", claimErr.message);
  if (!claimed || claimed.length === 0) return; // paralleler Lauf war schneller

  const results = await sendMails(jobs.map((j) => j.message), TIMEOUTS);
  let sent = 0;
  for (const [i, res] of results.entries()) {
    if (!res.ok) {
      fail(res.error);
      continue;
    }
    sent += 1;
    await sendPushToPersons(supabase, [jobs[i].personId], debtReminderPush(trip.name, trip.id, jobs[i].total));
  }
  result.sent += sent;
  if (sent === 0) {
    const { error } = await supabase
      .from("trips")
      .update({ debt_reminded_at: null })
      .eq("id", trip.id)
      .eq("debt_reminded_at", claimedAt);
    if (error) console.error("[bordkasse:cron] debt reminder release:", error.message);
  }
}
