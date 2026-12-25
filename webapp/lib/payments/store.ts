import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { PaymentDetails } from "./details";
import { openPaymentDetails } from "./seal";

type Admin = ReturnType<typeof createAdminClient>;

/** Wie getPaymentDetails, wirft aber bei Lesefehlern (Datenexport). */
export async function readPaymentDetails(supabase: Admin, personIds: string[]): Promise<Map<string, PaymentDetails>> {
  const map = new Map<string, PaymentDetails>();
  const ids = [...new Set(personIds)];
  if (ids.length === 0) return map;
  const { data, error } = await supabase
    .from("person_payment_details")
    .select("person_id, sealed")
    .in("person_id", ids);
  if (error) throw new Error(`person_payment_details: ${error.code ?? "unbekannt"}`);
  for (const r of data ?? []) {
    const details = openPaymentDetails(r.person_id, r.sealed);
    if (details) map.set(r.person_id, details);
    else console.error("[bordkasse:payment] Zahlungsdaten nicht entschlüsselbar (Schlüssel gewechselt?)");
  }
  return map;
}

/**
 * Zahlungsdaten mehrerer Personen, über die Service-Role (die Tabelle hat
 * bewusst keinen Direktzugriff). ⚠️ Der Aufrufer entscheidet, WER sie sehen
 * darf: nur die Person selbst und wer ihr nach der Abrechnung Geld schuldet.
 *
 * Fehler → leere Map: Schuldenseite und Abrechnung funktionieren auch ohne.
 */
export async function getPaymentDetails(supabase: Admin, personIds: string[]): Promise<Map<string, PaymentDetails>> {
  try {
    return await readPaymentDetails(supabase, personIds);
  } catch (e) {
    console.error("[bordkasse:db]", e instanceof Error ? e.message : "person_payment_details nicht lesbar");
    return new Map();
  }
}
