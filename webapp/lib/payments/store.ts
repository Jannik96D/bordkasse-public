import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { PaymentDetails } from "./details";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Zahlungsdaten mehrerer Personen, über die Service-Role (die Tabelle hat
 * bewusst keinen Direktzugriff). ⚠️ Der Aufrufer entscheidet, WER sie sehen
 * darf: nur die Person selbst und wer ihr nach der Abrechnung Geld schuldet.
 *
 * Fehler → leere Map: Schuldenseite und Abrechnung funktionieren auch ohne.
 */
export async function getPaymentDetails(supabase: Admin, personIds: string[]): Promise<Map<string, PaymentDetails>> {
  const map = new Map<string, PaymentDetails>();
  const ids = [...new Set(personIds)];
  if (ids.length === 0) return map;
  try {
    const { data, error } = await supabase
      .from("person_payment_details")
      .select("person_id, account_holder, iban, paypal_handle, wero_id")
      .in("person_id", ids);
    if (error) {
      console.error("[bordkasse:db] person_payment_details:", error.code ?? "unbekannt");
      return map;
    }
    for (const r of data ?? []) {
      if (!r.iban && !r.paypal_handle && !r.wero_id) continue;
      map.set(r.person_id, {
        accountHolder: r.account_holder,
        iban: r.iban,
        paypalHandle: r.paypal_handle,
        weroId: r.wero_id ?? null,
      });
    }
  } catch {
    console.error("[bordkasse:db] person_payment_details: nicht lesbar");
  }
  return map;
}
