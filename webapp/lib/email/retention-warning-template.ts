import { renderActionButton, renderHintBlock, renderMailShell, escapeHtml, fmtEuro } from "./mail-shell";
import { cleanLine } from "@/lib/prepayments/payment-words";
import { tripVocab } from "@/lib/trip-vocab";

export type RetentionWarningParams = {
  recipientName: string;
  tripName: string;
  tripDates: string;
  tripType: "sailing" | "other";
  /** Löschtag, fertig formatiert. */
  deleteOn: string;
  settlementAnnounced: boolean;
  /** Bordkasse-Salden (+ = bekommt noch, − = zahlt noch). */
  balances: { name: string; balance: number }[];
  /** Anzahlung und weitere Zahlungen: eingezahlt und Soll je Person. */
  prepayments: { name: string; paid: number; soll: number }[];
  /** Gemeldete, noch nicht bestätigte Einzahlungen. */
  pending: { name: string; amount: number }[];
  /** Offene Überweisungen aus simplify_debts. */
  debts: { from: string; to: string; amount: number }[];
  appUrl: string;
};

const saldo = (n: number) =>
  n > 0.005 ? `bekommt noch ${fmtEuro(n)}` : n < -0.005 ? `zahlt noch ${fmtEuro(-n)}` : "ausgeglichen";

/** Letzter Stand an die Leitung, bevor ein nicht abgeschlossener Törn gelöscht wird. */
export function renderRetentionWarningMail(p: RetentionWarningParams): { html: string; text: string; subject: string } {
  const vocab = tripVocab(p.tripType);
  const tripName = cleanLine(p.tripName);
  const subject = `${tripName}: Daten werden am ${p.deleteOn} gelöscht`;
  const reason = p.settlementAnnounced ? "Es sind noch nicht alle Zahlungen abgehakt." : "Die Abrechnung wurde noch nicht verschickt.";
  const intro = `„${tripName}“ ist lange vorbei, aber noch nicht abgeschlossen: ${reason} Am ${p.deleteOn} löscht die App die personenbezogenen Daten automatisch, auch wenn dann noch etwas offen ist. Hier ist der heutige Stand für dich.`;
  const extension = p.settlementAnnounced ? "" : " Verschickst du die Abrechnung noch, gilt eine neue Frist: 3 Monate ab dem Versand.";
  const hint = `Bis dahin kannst du alles noch in der App ansehen und abschließen.${extension} Sind die Abrechnung verschickt und alle Zahlungen abgehakt, wird in der folgenden Nacht gelöscht. Die Statistik bleibt ohne Personenbezug erhalten. Diese Mail enthält Daten der ${vocab.crew}: Bitte lösche sie, wenn du sie nicht mehr brauchst.`;

  const sections: { title: string; lines: string[] }[] = [
    { title: `Stand ${vocab.kitty}`, lines: p.balances.map((b) => `${b.name}: ${saldo(b.balance)}`) },
    {
      title: "Offene Zahlungen",
      lines: p.debts.length ? p.debts.map((d) => `${d.from} zahlt ${fmtEuro(d.amount)} an ${d.to}`) : ["Keine"],
    },
  ];
  if (p.prepayments.length > 0) {
    sections.push({
      title: "Anzahlung und weitere Zahlungen",
      lines: p.prepayments.map((x) => `${x.name}: ${fmtEuro(x.paid)} von ${fmtEuro(x.soll)} eingezahlt`),
    });
  }
  if (p.pending.length > 0) {
    sections.push({
      title: "Gemeldet, aber nicht bestätigt",
      lines: p.pending.map((x) => `${x.name}: ${fmtEuro(x.amount)}`),
    });
  }

  const body = `
            <tr>
              <td style="padding:32px 32px 8px 32px;">
                <h2 style="margin:0 0 12px 0;font-size:18px;font-weight:600;color:#1D4281;">Letzter Stand vor der Löschung</h2>
                <p style="margin:0 0 12px 0;font-size:15px;line-height:1.55;color:#1A2533;">Hi ${escapeHtml(p.recipientName)},</p>
                <p style="margin:0 0 12px 0;font-size:15px;line-height:1.55;color:#1A2533;">${escapeHtml(intro)}</p>
${sections
  .map(
    (s) => `                <h3 style="margin:16px 0 6px 0;font-size:15px;font-weight:600;color:#1D4281;">${escapeHtml(s.title)}</h3>
                <p style="margin:0;font-size:14px;line-height:1.7;color:#1A2533;">${s.lines.map(escapeHtml).join("<br>")}</p>`,
  )
  .join("\n")}
              </td>
            </tr>
${renderActionButton(p.appUrl, "In der App ansehen")}
${renderHintBlock(hint)}`;

  return {
    subject,
    html: renderMailShell({ title: subject, preheader: reason, subtitle: `${tripName} · ${p.tripDates}`, body }),
    text: `Letzter Stand vor der Löschung
${tripName} · ${p.tripDates}

Hi ${p.recipientName},

${intro}

${sections.map((s) => `${s.title}\n${s.lines.map((l) => `  • ${l}`).join("\n")}`).join("\n\n")}

In der App ansehen: ${p.appUrl}

${hint}
`,
  };
}
