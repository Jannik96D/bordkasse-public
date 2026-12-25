import "server-only";
import type { MailAttachment } from "./send";
import type { DebtPayment } from "./debt-lines";
import { formatIban, paymentReference, paypalUrl, type PaymentDetails } from "@/lib/payments/details";
import { giroCodePng } from "@/lib/payments/qr";

/**
 * Zahlungswege für EINE Überweisung in einer Mail: Wero, IBAN, PayPal-Link und der
 * GiroCode als eingebettetes Bild (cid — data:-URLs blockiert z. B. Gmail).
 */
export async function buildDebtPayment(
  details: PaymentDetails | undefined,
  args: { amount: number; tripName: string; payerName: string; cid: string },
): Promise<{ payment?: DebtPayment; attachments: MailAttachment[] }> {
  if (!details) return { attachments: [] };
  const reference = paymentReference(args.tripName, args.payerName);
  const png = await giroCodePng(details, args.amount, reference);
  const cid = `${args.cid}@bordkasse`;
  return {
    payment: {
      weroId: details.weroId,
      accountHolder: details.iban ? details.accountHolder : null,
      iban: details.iban ? formatIban(details.iban) : null,
      paypalUrl: details.paypalHandle ? paypalUrl(details.paypalHandle, args.amount) : null,
      reference,
      qrCid: png ? cid : null,
    },
    attachments: png ? [{ filename: "girocode.png", content: png, cid, contentType: "image/png" }] : [],
  };
}
