/** Zahlungsplan-Zeilen, geteilt von Abrechnungsmail und Schulden-Erinnerung. */
import { escapeHtml, fmtEuro } from "./mail-shell";

export type DebtItem = {
  counterparty_name: string;
  amount: number;
  /** "owes" = du schuldest counterparty, "receives" = counterparty zahlt dir */
  direction: "owes" | "receives";
};

export function renderDebtRows(debts: DebtItem[]): string {
  return debts
    .map((d) => {
      const line = d.direction === "owes"
        ? `Du zahlst <strong>${fmtEuro(d.amount)}</strong> an <strong>${escapeHtml(d.counterparty_name)}</strong>`
        : `<strong>${escapeHtml(d.counterparty_name)}</strong> zahlt dir <strong>${fmtEuro(d.amount)}</strong>`;
      return `
              <tr>
                <td style="padding:10px 14px;background-color:#F4F2EC;border-radius:6px;margin-bottom:6px;font-size:14px;color:#1A2533;">
                  ${line}
                </td>
              </tr>
              <tr><td style="height:6px;line-height:6px;font-size:6px;">&nbsp;</td></tr>`;
    })
    .join("");
}

export function renderDebtText(debts: DebtItem[]): string {
  return debts
    .map((d) =>
      d.direction === "owes"
        ? `  • Du zahlst ${fmtEuro(d.amount)} an ${d.counterparty_name}`
        : `  • ${d.counterparty_name} zahlt dir ${fmtEuro(d.amount)}`,
    )
    .join("\n");
}
