import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { appOrigin } from "@/lib/auth/origin";
import { renderInvitationMail } from "@/lib/email/invitation-template";
import { resolveReplyTo } from "@/lib/email/reply-to";
import { sendMail } from "@/lib/email/send";
import { formatDate } from "@/lib/utils";

/** Hinweis im Formular, wenn die Person gespeichert ist, die Mail aber nicht rausging. */
export const INVITE_MAIL_FAILED_MSG =
  "Gespeichert, aber die Einladung konnte nicht verschickt werden. Die Person kann sich trotzdem mit ihrer E-Mail-Adresse auf der Login-Seite anmelden.";

/** Kurze Timeouts: der Versand hängt an der Formular-Antwort. */
const TIMEOUTS = { connectionTimeoutMs: 10_000, greetingTimeoutMs: 10_000, socketTimeoutMs: 20_000 };

/**
 * Schickt einer eingeladenen Person die Einladungsmail zum Törn.
 *
 * Aufrufer: `inviteMember` + `updateMember` (erste E-Mail eines Ghosts) in
 * lib/actions/trip-members.ts und `replaceMember` in lib/actions/prepayments.ts.
 * Rechte und Einladungs-Limit prüfen die Aufrufer.
 *
 * Läuft über den App-SMTP, nicht über GoTrue, und enthält keinen Login-Token.
 * Ein Konto wird hier NICHT angelegt: die Adresse steht in `persons_private`
 * und passiert damit die Login-Whitelist; `signInWithMagicLink` legt das Konto
 * beim ersten Login über `ensureAuthUser` mit Anker an.
 *
 * Wirft nie: das Mitglied ist beim Aufruf schon gespeichert.
 */
export async function sendInvitationMail(
  supabase: ReturnType<typeof createAdminClient>,
  args: { tripId: string; personId: string; email: string; actorPersonId: string },
): Promise<{ ok: boolean; message?: string }> {
  try {
    const [tripRes, personsRes, replyTo] = await Promise.all([
      supabase.from("trips").select("name, start_date, end_date, trip_type").eq("id", args.tripId).maybeSingle(),
      supabase.from("persons").select("id, display_name").in("id", [args.personId, args.actorPersonId]),
      resolveReplyTo(supabase, args.tripId, args.actorPersonId),
    ]);
    const trip = tripRes.data;
    if (tripRes.error || !trip) return { ok: false, message: "Törn nicht lesbar" };
    const nameOf = (id: string) =>
      (personsRes.data ?? []).find((p) => p.id === id)?.display_name as string | undefined;
    const other = trip.trip_type === "other";

    const mail = renderInvitationMail({
      recipientName: nameOf(args.personId) ?? "du",
      inviterName: nameOf(args.actorPersonId) ?? (other ? "Deine Reiseleitung" : "Dein Skipper"),
      tripName: trip.name,
      tripDates: `${formatDate(trip.start_date)} – ${formatDate(trip.end_date)}`,
      loginUrl: `${appOrigin()}/login`,
      tripType: other ? "other" : "sailing",
    });
    const res = await sendMail({ to: args.email, ...mail, replyTo }, TIMEOUTS);
    return res.ok ? { ok: true } : { ok: false, message: res.error };
  } catch (e) {
    // Keine Adresse ins Log.
    console.error("[bordkasse:invite]", (e as { code?: unknown })?.code ?? "unbekannt");
    return { ok: false, message: "Versand fehlgeschlagen" };
  }
}
