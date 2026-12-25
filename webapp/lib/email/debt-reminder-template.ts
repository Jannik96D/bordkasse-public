import { renderActionButton, renderHintBlock, renderMailShell, escapeHtml, fmtEuro } from "./mail-shell";
import { renderDebtRows, renderDebtText, type DebtItem } from "./debt-lines";
import { cleanLine } from "@/lib/prepayments/payment-words";
import { tripVocab } from "@/lib/trip-vocab";

export type DebtReminderMailParams = {
  recipientName: string;
  tripName: string;
  tripDates: string;
  /** Nur Überweisungen, die die Person selbst noch zahlt. */
  debts: DebtItem[];
  appUrl: string;
  tripType: "sailing" | "other";
};

/** Erinnerung eine Woche nach der Abrechnung. Betreff ohne Betrag (Spam-Muster, siehe payment-mail.ts). */
export function renderDebtReminderMail(p: DebtReminderMailParams): { html: string; text: string; subject: string } {
  const vocab = tripVocab(p.tripType);
  const tripName = cleanLine(p.tripName);
  const total = p.debts.reduce((s, d) => s + d.amount, 0);
  const subject = `Erinnerung: ${vocab.kitty} ${tripName}`;
  const intro = `In der ${vocab.kitty} für „${tripName}“ sind von dir noch ${fmtEuro(total)} offen.`;
  const hint =
    "Schon überwiesen? Dann hake die Zahlung in der App ab. Diese Erinnerung kommt nur einmal.";

  const body = `
            <tr>
              <td style="padding:32px 32px 8px 32px;">
                <h2 style="margin:0 0 12px 0;font-size:18px;font-weight:600;color:#1D4281;">
                  Noch offen
                </h2>
                <p style="margin:0 0 12px 0;font-size:15px;line-height:1.55;color:#1A2533;">Hi ${escapeHtml(p.recipientName)},</p>
                <p style="margin:0 0 12px 0;font-size:15px;line-height:1.55;color:#1A2533;">${escapeHtml(intro)}</p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  ${renderDebtRows(p.debts)}
                </table>
              </td>
            </tr>
${renderActionButton(p.appUrl, "Zahlung in der App abhaken")}
${renderHintBlock(hint)}`;

  return {
    subject,
    html: renderMailShell({ title: subject, preheader: intro, subtitle: `${tripName} · ${p.tripDates}`, body }),
    text: `Noch offen
${tripName} · ${p.tripDates}

Hi ${p.recipientName},

${intro}

${renderDebtText(p.debts)}

Abhaken: ${p.appUrl}

${hint}
`,
  };
}
