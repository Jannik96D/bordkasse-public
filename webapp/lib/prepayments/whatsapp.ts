/**
 * Render-Helper für WhatsApp-Texte zur Anzahlungs-Erinnerung.
 *
 * Skipper-editierbare Vorlage steht in prepayment_plan.whatsapp_template;
 * fehlt sie, nehmen wir DEFAULT_TEMPLATE.
 *
 * Platzhalter:
 *   {{name}}            Empfänger-Display-Name
 *   {{tranche_label}}   Label der ersten offenen Tranche
 *   {{trip_name}}       Trip-Name
 *   {{amount}}          offener Betrag in €
 *   {{due_date}}        Fälligkeitsdatum, deutsch formatiert
 *   {{wero_link_or_id}} „steht in der App“ (nur noch in alten Vorlagen)
 */

import type { TripVocab } from "@/lib/trip-vocab";
import { formatAmount } from "@/lib/utils";
import { formatDeDate } from "@/lib/prepayments/dates";

/**
 * Der Platzhalter {{wero_link_or_id}} steckt in gespeicherten Vorlagen und
 * bleibt deshalb gültig. Nummern oder IBANs setzt die App nie in einen Chat-Text.
 */
const PAYMENT_HINT = "steht in der App";

export const DEFAULT_WHATSAPP_TEMPLATE = `Hi {{name}}, kurze Erinnerung an die {{tranche_label}}
für unseren Törn {{trip_name}}:

  Betrag: {{amount}} €
  Fällig: {{due_date}}
  Wohin:  steht in der App unter „Anzahlungen“, sonst frag kurz nach
  Verwendungszweck: Anzahlung {{trip_name}} {{tranche_label}}

Danke! 🙏 ⛵`;

/**
 * Reise-typ-abhängige Default-Vorlage: ersetzt nur „Törn" durch das passende
 * Wort (z. B. „Reise"). Wird im Wizard als Startwert des editierbaren
 * Textfelds genutzt. `DEFAULT_WHATSAPP_TEMPLATE` bleibt der Segel-Default
 * (Render-Fallback, falls eine gespeicherte Vorlage leer ist).
 */
export function defaultWhatsappTemplate(vocab: TripVocab): string {
  return `Hi {{name}}, kurze Erinnerung an die {{tranche_label}}
für unsere${vocab.trip === "Reise" ? "" : "n"} ${vocab.trip} {{trip_name}}:

  Betrag: {{amount}} €
  Fällig: {{due_date}}
  Wohin:  steht in der App unter „Anzahlungen“, sonst frag kurz nach
  Verwendungszweck: Anzahlung {{trip_name}} {{tranche_label}}

Danke! 🙏 ⛵`;
}

export interface WhatsAppRenderInput {
  template?: string | null;
  name: string;
  trancheLabel: string;
  tripName: string;
  amount: number;
  dueDate: string;        // ISO YYYY-MM-DD
}

export function renderWhatsAppText(input: WhatsAppRenderInput): string {
  const tmpl = input.template?.trim() || DEFAULT_WHATSAPP_TEMPLATE;
  const amount = formatAmount(input.amount);
  return tmpl
    .replaceAll("{{name}}", input.name)
    .replaceAll("{{tranche_label}}", input.trancheLabel)
    .replaceAll("{{trip_name}}", input.tripName)
    .replaceAll("{{amount}}", amount)
    .replaceAll("{{due_date}}", formatDeDate(input.dueDate))
    .replaceAll("{{wero_link_or_id}}", PAYMENT_HINT);
}

/** Sammelnachricht: ein Block pro Person mit offenem Saldo. */
export interface BulkPersonInput {
  name: string;
  /** Aggregierter offener Betrag aller Tranchen */
  totalOpen: number;
  /** Erste offene Tranche (für Label + Fälligkeit) */
  firstOpenTranche: { label: string; due_date: string };
}

export function renderBulkWhatsAppText(params: {
  template?: string | null;
  tripName: string;
  persons: BulkPersonInput[];
}): string {
  if (params.persons.length === 0) return "";
  const blocks = params.persons.map((p) =>
    renderWhatsAppText({
      template: params.template,
      name: p.name,
      trancheLabel: p.firstOpenTranche.label,
      tripName: params.tripName,
      amount: p.totalOpen,
      dueDate: p.firstOpenTranche.due_date,
    }),
  );
  return blocks.join("\n\n———\n\n");
}
