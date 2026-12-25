/** Zahlungsplan-Zeilen, geteilt von Abrechnungsmail und Schulden-Erinnerung. */
import { escapeHtml, fmtEuro } from "./mail-shell";

export type DebtPayment = {
  weroId: string | null;
  accountHolder: string | null;
  /** Formatiert mit Leerzeichen. */
  iban: string | null;
  paypalUrl: string | null;
  reference: string;
  /** Content-ID des GiroCode-Anhangs. */
  qrCid: string | null;
};

export type DebtItem = {
  counterparty_name: string;
  amount: number;
  /** "owes" = du schuldest counterparty, "receives" = counterparty zahlt dir */
  direction: "owes" | "receives";
  /** Nur bei "owes": hinterlegte Zahlungsdaten der empfangenden Person. */
  payment?: DebtPayment;
};

function paymentHtml(p: DebtPayment): string {
  const row = (label: string, value: string) =>
    `<div style="margin-top:4px;"><span style="color:#587EA8;">${label}:</span> ${value}</div>`;
  const parts = [
    p.weroId ? row("Wero", escapeHtml(p.weroId)) : "",
    p.accountHolder ? row("Empfänger", escapeHtml(p.accountHolder)) : "",
    p.iban ? row("IBAN", `<span style="white-space:nowrap;">${escapeHtml(p.iban)}</span>`) : "",
    p.weroId || p.iban || p.paypalUrl ? row("Verwendungszweck", escapeHtml(p.reference)) : "",
    p.paypalUrl
      ? `<div style="margin-top:8px;"><a href="${escapeHtml(p.paypalUrl)}" style="color:#114884;text-decoration:underline;">Mit PayPal zahlen</a></div>`
      : "",
    p.qrCid
      ? `<div style="margin-top:10px;"><img src="cid:${escapeHtml(p.qrCid)}" alt="QR-Code für die Überweisung" width="160" height="160" style="display:block;width:160px;height:160px;border:0;"><span style="color:#587EA8;">Mit der Banking-App scannen</span></div>`
      : "",
  ].join("");
  return `<div style="margin-top:8px;padding-top:8px;border-top:1px solid #D6E1EE;font-size:13px;line-height:1.5;">${parts}</div>`;
}

export function renderDebtRows(debts: DebtItem[]): string {
  return debts
    .map((d) => {
      const line = d.direction === "owes"
        ? `Du zahlst <strong>${fmtEuro(d.amount)}</strong> an <strong>${escapeHtml(d.counterparty_name)}</strong>`
        : `<strong>${escapeHtml(d.counterparty_name)}</strong> zahlt dir <strong>${fmtEuro(d.amount)}</strong>`;
      return `
              <tr>
                <td style="padding:10px 14px;background-color:#F4F2EC;border-radius:6px;margin-bottom:6px;font-size:14px;color:#1A2533;">
                  ${line}${d.direction === "owes" && d.payment ? paymentHtml(d.payment) : ""}
                </td>
              </tr>
              <tr><td style="height:6px;line-height:6px;font-size:6px;">&nbsp;</td></tr>`;
    })
    .join("");
}

export function renderDebtText(debts: DebtItem[]): string {
  return debts
    .map((d) => {
      if (d.direction === "receives") return `  • ${d.counterparty_name} zahlt dir ${fmtEuro(d.amount)}`;
      const lines = [`  • Du zahlst ${fmtEuro(d.amount)} an ${d.counterparty_name}`];
      const p = d.payment;
      if (p?.weroId) lines.push(`    Wero: ${p.weroId}`);
      if (p?.iban) lines.push(`    Empfänger: ${p.accountHolder}`, `    IBAN: ${p.iban}`);
      if (p?.weroId || p?.iban || p?.paypalUrl) lines.push(`    Verwendungszweck: ${p.reference}`);
      if (p?.paypalUrl) lines.push(`    PayPal: ${p.paypalUrl}`);
      return lines.join("\n");
    })
    .join("\n");
}
