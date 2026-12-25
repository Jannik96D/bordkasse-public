"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireMember, requireSkipperOrAdmin } from "@/lib/auth/authz";
import { logAudit } from "@/lib/db/audit";
import { sendMails, type MailMessage } from "@/lib/email/send";
import { renderDebtSettledMail } from "@/lib/email/debt-settled-template";
import { renderDebtObserverMail } from "@/lib/email/debt-observer-template";
import { sendPushToPersons } from "@/lib/notify/web-push";
import { pushRecipients } from "@/lib/notify/recipients";
import { debtSettledPush } from "@/lib/notify/payloads";
import { formatDate } from "@/lib/utils";
import { appOrigin } from "@/lib/auth/origin";
import { resolveReplyTo } from "@/lib/email/reply-to";
import { deleteSettledPaymentDetails } from "@/lib/payments/retention";
import { withinActionLimit } from "@/lib/auth/action-rate-limit";

const ToggleSchema = z.object({
  trip_id: z.string().uuid(),
  from_person_id: z.string().uuid(),
  to_person_id: z.string().uuid(),
  amount: z.number().positive(),
  settled: z.boolean(),
  settlement_id: z.string().uuid().optional(),
});

/**
 * Markiert eine Überweisung als bezahlt (oder hebt die Markierung auf).
 * Ein Häkchen ist eine echte Zahlung (Migration 0068): es senkt die Salden,
 * `simplify_debts` liefert danach nur noch den Rest. Aufheben geht über die ID
 * der Zahlung.
 *
 * BEWUSST NICHT durch `assertTripNotArchived` (Sanierungsplan D3) geschützt:
 * ein Törn kann archiviert werden, bevor alle Zahlungen geflossen sind.
 */
export async function toggleDebtSettled(input: {
  tripId: string;
  fromPersonId: string;
  toPersonId: string;
  amount: number;
  settled: boolean;
  /** Pflicht beim Aufheben. */
  settlementId?: string;
}): Promise<{
  ok: boolean;
  message?: string;
  mailsSent?: number;
  mailsFailed?: number;
  /**
   * false = es ging bewusst KEINE Benachrichtigung raus (Häkchen war schon
   * gesetzt, Limit `debt-mail` erreicht oder Versand abgebrochen) — die UI
   * zeigt dann neutral „Als bezahlt markiert" statt „… benachrichtigt".
   */
  notified?: boolean;
}> {
  const parsed = ToggleSchema.safeParse({
    trip_id: input.tripId,
    from_person_id: input.fromPersonId,
    to_person_id: input.toPersonId,
    amount: input.amount,
    settled: input.settled,
    settlement_id: input.settlementId,
  });
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Ungültige Eingabe." };
  }
  const { trip_id, from_person_id, to_person_id, amount, settled, settlement_id } = parsed.data;

  // Wer zahlt oder das Geld bekommt, hakt selbst ab. Skipper, Co-Skipper und
  // Admin dürfen es stellvertretend: zwischen zwei Personen ohne Login könnte
  // es sonst niemand, und der Törn würde nie automatisch gelöscht. Beide
  // Seiten bekommen dann eine Mail mit dem Namen der abhakenden Person.
  const lead = await requireSkipperOrAdmin(trip_id);
  const auth = lead.ok ? lead : await requireMember(trip_id);
  if (!auth.ok) return { ok: false, message: auth.message };
  const forbidden = {
    ok: false,
    message: "Das Häkchen setzen nur die beiden Beteiligten oder die Leitung.",
  };
  if (!lead.ok && auth.personId !== from_person_id && auth.personId !== to_person_id) {
    return forbidden;
  }

  const supabase = createAdminClient();

  // Bezahlt-Toggle erst freigegeben, wenn der Skipper die Abrechnung
  // offiziell verschickt hat — vorher würden Crewmitglieder voreilig
  // Häkchen setzen bevor alle Buchungen drin sind.
  const { data: tripState } = await supabase
    .from("trips")
    .select("settlement_announced_at")
    .eq("id", trip_id)
    .maybeSingle();
  if (!tripState?.settlement_announced_at) {
    return {
      ok: false,
      message: "Die Abrechnung wurde vom Skipper noch nicht verschickt. Bezahlt-Häkchen sind erst danach freigegeben.",
    };
  }

  if (settled) {
    // Fund S-6: from/to/amount kommen aus dem Formular. `settle_debt` bucht
    // nur, was simplify_debts gerade wirklich verlangt (reale Schuld, nur
    // Törn-Crew, kanonischer Betrag) — unter einer Törn-Sperre, damit zwei
    // gleichzeitige Klicks nicht doppelt buchen.
    const { data: rows, error } = await supabase.rpc("settle_debt", {
      p_trip_id: trip_id,
      p_from: from_person_id,
      p_to: to_person_id,
      p_amount: amount,
      p_by: auth.personId,
    });
    if (error) {
      console.error("[bordkasse:db]", error.message);
      return { ok: false, message: "Bezahlt-Status konnte nicht gespeichert werden. Bitte erneut versuchen." };
    }
    const row = ((rows ?? []) as Array<{ id: string; amount: number | string }>)[0];
    if (!row) {
      // Schon abgehakt (Doppelklick, veraltete Seite): kein Fehler, keine zweite Mail.
      const { data: done } = await supabase
        .from("settled_debts")
        .select("id")
        .eq("trip_id", trip_id)
        .eq("from_person_id", from_person_id)
        .eq("to_person_id", to_person_id)
        .eq("amount", amount)
        .eq("applies", true);
      if (done && done.length > 0) {
        revalidateMoneyPaths(trip_id);
        return { ok: true, mailsSent: 0, mailsFailed: 0, notified: false };
      }
      return {
        ok: false,
        message: "Diese Schuld gibt es nicht (mehr). Lade die Seite neu und versuche es erneut.",
      };
    }
    const settledAmount = Number(row.amount);
    await logAudit(supabase, {
      table_name: "settled_debts",
      operation: "INSERT",
      record_id: row.id,
      trip_id,
      actor_person_id: auth.personId,
      payload: { from_person_id, to_person_id, amount: settledAmount },
    });

    // Hat die empfangende Person jetzt alles, braucht niemand mehr ihre IBAN.
    await deleteSettledPaymentDetails(supabase, to_person_id);

    // Beide Seiten per Mail benachrichtigen: Schuldner bekommt eine
    // Bestätigung, Gläubiger den Hinweis „X hat seine Zahlung abgehakt —
    // bitte prüfen". Fehler beim Mailversand brechen den Toggle nicht ab,
    // werden nur geloggt — die Zähler reicht der Toggle an die UI durch,
    // damit ein Teilfehler sichtbar wird (Toast „1 Mail nicht zugestellt").
    let mailsSent = 0;
    let mailsFailed = 0;
    let notified = false;
    // Slice 10: „bezahlt → offen → bezahlt" wäre ein echter Wechsel und würde
    // jedes Mal mailen. Deshalb zusätzlich 10 Benachrichtigungen pro Stunde je
    // (Akteur, Törn); darüber wird das Häkchen trotzdem gespeichert, nur
    // Mail/Push entfallen (neutral, kein Fehler). Fail-open bei DB-Fehler.
    const notifyAllowed = await withinActionLimit(`debt-mail:${auth.personId}:${trip_id}`, 10, 60 * 60);
    try {
      if (!notifyAllowed) throw new Error("debt-mail-limit");
      const res = await sendDebtSettledMails(supabase, {
        tripId: trip_id,
        fromPersonId: from_person_id,
        toPersonId: to_person_id,
        amount: settledAmount,
        actorPersonId: auth.personId,
      });
      mailsSent = res.sent;
      mailsFailed = res.failed;
      notified = true;
    } catch (e) {
      if (e instanceof Error && e.message === "debt-mail-limit") {
        console.warn("[bordkasse:debt-settled-mail] Limit erreicht, keine Benachrichtigung");
      } else {
        console.error("[bordkasse:debt-settled-mail]", e);
      }
    }

    revalidateMoneyPaths(trip_id);
    return { ok: true, mailsSent, mailsFailed, notified };
  } else {
    if (!settlement_id) return { ok: false, message: "Zahlung nicht gefunden. Bitte Seite neu laden." };
    const { data: existing, error: readError } = await supabase
      .from("settled_debts")
      .select("id, from_person_id, to_person_id, amount")
      .eq("id", settlement_id)
      .eq("trip_id", trip_id)
      .maybeSingle();
    if (readError) {
      console.error("[bordkasse:db]", readError.message);
      return { ok: false, message: "Bezahlt-Status konnte nicht entfernt werden. Bitte erneut versuchen." };
    }
    if (existing) {
      // Berechtigung gegen die Zeile prüfen, nicht gegen die Formularwerte.
      if (!lead.ok && auth.personId !== existing.from_person_id && auth.personId !== existing.to_person_id) {
        return forbidden;
      }
      const { error } = await supabase.from("settled_debts").delete().eq("id", existing.id).eq("trip_id", trip_id);
      if (error) {
        console.error("[bordkasse:db]", error.message);
        return { ok: false, message: "Bezahlt-Status konnte nicht entfernt werden. Bitte erneut versuchen." };
      }
      await logAudit(supabase, {
        table_name: "settled_debts",
        operation: "DELETE",
        record_id: existing.id,
        trip_id,
        actor_person_id: auth.personId,
        payload: {
          from_person_id: existing.from_person_id,
          to_person_id: existing.to_person_id,
          amount: Number(existing.amount),
        },
      });
    }
  }

  revalidateMoneyPaths(trip_id);
  return { ok: true };
}

/** Ein Häkchen ändert Salden: Schulden, Bilanz und Törn-Übersicht neu laden. */
function revalidateMoneyPaths(tripId: string) {
  revalidatePath(`/trips/${tripId}`);
  revalidatePath(`/trips/${tripId}/debts`);
  revalidatePath(`/trips/${tripId}/balance`);
}

/**
 * Schickt nach einem positiven Bezahlt-Toggle die Mails:
 *   - an den Schuldner (Bestätigung „Du hast abgehakt")
 *   - an den Gläubiger (Hinweis „X hat seine Zahlung abgehakt")
 *   - bei Admin-/Dritt-Aktion zusätzlich an Skipper und Vorstrecker, sofern
 *     sie nicht ohnehin Schuldner oder Gläubiger sind — sie müssen wissen,
 *     dass jemand anders in ihrem Tripkontext geklickt hat.
 *
 * Greift via Admin-Client direkt auf `persons` + `persons_private`, weil
 * der Server-Action-Pfad ohnehin Service-Role nutzt (siehe lib/auth/authz.ts).
 * Fehlt eine Mail-Adresse, wird die jeweilige Mail einfach übersprungen.
 *
 * Der Wortlaut hängt davon ab, **wer** das Häkchen tatsächlich gesetzt hat
 * (`actorPersonId`):
 *   - Schuldner selbst    → Bestätigung „du hast deine Zahlung gemeldet"
 *   - Gläubiger selbst    → Bestätigung „du hast Empfang bestätigt"
 *   - dritte Person (Admin/Skipper/Vorstrecker) → neutrales „X hat abgehakt"
 *     plus Co-Empfänger Skipper + Vorstrecker als Info.
 */
async function sendDebtSettledMails(
  supabase: ReturnType<typeof createAdminClient>,
  args: {
    tripId: string;
    fromPersonId: string;
    toPersonId: string;
    amount: number;
    actorPersonId: string;
  },
): Promise<{ sent: number; failed: number }> {
  const [{ data: trip }, { data: plan }] = await Promise.all([
    supabase
      .from("trips")
      .select("name, start_date, end_date, skipper_id, trip_type")
      .eq("id", args.tripId)
      .maybeSingle(),
    supabase
      .from("prepayment_plan")
      .select("advancer_person_id")
      .eq("trip_id", args.tripId)
      .maybeSingle(),
  ]);
  if (!trip) return { sent: 0, failed: 0 };

  const advancerPersonId = plan?.advancer_person_id ?? trip.skipper_id;

  const actorRole: "debtor" | "creditor" | "other" =
    args.actorPersonId === args.fromPersonId
      ? "debtor"
      : args.actorPersonId === args.toPersonId
        ? "creditor"
        : "other";

  // Empfänger-Liste: immer Schuldner + Gläubiger. Bei "other"-Actor zusätzlich
  // Skipper und Vorstrecker, sofern sie nicht ohnehin schon drin sind. Sie
  // bekommen eine separate neutrale „Observer"-Mail (kein „Zahlung an DICH"-
  // Wortlaut, sondern „Schuld zwischen A und B abgehakt").
  type Recipient = { personId: string; role: "debtor" | "creditor" | "observer" };
  const recipients: Recipient[] = [
    { personId: args.fromPersonId, role: "debtor" },
    { personId: args.toPersonId, role: "creditor" },
  ];
  if (actorRole === "other") {
    const co = new Set([trip.skipper_id, advancerPersonId]);
    co.delete(args.fromPersonId);
    co.delete(args.toPersonId);
    co.delete(args.actorPersonId); // dem Actor selbst keine "Info"-Kopie
    for (const personId of co) {
      recipients.push({ personId, role: "observer" });
    }
  }

  const ids = Array.from(
    new Set([
      args.fromPersonId,
      args.toPersonId,
      args.actorPersonId,
      trip.skipper_id,
      advancerPersonId,
    ]),
  );

  const { data: personsRaw } = await supabase
    .from("persons")
    .select("id, display_name")
    .in("id", ids);
  const nameById = new Map<string, string>();
  for (const p of personsRaw ?? []) nameById.set(p.id, p.display_name);

  const recipientIds = recipients.map((r) => r.personId);
  const { data: privsRaw } = await supabase
    .from("persons_private")
    .select("person_id, email")
    .in("person_id", recipientIds);
  const emailById = new Map<string, string>();
  for (const p of privsRaw ?? []) if (p.email) emailById.set(p.person_id, p.email);

  const debtorName = nameById.get(args.fromPersonId) ?? "die zahlende Person";
  const creditorName = nameById.get(args.toPersonId) ?? "die empfangende Person";
  const actorName = nameById.get(args.actorPersonId) ?? "Skipper";
  const tripDates = `${formatDate(trip.start_date)} – ${formatDate(trip.end_date)}`;
  const tripType: "sailing" | "other" = trip.trip_type === "other" ? "other" : "sailing";
  const appUrl = `${appOrigin()}/trips/${args.tripId}/debts`;

  // Dedup: pro Person-ID nur EINE Mail (falls jemand sowohl Skipper als
  // auch Vorstrecker und gleichzeitig Schuldner ist → erste Rolle gewinnt).
  // Erst alle Mails aufbauen (Observer- bzw. debt-settled-Template), dann in
  // EINEM gepoolten Batch nebenläufig verschicken (Fund E-5).
  const replyTo = await resolveReplyTo(supabase, args.tripId, args.actorPersonId);
  const seen = new Set<string>();
  const jobs: { personId: string; message: MailMessage }[] = [];

  for (const r of recipients) {
    if (seen.has(r.personId)) continue;
    seen.add(r.personId);
    const email = emailById.get(r.personId);
    // Empfänger ohne Mail-Adresse (z. B. Ghost-Crew) wird still übersprungen,
    // zählt NICHT als Fehler. Nur echte Zustell-Fehler zählen.
    if (!email) continue;

    const recipientName = nameById.get(r.personId) ?? "Crewmitglied";

    // Observer-Pfad (neutraler Info-Mailtext): Skipper/Vorstrecker, die
    // weder Schuldner noch Gläubiger sind, bekommen eine separate Mail mit
    // „Schuld zwischen A und B abgehakt"-Wortlaut. Die normale
    // debt-settled-Mail würde sie sonst irreführend als „Gläubiger" /
    // „Schuldner" adressieren.
    const rendered =
      r.role === "observer"
        ? renderDebtObserverMail({
            recipientName,
            // Jeder Observer ist garantiert Skipper oder Vorstrecker; bei
            // Personalunion gewinnt „skipper".
            recipientReason: r.personId === trip.skipper_id ? "skipper" : "advancer",
            actorName,
            debtorName,
            creditorName,
            amount: args.amount,
            tripName: trip.name,
            tripDates,
            appUrl,
            tripType,
          })
        : renderDebtSettledMail({
            recipientName,
            recipientRole: r.role,
            actorRole,
            actorName,
            debtorName,
            creditorName,
            amount: args.amount,
            tripName: trip.name,
            tripDates,
            appUrl,
            tripType,
          });
    jobs.push({
      personId: r.personId,
      message: { to: email, subject: rendered.subject, html: rendered.html, text: rendered.text, replyTo },
    });
  }

  const results = await sendMails(jobs.map((j) => j.message));
  let sent = 0;
  let failed = 0;
  results.forEach((res, i) => {
    if (res.ok) sent += 1;
    else {
      failed += 1;
      // PII (Mail-Adresse) bewusst NICHT loggen.
      console.error("[bordkasse:debt-settled-mail] failed", { person_id: jobs[i].personId, error: res.error });
    }
  });

  // Push (additiv zur Mail) — nur an die direkt Beteiligten (Schuldner /
  // Gläubiger), NIE an Observer und nie an den Auslöser selbst. Schuldner und
  // Gläubiger bekommen unterschiedlichen Text, daher pro Empfänger ein Push —
  // die (max. 2) Calls laufen nebenläufig (Fund E-5).
  await Promise.all(
    pushRecipients([args.fromPersonId, args.toPersonId], { excludeActorId: args.actorPersonId }).map((pid) =>
      sendPushToPersons(
        supabase,
        [pid],
        debtSettledPush({
          recipientRole: pid === args.fromPersonId ? "debtor" : "creditor",
          actorRole,
          actorName,
          amount: args.amount,
          tripId: args.tripId,
          fromPersonId: args.fromPersonId,
          toPersonId: args.toPersonId,
        }),
      ),
    ),
  );

  return { sent, failed };
}

