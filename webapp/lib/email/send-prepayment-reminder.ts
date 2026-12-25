/**
 * Versand von Anzahlungs-Erinnerungs-Mails.
 *
 * Zwei Pfade:
 *   1. Crew-Pfad      → persönliche Tranchen-Liste mit Wero-Hinweis
 *                       (Empfänger ≠ Vorstrecker).
 *   2. Vorstrecker-Pfad → Charterübersicht (Soll Vercharterer / Creweingänge /
 *                         schon überwiesen / noch offen) pro Tranche.
 *                         Wird auch vom Cron benutzt.
 *
 * Beide Pfade teilen sich die Trip-/Plan-/Tranchen-Daten — wir laden sie
 * einmal und routen dann zum jeweiligen Builder.
 *
 * Spec: docs/prepayments.md §Erinnerungsmail
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { sendMail } from "@/lib/email/send";
import { resolveReplyTo } from "@/lib/email/reply-to";
import {
  renderPrepaymentReminderMail,
  type ReminderTrancheItem,
} from "@/lib/email/prepayment-reminder-template";
import {
  renderCharterReminderMail,
  type CharterReminderTranche,
} from "@/lib/email/charter-reminder-template";
import { toCrewDueDate, formatDeDate } from "@/lib/prepayments/dates";
import { netPersonRates } from "@/lib/prepayments/net-rates";
import { round2 } from "@/lib/utils";
import { appOrigin } from "@/lib/auth/origin";

const SITE_URL = appOrigin();

type SupabaseAdmin = ReturnType<typeof createAdminClient>;

// `reason: "send_failed"` markiert einen ECHTEN Zustellungsfehler (SMTP,
// Konfiguration) — im Unterschied zu den übrigen `ok:false`-Fällen, die
// bloß Dateneigenschaften sind (keine E-Mail hinterlegt, nichts offen,
// Trip/Person nicht gefunden). Der Cron-Handler zählt nur `send_failed`
// als `failed`, alles andere als `skipped` (Fund 3, PR 6).
type AnyResult = { ok: true } | { ok: false; message: string; reason?: "send_failed" };

/**
 * Haupt-Einstiegspunkt — leitet automatisch ans richtige Template um.
 * Wenn `personId === advancerPersonId`, schickt die Charter-Reminder-Mail,
 * sonst die klassische Crew-Reminder-Mail.
 */
export async function sendPrepaymentReminderMail(params: {
  tripId: string;
  personId: string;
  /** true = vom Cron getriggert (Wortlaut "Anstehend"), false = manuell. */
  isAutomated?: boolean;
  /** Optional: nur diese Tranche im Reminder behandeln (Cron-Pfad). */
  trancheId?: string;
  /** Auslösende Person (manuelle Erinnerung); Cron: keine → Antworten an den Original-Skipper. */
  actorPersonId?: string | null;
}): Promise<AnyResult> {
  const supabase = createAdminClient();

  const [{ data: trip }, { data: plan }] = await Promise.all([
    supabase.from("trips").select("name, skipper_id, trip_type").eq("id", params.tripId).maybeSingle(),
    supabase
      .from("prepayment_plan")
      .select("wero_id, advancer_person_id, total_amount")
      .eq("trip_id", params.tripId)
      .maybeSingle(),
  ]);
  if (!trip) return { ok: false, message: "Törn nicht gefunden." };
  if (!plan) return { ok: false, message: "Kein Anzahlungsplan vorhanden." };

  const advancerPersonId = plan.advancer_person_id ?? trip.skipper_id;
  const isAdvancerRecipient = params.personId === advancerPersonId;
  const tripType: "sailing" | "other" = trip.trip_type === "other" ? "other" : "sailing";
  const replyTo = await resolveReplyTo(supabase, params.tripId, params.actorPersonId);

  if (isAdvancerRecipient) {
    return sendCharterReminder(supabase, {
      tripId: params.tripId,
      tripName: trip.name,
      tripType,
      advancerPersonId,
      totalAmount: Number(plan.total_amount ?? 0),
      isAutomated: params.isAutomated ?? false,
      trancheId: params.trancheId,
      replyTo,
    });
  }
  return sendCrewReminder(supabase, {
    tripId: params.tripId,
    tripName: trip.name,
    tripType,
    personId: params.personId,
    weroId: plan.wero_id ?? null,
    advancerPersonId,
    trancheId: params.trancheId,
    replyTo,
  });
}

// ────────────────────────────────────────────────────────────────────────
// Crew-Reminder (klassische Tranchen-Liste)
// ────────────────────────────────────────────────────────────────────────

async function sendCrewReminder(
  supabase: SupabaseAdmin,
  args: {
    tripId: string;
    tripName: string;
    tripType: "sailing" | "other";
    personId: string;
    weroId: string | null;
    advancerPersonId: string;
    /** Wenn gesetzt, nur diese Tranche in die Mail packen (Cron-Pfad). */
    trancheId?: string;
    replyTo?: string;
  },
): Promise<AnyResult> {
  const [{ data: person }, { data: priv }, { data: advancer }] = await Promise.all([
    supabase.from("persons").select("display_name").eq("id", args.personId).maybeSingle(),
    supabase.from("persons_private").select("email").eq("person_id", args.personId).maybeSingle(),
    supabase.from("persons").select("display_name").eq("id", args.advancerPersonId).maybeSingle(),
  ]);
  if (!person) return { ok: false, message: "Person nicht gefunden." };
  if (!priv?.email) return { ok: false, message: "Diese Person hat keine E-Mail-Adresse hinterlegt." };

  const advancerName = advancer?.display_name ?? "der Skipper";

  const [
    { data: obl, error: oblErr },
    { data: tranches, error: trErr },
    { data: paymentRows, error: payErr },
    { data: pendingRows, error: pendErr },
  ] = await Promise.all([
    supabase
      .from("prepayment_obligations")
      .select("total_amount")
      .eq("trip_id", args.tripId)
      .eq("person_id", args.personId)
      .maybeSingle(),
    supabase
      .from("prepayment_tranches")
      .select("id, due_date, label, percent")
      .eq("trip_id", args.tripId)
      .order("sort_order")
      .order("due_date"),
    supabase
      .from("v_prepayment_payments")
      .select("tranche_id, paid_amount")
      .eq("trip_id", args.tripId)
      .eq("person_id", args.personId),
    supabase
      .from("v_prepayment_pending")
      .select("tranche_id, amount")
      .eq("trip_id", args.tripId)
      .eq("person_id", args.personId),
  ]);
  // Ohne Zahlungsdaten nicht mahnen.
  if (oblErr || trErr || payErr || pendErr) {
    return { ok: false, message: "Zahlungsdaten konnten nicht geladen werden.", reason: "send_failed" };
  }

  const totalSoll = Number(obl?.total_amount ?? 0);
  const paidByTranche = new Map<string, number>();
  for (const r of paymentRows ?? []) {
    if (r.tranche_id) paidByTranche.set(r.tranche_id, Number(r.paid_amount));
  }

  // Verrechnet wie in der App; bereits Gemeldetes wird nicht erneut gefordert.
  const netted = netPersonRates(
    totalSoll,
    tranches ?? [],
    (tid) => paidByTranche.get(tid) ?? 0,
    (tid) => (pendingRows ?? []).filter((r) => r.tranche_id === tid).reduce((s, r) => s + Number(r.amount), 0),
  );

  const openTranches: ReminderTrancheItem[] = [];
  for (const t of tranches ?? []) {
    if (args.trancheId && t.id !== args.trancheId) continue;
    const rate = netted.get(t.id)!;
    if (rate.unreported > 0.005) {
      openTranches.push({
        label: t.label,
        due_date: formatDeDate(toCrewDueDate(t.due_date)),
        amount_due: rate.unreported,
        amount_total: rate.soll,
      });
    }
  }

  if (openTranches.length === 0) {
    return { ok: false, message: "Nichts anzumahnen: alles ist bezahlt oder schon gemeldet." };
  }

  const mail = renderPrepaymentReminderMail({
    recipientName: person.display_name,
    tripName: args.tripName,
    tranches: openTranches,
    weroId: args.weroId,
    advancerName,
    appUrl: `${SITE_URL}/trips/${args.tripId}/prepayments`,
    tripType: args.tripType,
  });

  const result = await sendMail({ to: priv.email, subject: mail.subject, html: mail.html, text: mail.text, replyTo: args.replyTo });
  if (!result.ok) return { ok: false, message: result.error, reason: "send_failed" };
  return { ok: true };
}

// ────────────────────────────────────────────────────────────────────────
// Charter-Reminder (Vorstrecker-Sicht)
// ────────────────────────────────────────────────────────────────────────

async function sendCharterReminder(
  supabase: SupabaseAdmin,
  args: {
    tripId: string;
    tripName: string;
    tripType: "sailing" | "other";
    advancerPersonId: string;
    totalAmount: number;
    isAutomated: boolean;
    /** Wenn gesetzt, nur diese Tranche in der Mail (Cron-Pfad). */
    trancheId?: string;
    replyTo?: string;
  },
): Promise<AnyResult> {
  const [{ data: person }, { data: priv }] = await Promise.all([
    supabase.from("persons").select("display_name").eq("id", args.advancerPersonId).maybeSingle(),
    supabase
      .from("persons_private")
      .select("email")
      .eq("person_id", args.advancerPersonId)
      .maybeSingle(),
  ]);
  if (!person) return { ok: false, message: "Vorstreckende Person nicht gefunden." };
  if (!priv?.email)
    return { ok: false, message: "Für die vorstreckende Person ist keine E-Mail-Adresse hinterlegt." };

  // Tranchen laden (alle oder gefiltert auf eine).
  const { data: tranches } = await supabase
    .from("prepayment_tranches")
    .select("id, due_date, label, percent")
    .eq("trip_id", args.tripId)
    .order("sort_order")
    .order("due_date");

  const relevant = (tranches ?? []).filter((t) => !args.trancheId || t.id === args.trancheId);
  if (relevant.length === 0) {
    return { ok: false, message: "Keine Tranchen vorhanden." };
  }

  // Σ Crewbeiträge pro Tranche — nur bestätigte Zahlungen (v_prepayment_payments
  // filtert confirmed_at IS NOT NULL). Pending Selbstmeldungen tauchen erst nach
  // Bestätigung durch den Vorstrecker auf — der Vorstrecker sieht in der Matrix
  // den ⏳-Banner separat. Eigene Selbstverrechnung des Vorstreckers fließt
  // NICHT in „Crew bei dir" ein.
  const { data: paymentRows } = await supabase
    .from("v_prepayment_payments")
    .select("tranche_id, person_id, paid_amount")
    .eq("trip_id", args.tripId);
  // Σ Crewsoll pro Tranche aus prepayment_obligations × percent — OHNE den
  // Vorstrecker selbst (sein Anteil ist treuhänderisch, zählt nicht als
  // „Crew schuldet mir").
  const { data: obls } = await supabase
    .from("prepayment_obligations")
    .select("person_id, total_amount")
    .eq("trip_id", args.tripId);
  // Crew-Eingänge je Rate NACH Verrechnung je Person (wie in der App).
  const sollByPerson = new Map<string, number>((obls ?? []).map((o) => [o.person_id, Number(o.total_amount)]));
  const crewIds = new Set<string>([...sollByPerson.keys(), ...(paymentRows ?? []).map((r) => r.person_id as string)]);
  crewIds.delete(args.advancerPersonId);
  const crewPaidByTranche = new Map<string, number>();
  for (const id of crewIds) {
    const netted = netPersonRates(sollByPerson.get(id) ?? 0, tranches ?? [], (tid) =>
      (paymentRows ?? [])
        .filter((r) => r.person_id === id && r.tranche_id === tid)
        .reduce((s, r) => s + Number(r.paid_amount), 0),
    );
    for (const [tid, rate] of netted) crewPaidByTranche.set(tid, (crewPaidByTranche.get(tid) ?? 0) + Math.min(rate.paid, rate.soll));
  }

  const crewSollTotal = (obls ?? [])
    .filter((o) => o.person_id !== args.advancerPersonId)
    .reduce((s, o) => s + Number(o.total_amount), 0);

  // Σ schon-an-Vercharterer-überwiesen pro Tranche (expense mit dieser tranche_id).
  const { data: expenseRows } = await supabase
    .from("transactions")
    .select("tranche_id, amount")
    .eq("trip_id", args.tripId)
    .eq("type", "expense")
    .is("deleted_at", null)
    .not("tranche_id", "is", null);
  const paidToAgencyByTranche = new Map<string, number>();
  for (const r of expenseRows ?? []) {
    if (r.tranche_id) {
      paidToAgencyByTranche.set(
        r.tranche_id,
        (paidToAgencyByTranche.get(r.tranche_id) ?? 0) + Number(r.amount),
      );
    }
  }

  const trancheItems: CharterReminderTranche[] = relevant.map((t) => {
    const pct = Number(t.percent);
    const sollAgency = round2((args.totalAmount * pct) / 100);
    const crewTotalDue = round2((crewSollTotal * pct) / 100);
    const crewPaid = round2(crewPaidByTranche.get(t.id) ?? 0);
    const paidAgency = round2(paidToAgencyByTranche.get(t.id) ?? 0);
    return {
      label: t.label,
      charter_due_date: formatDeDate(t.due_date),
      soll_to_agency: sollAgency,
      crew_paid_to_advancer: crewPaid,
      crew_total_due: crewTotalDue,
      paid_to_agency: paidAgency,
      remaining_to_agency: round2(sollAgency - paidAgency),
    };
  });

  const mail = renderCharterReminderMail({
    recipientName: person.display_name,
    tripName: args.tripName,
    tranches: trancheItems,
    appUrl: `${SITE_URL}/trips/${args.tripId}/prepayments`,
    isAutomated: args.isAutomated,
    tripType: args.tripType,
  });

  const result = await sendMail({
    to: priv.email,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    replyTo: args.replyTo,
  });
  if (!result.ok) return { ok: false, message: result.error, reason: "send_failed" };
  return { ok: true };
}

