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
  /** Nicht abgehakte Überweisungen aus simplify_debts. */
  debts: { from: string; to: string; amount: number }[];
  /** Nicht als eingezahlt bestätigte Anzahlungen und weitere Zahlungen, `pending` = davon
   *  gemeldet, `extra` = gemeldet, ohne dass dort noch etwas offen ist. */
  openPrepayments: { name: string; amount: number; pending: number; extra: number }[];
  appUrl: string;
};

/** Nicht abgehakte Zahlungen an die Leitung, bevor ein nicht abgeschlossener Törn gelöscht wird. */
export function renderRetentionWarningMail(p: RetentionWarningParams): { html: string; text: string; subject: string } {
  const vocab = tripVocab(p.tripType);
  const tripName = cleanLine(p.tripName);
  const subject = `${tripName}: Daten werden am ${p.deleteOn} gelöscht`;
  const hasOpen = p.debts.length > 0 || p.openPrepayments.length > 0;
  const reason = !p.settlementAnnounced
    ? "Die Abrechnung wurde noch nicht verschickt."
    : hasOpen
      ? "Es sind noch nicht alle Zahlungen abgehakt."
      : "Die Daten sind noch gespeichert.";
  const intro = `„${tripName}“ ist lange vorbei, aber noch nicht abgeschlossen: ${reason} Am ${p.deleteOn} löscht die App die personenbezogenen Daten automatisch, auch wenn dann noch etwas offen ist.`;
  const note = hasOpen
    ? "Diese Zahlungen sind unklar, weil sie noch nicht abgehakt oder bestätigt sind. Vielleicht ist das Geld schon angekommen:"
    : "Unklare Zahlungen gibt es keine.";
  const extension = p.settlementAnnounced ? "" : " Verschickst du die Abrechnung noch, gilt eine neue Frist: 3 Monate ab dem Versand.";
  const hint = `Bis dahin kannst du alles noch in der App ansehen und abschließen.${extension} Sind die Abrechnung verschickt und alle Zahlungen abgehakt, wird in der folgenden Nacht gelöscht. Die Statistik bleibt ohne Personenbezug erhalten. Diese Mail enthält Daten der ${vocab.crew}: Bitte lösche sie, wenn du sie nicht mehr brauchst.`;

  const sections: { title: string; lines: string[] }[] = [];
  if (p.debts.length > 0) {
    sections.push({
      title: `${vocab.kitty}: noch nicht abgehakt`,
      lines: p.debts.map((d) => `${d.from} an ${d.to}: ${fmtEuro(d.amount)}`),
    });
  }
  if (p.openPrepayments.length > 0) {
    sections.push({
      title: "Anzahlung und weitere Zahlungen: noch nicht bestätigt",
      lines: p.openPrepayments.flatMap((o) => [
        ...(o.amount > 0.005
          ? [`${o.name}: ${fmtEuro(o.amount)}${o.pending > 0.005 ? ` (davon gemeldet: ${fmtEuro(o.pending)})` : ""}`]
          : []),
        ...(o.extra > 0.005 ? [`${o.name}: ${fmtEuro(o.extra)} zusätzlich gemeldet`] : []),
      ]),
    });
  }

  const body = `
            <tr>
              <td style="padding:32px 32px 8px 32px;">
                <h2 style="margin:0 0 12px 0;font-size:18px;font-weight:600;color:#1D4281;">Unklare Zahlungen vor der Löschung</h2>
                <p style="margin:0 0 12px 0;font-size:15px;line-height:1.55;color:#1A2533;">Hi ${escapeHtml(p.recipientName)},</p>
                <p style="margin:0 0 12px 0;font-size:15px;line-height:1.55;color:#1A2533;">${escapeHtml(intro)}</p>
                <p style="margin:0 0 12px 0;font-size:15px;line-height:1.55;color:#1A2533;">${escapeHtml(note)}</p>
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
    text: `Unklare Zahlungen vor der Löschung
${tripName} · ${p.tripDates}

Hi ${p.recipientName},

${intro}

${note}

${sections.map((s) => `${s.title}\n${s.lines.map((l) => `  • ${l}`).join("\n")}`).join("\n\n")}

In der App ansehen: ${p.appUrl}

${hint}
`,
  };
}
