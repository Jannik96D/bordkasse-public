import { renderActionButton, renderHintBlock, renderMailShell, escapeHtml } from "./mail-shell";
import { cleanLine } from "@/lib/prepayments/payment-words";
import { tripVocab } from "@/lib/trip-vocab";

/** „Anna hat dir ihre Zahlungsdaten freigegeben". Bewusst OHNE die Daten: Mails lassen sich nicht zurückholen. */
export function renderPaymentReleaseMail(p: {
  recipientName: string;
  ownerName: string;
  tripName: string;
  appUrl: string;
  purpose?: "prepayment" | "settlement";
  tripType: "sailing" | "other";
}): { subject: string; html: string; text: string } {
  const owner = cleanLine(p.ownerName);
  const tripName = cleanLine(p.tripName);
  const subject = `${owner}: Zahlungsdaten für ${tripName}`;
  const before = p.purpose === "prepayment";
  const intro = `${owner} hat dir ${before ? "für deinen Anteil an" : "für die Abrechnung von"} „${tripName}“ Zahlungsdaten freigegeben. In der App siehst du unter „${before ? "Anzahlungen" : "Schulden"}“, wohin du überweist.`;
  const hint = `Aus Sicherheitsgründen stehen die Daten nur in der App und werden dort wieder gelöscht. Überweise am besten bald. Eine Mail, die im Namen der ${tripVocab(p.tripType).kitty} direkt eine IBAN nennt, ist nicht von uns.`;
  const body = `
            <tr>
              <td style="padding:32px 32px 8px 32px;">
                <p style="margin:0 0 12px 0;font-size:15px;line-height:1.55;color:#1A2533;">Hi ${escapeHtml(p.recipientName)},</p>
                <p style="margin:0;font-size:15px;line-height:1.55;color:#1A2533;">${escapeHtml(intro)}</p>
              </td>
            </tr>
${renderActionButton(p.appUrl, "Zahlungsdaten ansehen")}
${renderHintBlock(hint)}`;
  return {
    subject,
    html: renderMailShell({ title: subject, preheader: intro, subtitle: tripName, body }),
    text: `Hi ${p.recipientName},\n\n${intro}\n\n${p.appUrl}\n\n${hint}\n`,
  };
}
