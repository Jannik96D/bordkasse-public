"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { getCurrentPerson } from "@/lib/auth/get-current-person";
import { sealPaymentDetails } from "@/lib/payments/seal";
import { isValidIban, normalizeIban, normalizePaypal, normalizeWero } from "@/lib/payments/details";

export type PaymentDetailsState =
  | { status: "idle" }
  | { status: "ok"; cleared: boolean; /** So gespeichert, zur Kontrolle. */ wero?: string }
  | { status: "error"; message: string; field?: "wero" | "iban" | "account_holder" | "paypal" };

/** Eigene Zahlungsdaten speichern. Immer nur für die angemeldete Person. */
export async function savePaymentDetails(
  _prev: PaymentDetailsState,
  formData: FormData,
): Promise<PaymentDetailsState> {
  const person = await getCurrentPerson();
  if (!person) return { status: "error", message: "Bitte melde dich neu an." };

  const text = (key: string) => {
    const v = formData.get(key);
    return typeof v === "string" ? v.trim() : "";
  };
  const iban = normalizeIban(text("iban"));
  const holder = text("account_holder").replace(/\s+/g, " ");
  const paypal = normalizePaypal(text("paypal"));
  const wero = normalizeWero(text("wero"));

  if (wero === undefined) {
    return {
      status: "error",
      field: "wero",
      message: "Bitte gib eine Handynummer oder E-Mail-Adresse ein. Bei Nummern aus anderen Ländern gehört die Vorwahl dazu, z. B. +33.",
    };
  }

  if (iban && !isValidIban(iban)) {
    return { status: "error", field: "iban", message: "Diese IBAN stimmt nicht. Bitte prüfe sie auf Tippfehler." };
  }
  if (iban && holder.length < 2) {
    return { status: "error", field: "account_holder", message: "Bitte trage ein, auf wen das Konto läuft." };
  }
  if (holder.length > 70) {
    return { status: "error", field: "account_holder", message: "Der Name darf höchstens 70 Zeichen haben." };
  }
  if (paypal === undefined) {
    return {
      status: "error",
      field: "paypal",
      message: "Das ist kein PayPal.Me-Name. Er besteht nur aus Buchstaben und Ziffern, z. B. paypal.me/annamueller.",
    };
  }

  const supabase = createAdminClient();
  const failed: PaymentDetailsState = {
    status: "error",
    message: "Zahlungsdaten konnten nicht gespeichert werden. Bitte erneut versuchen.",
  };

  if (!iban && !paypal && !wero) {
    const { error } = await supabase.from("person_payment_details").delete().eq("person_id", person.id);
    if (error) {
      console.error("[bordkasse:db] payment details delete:", error.code ?? "unbekannt");
      return failed;
    }
    revalidatePath("/profile");
    return { status: "ok", cleared: true };
  }

  const sealed = sealPaymentDetails(person.id, {
    accountHolder: iban ? holder : null,
    iban,
    paypalHandle: paypal,
    weroId: wero,
  });
  if (!sealed) {
    console.error("[bordkasse:payment] Schlüssel fehlt, nichts gespeichert");
    return failed;
  }
  const { error } = await supabase.from("person_payment_details").upsert(
    { person_id: person.id, sealed, updated_at: new Date().toISOString() },
    { onConflict: "person_id" },
  );
  if (error) {
    console.error("[bordkasse:db] payment details upsert:", error.code ?? "unbekannt");
    return failed;
  }
  revalidatePath("/profile");
  return { status: "ok", cleared: false, ...(wero ? { wero } : {}) };
}
