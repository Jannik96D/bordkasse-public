"use client";

import { ChevronDown, Copy, Download, ExternalLink } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { loadPaymentInfo, loadPrepaymentInfo, type PaymentInfoData } from "@/lib/actions/payment-details";
import { pngFile, qrFileName, saveImage } from "@/lib/payments/save-image";
import { useToast } from "@/components/toast-provider";

/** „So zahlst du": Wero, IBAN, PayPal und GiroCode der empfangenden Person. */
export function PaymentInfo({
  tripId, from, toName, label,
}: {
  tripId: string;
  /** Schuld nach der Abrechnung oder offener Anteil davor ("plan" bzw. ID der weiteren Zahlung). */
  from: { debtTo: string } | { prepayment: string };
  toName: string;
  /** Wofür, z. B. „1. Anzahlung". */
  label?: string;
}) {
  const debtTo = "debtTo" in from ? from.debtTo : null;
  const source = "prepayment" in from ? from.prepayment : "";
  const { show } = useToast();
  // Erst beim Aufklappen vom Server: im Seiten-HTML stünden sie im Offline-Cache.
  const [data, setData] = useState<PaymentInfoData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const load = useCallback(async () => {
    const res = await (debtTo ? loadPaymentInfo(tripId, debtTo) : loadPrepaymentInfo(tripId, source)).catch(() => null);
    // Inzwischen wieder zugeklappt? Dann nichts anzeigen und nichts behalten.
    if (!detailsRef.current?.open) return;
    if (res?.ok) setData(res.data);
    else setError(res?.message ?? "Keine Verbindung. Bitte klappe es gleich noch einmal auf.");
  }, [tripId, debtTo, source]);

  // Schon vor der Hydration aufgeklappt (langsames Handy): das toggle-Ereignis
  // ist dann verloren, sonst bliebe es bei „Lade …".
  useEffect(() => {
    if (detailsRef.current?.open) void load();
  }, [load]);

  const copy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      show(`${label} kopiert.`, { variant: "success" });
    } catch {
      show("Kopieren hat nicht geklappt. Bitte markiere den Text von Hand.", { variant: "error" });
    }
  };

  const saveQr = async (qr: string) => {
    try {
      if (await saveImage(pngFile(qr, qrFileName(toName)))) show("QR-Code gespeichert.", { variant: "success" });
    } catch {
      show("Speichern hat nicht geklappt. Mach stattdessen einen Screenshot.", { variant: "error" });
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
    <details
      ref={detailsRef}
      onToggle={(e) => {
        // Beim Zuklappen vergessen, beim Aufklappen den aktuellen Betrag holen.
        setError(null);
        if (e.currentTarget.open) void load();
        else setData(null);
      }}
      className="group mt-3 w-full rounded-md bg-paper-soft">
      <summary className="flex min-h-touch cursor-pointer items-center justify-between px-3 text-sm font-medium text-primary">
        So zahlst du an {toName}{label ? `: ${label}` : ""}
        <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      {!data && (
        <p className={`border-t border-rule px-3 py-3 text-sm ${error ? "text-danger" : "text-ink-soft"}`} role={error ? "alert" : "status"}>
          {error ?? "Lade …"}
        </p>
      )}
      {data && (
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
            <button
              type="button"
              onClick={() => saveQr(data.qr!)}
              className="mt-2 inline-flex min-h-touch items-center gap-2 rounded-md border border-primary px-4 font-medium text-primary hover:bg-primary hover:text-paper"
            >
              <Download className="h-4 w-4" aria-hidden />
              QR-Code als Bild speichern
            </button>
            <p className="mt-1 text-xs text-ink-soft">
              Öffne das Bild danach in deiner Banking-App, meist unter „QR-Code“ oder „Fotoüberweisung“.
              Lösche es, wenn du überwiesen hast: Es enthält die IBAN.
            </p>
          </div>
        )}
        {/* Feste Reihenfolge: Wero zuerst, PayPal immer zuletzt. */}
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
      </div>
      )}
    </details>
  );
}
