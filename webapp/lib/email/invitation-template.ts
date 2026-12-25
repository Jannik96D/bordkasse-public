/**
 * Einladung in die Crew. Der Knopf führt auf die Login-Seite, NICHT zu einem
 * Login-Link: der gilt nur 60 Minuten, und eine Einladung wird oft erst am
 * Abend gelesen. So läuft die Mail nie ab und enthält nichts, womit sich eine
 * dritte Person anmelden könnte (weitergeleitete Mail, Link-Scanner).
 */
import { renderActionButton, renderHintBlock, renderMailShell, escapeHtml } from "./mail-shell";
import { cleanLine } from "@/lib/prepayments/payment-words";
import { tripVocab } from "@/lib/trip-vocab";

export type InvitationMailParams = {
  recipientName: string;
  inviterName: string;
  tripName: string;
  tripDates: string;
  loginUrl: string;
  tripType: "sailing" | "other";
};

export function renderInvitationMail(p: InvitationMailParams): { html: string; text: string; subject: string } {
  const vocab = tripVocab(p.tripType);
  const tripName = cleanLine(p.tripName);
  const inviter = cleanLine(p.inviterName);
  const recipient = cleanLine(p.recipientName);
  const subject = `${inviter} hat dich eingeladen: ${tripName}`;
  const intro =
    p.tripType === "other"
      ? `${inviter} hat dich zur Reise „${tripName}“ eingeladen. In der ${vocab.kitty} siehst du, wer was bezahlt hat, und trägst deine eigenen Ausgaben ein.`
      : `${inviter} hat dich zum Törn „${tripName}“ eingeladen. In der ${vocab.kitty} siehst du, wer was bezahlt hat, und trägst deine eigenen Ausgaben ein.`;
  const steps =
    "Tippe auf „Jetzt anmelden“ und gib die E-Mail-Adresse ein, an die diese Einladung ging. Du bekommst dann einen Login-Link. Ein Passwort brauchst du nicht.";
  const hint = `Die Einladung läuft nicht ab. Du kennst ${inviter} nicht? Dann ignoriere diese Mail.`;

  const p15 = "margin:0 0 12px 0;font-size:15px;line-height:1.55;color:#1A2533;";
  const body = `
            <tr>
              <td style="padding:32px 32px 8px 32px;">
                <h2 style="margin:0 0 12px 0;font-size:18px;font-weight:600;color:#1D4281;">
                  Du bist eingeladen
                </h2>
                <p style="${p15}">Hi ${escapeHtml(recipient)},</p>
                <p style="${p15}">${escapeHtml(intro)}</p>
                <p style="${p15}">${escapeHtml(steps)}</p>
              </td>
            </tr>
${renderActionButton(p.loginUrl, "Jetzt anmelden")}
${renderHintBlock(hint)}`;

  const html = renderMailShell({
    title: subject,
    preheader: intro,
    subtitle: `${tripName} · ${p.tripDates}`,
    body,
  });
  const text = `Du bist eingeladen
${tripName} · ${p.tripDates}

Hi ${recipient},

${intro}

${steps}

Jetzt anmelden: ${p.loginUrl}

${hint}
`;
  return { html, text, subject };
}
