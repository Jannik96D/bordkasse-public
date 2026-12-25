"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireMember } from "@/lib/auth/authz";
import { withinActionLimit } from "@/lib/auth/action-rate-limit";
import { appOrigin } from "@/lib/auth/origin";
import { renderPaymentReleaseMail } from "@/lib/email/payment-release-template";
import { sendMails } from "@/lib/email/send";
import { paymentReleasedPush } from "@/lib/notify/payloads";
import { sendPushToPersons } from "@/lib/notify/web-push";
import {
  formatIban, isValidIban, normalizeIban, normalizePaypal, normalizeWero, paymentReference, paypalUrl,
} from "@/lib/payments/details";
import { giroCodePng } from "@/lib/payments/qr";
import { openDebts, paymentFor } from "@/lib/payments/release";
import { sealPaymentDetails } from "@/lib/payments/seal";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatAmount } from "@/lib/utils";

type Admin = ReturnType<typeof createAdminClient>;
const Id = z.string().uuid();
const RETRY = "Das hat nicht geklappt. Bitte versuche es noch einmal.";

export type ReleaseState =
  | { status: "idle" }
  | { status: "ok" }
  | { status: "error"; message: string; field?: "wero" | "iban" | "account_holder" | "paypal" };

export type PaymentInfoData = {
  weroId: string | null;
  accountHolder: string | null;
  iban: string | null;
  ibanFormatted: string | null;
  /** Deutsches Format ohne €, z. B. 12,50 */
  amount: string;
  reference: string;
  paypalUrl: string | null;
  /** GiroCode als data:-URL. */
  qr: string | null;
};

/** Mitglied eines abgerechneten Törns, der noch nicht gelöscht ist. */
async function guard(tripId: unknown): Promise<
  { ok: true; tripId: string; me: string; supabase: Admin; trip: { name: string; trip_type: string | null } } | { ok: false; message: string }
> {
  const parsed = Id.safeParse(tripId);
  if (!parsed.success) return { ok: false, message: "Ungültige Anfrage." };
  const auth = await requireMember(parsed.data);
  if (!auth.ok) return { ok: false, message: auth.message };
  const supabase = createAdminClient();
  const { data: trip, error } = await supabase
    .from("trips")
    .select("name, trip_type, settlement_announced_at, retention_purged_at")
    .eq("id", parsed.data)
    .maybeSingle();
  if (error || !trip) return { ok: false, message: RETRY };
  if (!trip.settlement_announced_at || trip.retention_purged_at) {
    return { ok: false, message: "Zahlungsdaten kannst du freigeben, sobald die Abrechnung verschickt ist." };
  }
  return { ok: true, tripId: parsed.data, me: auth.personId, supabase, trip };
}

/**
 * Nur wer mir gerade wirklich etwas schuldet, im Formular ausgewählt wurde UND
 * sich schon einmal angemeldet hat. Bei Personen ohne Login kann der Skipper
 * Name und E-Mail-Adresse ändern und sich dann als sie anmelden: eine Freigabe
 * an sie wäre eine an ihn.
 */
async function confirmedPayers(supabase: Admin, tripId: string, me: string, chosen: unknown[]): Promise<string[]> {
  const asked = new Set(chosen.filter((v): v is string => typeof v === "string"));
  const debtors = (await openDebts(supabase, tripId)).filter((d) => d.to_person_id === me).map((d) => d.from_person_id);
  const ids = [...new Set(debtors)].filter((id) => asked.has(id));
  if (ids.length === 0) return [];
  const { data, error } = await supabase.from("persons").select("id").in("id", ids).not("auth_user_id", "is", null);
  if (error) throw new Error(error.code ?? "unbekannt");
  const withLogin = new Set((data ?? []).map((p) => p.id as string));
  return ids.filter((id) => withLogin.has(id));
}

const NO_PAYERS = "Bitte wähle mindestens eine Person aus, die dir gerade Geld schuldet. Stimmt die Liste nicht mehr, lade die Seite neu.";

/** Zahlungsdaten eingeben und für die angezeigten Personen freigeben. */
export async function releasePaymentDetails(_prev: ReleaseState, formData: FormData): Promise<ReleaseState> {
  const text = (key: string) => {
    const v = formData.get(key);
    return typeof v === "string" ? v.trim() : "";
  };
  const wero = normalizeWero(text("wero"));
  const iban = normalizeIban(text("iban"));
  const holder = text("account_holder").replace(/\s+/g, " ");
  const paypal = normalizePaypal(text("paypal"));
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
  if (!wero && !iban && !paypal) {
    return { status: "error", field: "wero", message: "Bitte trage mindestens einen Weg ein: Wero, IBAN oder PayPal." };
  }

  const g = await guard(formData.get("trip_id"));
  if (!g.ok) return { status: "error", message: g.message };
  try {
    const payers = await confirmedPayers(g.supabase, g.tripId, g.me, formData.getAll("payer_ids"));
    if (payers.length === 0) return { status: "error", message: NO_PAYERS };
    const sealed = sealPaymentDetails(`${g.tripId}:${g.me}`, {
      weroId: wero, iban, accountHolder: iban ? holder : null, paypalHandle: paypal,
    });
    if (!sealed) {
      console.error("[bordkasse:payment] PAYMENT_DETAILS_KEY fehlt, nichts gespeichert");
      return { status: "error", message: RETRY };
    }
    const { error } = await g.supabase.from("trip_payment_details").upsert(
      { trip_id: g.tripId, person_id: g.me, payer_ids: payers, sealed, idle_since: null, updated_at: new Date().toISOString() },
      { onConflict: "trip_id,person_id" },
    );
    if (error) throw new Error(error.code ?? "unbekannt");
    await notifyPayers(g.supabase, g.tripId, g.trip, g.me, payers);
  } catch (e) {
    console.error("[bordkasse:payment] Freigabe:", e instanceof Error ? e.message : "unbekannt");
    return { status: "error", message: RETRY };
  }
  revalidatePath(`/trips/${g.tripId}/debts`);
  return { status: "ok" };
}

/** Bestehende Zahlungsdaten zusätzlich für neu hinzugekommene Zahlende freigeben. */
export async function extendPaymentRelease(tripId: string, payerIds: string[]): Promise<{ ok: boolean; message?: string }> {
  const g = await guard(tripId);
  if (!g.ok) return g;
  try {
    const { data: row, error } = await g.supabase
      .from("trip_payment_details").select("payer_ids").eq("trip_id", g.tripId).eq("person_id", g.me).maybeSingle();
    if (error) throw new Error(error.code ?? "unbekannt");
    if (!row) return { ok: false, message: "Deine Zahlungsdaten sind schon gelöscht. Bitte lade die Seite neu." };
    const before = row.payer_ids as string[];
    const added = (await confirmedPayers(g.supabase, g.tripId, g.me, Array.isArray(payerIds) ? payerIds : []))
      .filter((id) => !before.includes(id));
    if (added.length === 0) return { ok: false, message: NO_PAYERS };
    const { data: saved, error: upErr } = await g.supabase
      .from("trip_payment_details")
      .update({ payer_ids: [...before, ...added], idle_since: null, updated_at: new Date().toISOString() })
      .eq("trip_id", g.tripId)
      .eq("person_id", g.me)
      .select("person_id");
    if (upErr) throw new Error(upErr.code ?? "unbekannt");
    if (!saved || saved.length === 0) return { ok: false, message: RETRY };
    await notifyPayers(g.supabase, g.tripId, g.trip, g.me, added);
  } catch (e) {
    console.error("[bordkasse:payment] Freigabe erweitern:", e instanceof Error ? e.message : "unbekannt");
    return { ok: false, message: RETRY };
  }
  revalidatePath(`/trips/${g.tripId}/debts`);
  return { ok: true };
}

/** Eigene Zahlungsdaten dieses Törns löschen. */
export async function deletePaymentDetails(tripId: string): Promise<{ ok: boolean; message?: string }> {
  const g = await guard(tripId);
  if (!g.ok) return g;
  const { error } = await g.supabase
    .from("trip_payment_details").delete().eq("trip_id", g.tripId).eq("person_id", g.me);
  if (error) {
    console.error("[bordkasse:payment] Löschen:", error.code ?? "unbekannt");
    return { ok: false, message: RETRY };
  }
  revalidatePath(`/trips/${g.tripId}/debts`);
  return { ok: true };
}

/**
 * Zahlungsdaten der Person, der ICH Geld schicke. Als Action statt im
 * Seiten-HTML: so landen sie in keinem Seiten- oder Offline-Cache.
 */
export async function loadPaymentInfo(
  tripId: string,
  ownerId: string,
): Promise<{ ok: true; data: PaymentInfoData } | { ok: false; message: string }> {
  const g = await guard(tripId);
  if (!g.ok) return g;
  if (!Id.safeParse(ownerId).success) return { ok: false, message: "Ungültige Anfrage." };
  try {
    const found = await paymentFor(g.supabase, { tripId: g.tripId, ownerId, viewerId: g.me });
    if (!found) return { ok: false, message: "Diese Zahlungsdaten sind nicht mehr freigegeben. Bitte frag direkt nach." };
    const { data: me } = await g.supabase.from("persons").select("display_name").eq("id", g.me).maybeSingle();
    const reference = paymentReference(g.trip.name, me?.display_name ?? "");
    const { details, amount } = found;
    const png = await giroCodePng(details, amount, reference);
    return {
      ok: true,
      data: {
        weroId: details.weroId,
        accountHolder: details.accountHolder,
        iban: details.iban,
        ibanFormatted: details.iban ? formatIban(details.iban) : null,
        amount: formatAmount(amount),
        reference,
        paypalUrl: details.paypalHandle ? paypalUrl(details.paypalHandle, amount) : null,
        qr: png ? `data:image/png;base64,${png.toString("base64")}` : null,
      },
    };
  } catch (e) {
    console.error("[bordkasse:payment] Anzeigen:", e instanceof Error ? e.message : "unbekannt");
    return { ok: false, message: RETRY };
  }
}

/** Mail + Push an die Zahlenden, ohne Zahlungsdaten. Wirft nie: freigegeben ist schon. */
async function notifyPayers(
  supabase: Admin,
  tripId: string,
  trip: { name: string; trip_type: string | null },
  ownerId: string,
  payerIds: string[],
) {
  try {
    if (!(await withinActionLimit(`payment-release:${ownerId}:${tripId}`, 5, 60 * 60))) return;
    const [{ data: persons }, { data: privs }] = await Promise.all([
      supabase.from("persons").select("id, display_name").in("id", [ownerId, ...payerIds]),
      supabase.from("persons_private").select("person_id, email").in("person_id", payerIds),
    ]);
    const name = new Map((persons ?? []).map((p) => [p.id as string, p.display_name as string]));
    const ownerName = name.get(ownerId) ?? "Jemand";
    await sendMails(
      (privs ?? []).filter((p) => p.email).map((p) => ({
        to: p.email as string,
        ...renderPaymentReleaseMail({
          recipientName: name.get(p.person_id as string) ?? "du",
          ownerName,
          tripName: trip.name,
          appUrl: `${appOrigin()}/trips/${tripId}/debts`,
          tripType: trip.trip_type === "other" ? "other" : "sailing",
        }),
      })),
      { connectionTimeoutMs: 10_000, greetingTimeoutMs: 10_000, socketTimeoutMs: 20_000 },
    );
    await sendPushToPersons(supabase, payerIds, paymentReleasedPush(ownerName, trip.name, tripId));
  } catch (e) {
    console.error("[bordkasse:payment] Benachrichtigung:", (e as { code?: unknown })?.code ?? "unbekannt");
  }
}
