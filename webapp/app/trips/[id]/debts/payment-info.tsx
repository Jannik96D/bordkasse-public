"use client";

import { ChevronDown, Copy, ExternalLink } from "lucide-react";
import { useToast } from "@/components/toast-provider";

export type PaymentInfoData = {
  weroId: string | null;
  accountHolder: string | null;
  /** Mit Leerzeichen, nur zur Anzeige. */
  ibanFormatted: string | null;
  iban: string | null;
  /** Deutsches Format ohne €, z. B. 12,50 */
  amount: string;
  reference: string;
  paypalUrl: string | null;
  /** GiroCode als data:-URL. */
  qr: string | null;
};

/** „So zahlst du": Wero, IBAN, PayPal und GiroCode der empfangenden Person. */
export function PaymentInfo({ toName, data }: { toName: string; data: PaymentInfoData }) {
  const { show } = useToast();
  const copy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      show(`${label} kopiert.`, { variant: "success" });
    } catch {
      show("Kopieren hat nicht geklappt. Bitte markiere den Text von Hand.", { variant: "error" });
    }
  };

  const row = (label: string, shown: string, value: string) => (
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0">
        <dt className="text-xs text-ink-soft">{label}</dt>
        <dd className="break-words font-medium tabular-nums">{shown}</dd>
      </div>
      <button
        type="button"
        onClick={() => copy(label, value)}
        aria-label={`${label} kopieren`}
        className="inline-flex min-h-touch min-w-touch shrink-0 items-center justify-center rounded-md text-primary hover:bg-paper"
      >
        <Copy className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );

  return (
    <details className="group mt-3 w-full rounded-md bg-paper-soft">
      <summary className="flex min-h-touch cursor-pointer items-center justify-between px-3 text-sm font-medium text-primary">
        So zahlst du an {toName}
        <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="space-y-3 border-t border-rule px-3 pb-3 pt-2 text-sm">
        {(data.weroId || data.iban) && (
          <dl className="space-y-1">
            {data.weroId && row("Wero", data.weroId, data.weroId)}
            {data.iban && data.accountHolder && row("Empfänger", data.accountHolder, data.accountHolder)}
            {data.iban && row("IBAN", data.ibanFormatted ?? data.iban, data.iban)}
            {row("Betrag", `${data.amount} €`, data.amount)}
            {row("Verwendungszweck", data.reference, data.reference)}
          </dl>
        )}
        {data.weroId && (
          <p className="text-xs text-ink-soft">
            Wero: In deiner Banking-App „Wero“ öffnen und die Nummer oder Adresse einfügen.
          </p>
        )}
        {data.paypalUrl && (
          <a
            href={data.paypalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-touch items-center gap-2 rounded-md border border-primary px-4 font-medium text-primary hover:bg-primary hover:text-paper"
          >
            Mit PayPal zahlen
            <ExternalLink className="h-4 w-4" aria-hidden />
          </a>
        )}
        {data.qr && (
          <div>
            {/* eslint-disable-next-line @next/next/no-img-element -- data:-URL, nichts zu optimieren */}
            <img
              src={data.qr}
              width={176}
              height={176}
              alt={`QR-Code für die Überweisung an ${toName}`}
              className="rounded-md border border-rule bg-white"
            />
            <p className="mt-1 text-xs text-ink-soft">
              Mit der Banking-App von einem anderen Gerät scannen oder als Screenshot dort öffnen.
            </p>
          </div>
        )}
      </div>
    </details>
  );
}
