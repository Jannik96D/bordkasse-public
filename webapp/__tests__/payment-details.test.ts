import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/get-current-person", () => ({ getCurrentPerson: vi.fn() }));

import { savePaymentDetails } from "@/app/profile/payment-actions";
import { getCurrentPerson } from "@/lib/auth/get-current-person";
import { renderSettlementMail } from "@/lib/email/settlement-template";
import { renderDebtRows, renderDebtText } from "@/lib/email/debt-lines";
import { buildDebtPayment } from "@/lib/email/payment-options";
import {
  epcPayload, formatIban, isValidIban, normalizeIban, normalizePaypal, normalizeWero, paymentReference, paypalUrl,
} from "@/lib/payments/details";
import { openPaymentDetails, sealPaymentDetails } from "@/lib/payments/seal";
import { getPaymentDetails } from "@/lib/payments/store";
import { payableDebts } from "@/lib/payments/visible";
import { createAdminClient } from "@/lib/supabase/admin";
import { createFakeSupabase } from "./helpers/fake-supabase";

process.env.SUPABASE_SERVICE_ROLE_KEY ??= "test-schluessel";

const IBAN = "DE89370400440532013000"; // offizielles Beispiel
const ME = "aaaaaaaa-0000-4000-8000-000000000001";
const details = { accountHolder: "Anna Müller", iban: IBAN, paypalHandle: "annaM", weroId: "+4915112345678" };

describe("IBAN", () => {
  it.each([IBAN, "AT611904300234573201", "GB82WEST12345698765432"])("gültig: %s", (v) => expect(isValidIban(v)).toBe(true));
  it.each([
    "DE89370400440532013001", // Prüfsumme
    "DE98370400440532013000", // Zahlendreher
    "DE8937040044053201300", // zu kurz
    "", "DE", "89370400440532013000DE",
  ])("ungültig: %s", (v) => expect(isValidIban(v)).toBe(false));
  it("normalisiert und formatiert", () => {
    expect(normalizeIban(" de89 3704 0044 0532 0130 00 ")).toBe(IBAN);
    expect(formatIban(IBAN)).toBe("DE89 3704 0044 0532 0130 00");
    expect(normalizeIban("  ")).toBeNull();
  });
});

describe("PayPal", () => {
  it.each(["annaM", "@annaM", "paypal.me/annaM", "https://www.paypal.me/annaM/", "https://paypal.com/paypalme/annaM",
    "https://www.paypal.com/paypalme/annaM?country.x=DE&locale.x=de_DE"])(
    "%s → annaM", (v) => expect(normalizePaypal(v)).toBe("annaM"));
  it.each(["https://evil.example/annaM", "anna@example.test", "a/b", "javascript:alert(1)", "annaM?x=1", "https://paypal.me.evil.example/annaM"])(
    "lehnt %s ab", (v) => expect(normalizePaypal(v)).toBeUndefined());
  it("leer ist erlaubt", () => expect(normalizePaypal(" ")).toBeNull());
  it("Link trägt den Betrag", () => expect(paypalUrl("annaM", 12.5)).toBe("https://paypal.me/annaM/12.50EUR"));
});

describe("Wero", () => {
  it.each([
    ["0151 123 456 78", "+4915112345678"], ["+49 151/12345678", "+4915112345678"], ["0049-151-12345678", "+4915112345678"],
    ["+49 (0)151 12345678", "+4915112345678"], ["+43 660 1234567", "+436601234567"],
    ["+49 0151 12345678", "+4915112345678"], ["0049 0151 12345678", "+4915112345678"], ["(0)151 12345678", "+4915112345678"],
    ["0151\u201312345678", "+4915112345678"], ["\u202a+49 151 12345678\u202c", "+4915112345678"],
    ["+33 6 12 34 56 78", "+33612345678"], ["mailto:anna@example.test", "anna@example.test"], [" Anna@Example.test ", "anna@example.test"],
  ])("%s → %s", (raw, v) => expect(normalizeWero(raw)).toBe(v));
  it.each([
    "06 12 34 56 78", "0470 12 34 56", "0660 1234567", // ohne Ländervorwahl nicht eindeutig
    "030 1234567", "0151 123", "+49151123", // Festnetz, abgeschnitten
    "anna", "123", "0151 12x", "a@b", "a b@example.test", "+0151 12345678", "https://evil.example"])(
    "lehnt %s ab", (v) => expect(normalizeWero(v)).toBeUndefined());
  it("leer ist erlaubt", () => expect(normalizeWero(" ")).toBeNull());
  it("Wero allein genügt, ohne IBAN und ohne QR-Code", async () => {
    const { payment, attachments } = await buildDebtPayment(
      { accountHolder: null, iban: null, paypalHandle: null, weroId: "+4915112345678" },
      { amount: 5, tripName: "T", payerName: "Ben", cid: "x" });
    const text = renderDebtText([{ counterparty_name: "Anna", amount: 5, direction: "owes", payment }]);
    expect(text).toContain("Wero: +4915112345678");
    expect(text).toContain("Verwendungszweck: T, Ben");
    expect(text).not.toMatch(/IBAN|PayPal|null/);
    expect(attachments).toEqual([]);
  });
  it("ohne Wero-Kontakt erwähnt die Mail Wero nicht", async () => {
    const { payment } = await buildDebtPayment({ ...details, weroId: null }, { amount: 5, tripName: "T", payerName: "Ben", cid: "x" });
    const debts = [{ counterparty_name: "Anna", amount: 5, direction: "owes" as const, payment }];
    expect(renderDebtText(debts) + renderDebtRows(debts)).not.toContain("Wero");
  });
});

describe("GiroCode", () => {
  it("entspricht EPC069-12", () => {
    expect(epcPayload(details, 1234.5, "Ostsee, Ben")!.split("\n")).toEqual([
      "BCD", "002", "1", "SCT", "", "Anna Müller", IBAN, "EUR1234.50", "", "", "Ostsee, Ben",
    ]);
  });
  it("ein Zeilenumbruch im Törnnamen schiebt kein Feld ein", () => {
    const ref = paymentReference("Ostsee\nEUR9999.00", "Ben\r\nX");
    expect(epcPayload(details, 10, ref)!.split("\n")).toHaveLength(11);
    expect(epcPayload({ ...details, accountHolder: "A\nB" }, 10, "x\ny")!.split("\n")).toHaveLength(11);
  });
  it("kürzt den Törnnamen, nie die zahlende Person", () => {
    const ref = paymentReference("x".repeat(300), "Ben");
    expect(ref.length).toBeLessThanOrEqual(140);
    expect(ref.endsWith(", Ben")).toBe(true);
  });
  it("ohne IBAN, ohne Kontoinhaber oder bei 0 € kein Code", () => {
    expect(epcPayload({ ...details, iban: null }, 10, "x")).toBeNull();
    expect(epcPayload({ ...details, accountHolder: null }, 10, "x")).toBeNull();
    expect(epcPayload(details, 0, "x")).toBeNull();
  });
});

describe("savePaymentDetails", () => {
  const form = (o: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(o)) fd.set(k, v);
    return fd;
  };
  const setup = (rows: Record<string, unknown>[] = []) => {
    const f = createFakeSupabase({ person_payment_details: rows });
    vi.mocked(createAdminClient).mockReturnValue(f.client as never);
    return f;
  };
  beforeEach(() => {
    vi.mocked(getCurrentPerson).mockReset().mockResolvedValue({ id: ME } as never);
  });

  it("speichert für die angemeldete Person, eine mitgeschickte person_id zählt nicht", async () => {
    const f = setup();
    const res = await savePaymentDetails({ status: "idle" }, form({ iban: "de89 3704 0044 0532 0130 00", account_holder: "Anna  Müller", paypal: "@annaM", person_id: "fremd" }));
    expect(res).toEqual({ status: "ok", cleared: false });
    expect(f.rows("person_payment_details").map((r) => r.person_id)).toEqual([ME]);
    expect(JSON.stringify(f.rows("person_payment_details"))).not.toMatch(/DE89|annaM|Müller/);
    expect((await getPaymentDetails(f.client as never, [ME])).get(ME)).toEqual({ iban: IBAN, accountHolder: "Anna Müller", paypalHandle: "annaM", weroId: null });
  });
  it.each([
    [{ iban: "DE00", account_holder: "Anna" }, "iban"],
    [{ iban: IBAN, account_holder: "" }, "account_holder"],
    [{ paypal: "https://evil.example/x" }, "paypal"],
    [{ wero: "anna" }, "wero"],
  ])("lehnt %o ab und schreibt nichts", async (input, field) => {
    const f = setup();
    expect(await savePaymentDetails({ status: "idle" }, form(input as never))).toMatchObject({ status: "error", field });
    expect(f.writes).toEqual([]);
  });
  it("nur Wero ist erlaubt", async () => {
    const f = setup();
    expect(await savePaymentDetails({ status: "idle" }, form({ wero: "0151 12345678" }))).toEqual({ status: "ok", cleared: false, wero: "+4915112345678" });
    expect((await getPaymentDetails(f.client as never, [ME])).get(ME)).toMatchObject({ weroId: "+4915112345678", iban: null, accountHolder: null });
  });
  it("leere Felder löschen nur den eigenen Eintrag", async () => {
    const f = setup([{ person_id: ME, sealed: "x" }, { person_id: "other", sealed: "x" }]);
    expect(await savePaymentDetails({ status: "idle" }, form({}))).toEqual({ status: "ok", cleared: true });
    expect(f.rows("person_payment_details").map((r) => r.person_id)).toEqual(["other"]);
  });
  it("ohne Anmeldung kein Schreibzugriff", async () => {
    vi.mocked(getCurrentPerson).mockResolvedValue(null);
    const f = setup();
    expect((await savePaymentDetails({ status: "idle" }, form({ paypal: "x" }))).status).toBe("error");
    expect(f.writes).toEqual([]);
  });
});

describe("Zahlungsdaten in der Abrechnungsmail", () => {
  const mail = async (direction: "owes" | "receives") => {
    const { payment, attachments } = await buildDebtPayment(details, { amount: 50, tripName: "<b>Ostsee</b>", payerName: "Ben", cid: "giro-0" });
    const r = renderSettlementMail({
      recipientName: "Ben", tripName: "Ostsee", tripDates: "x", balance: -50, appUrl: "https://a.test", skipperName: "S", tripType: "sailing",
      debts: [{ counterparty_name: "Anna", amount: 50, direction, payment }],
    });
    return { ...r, attachments };
  };
  it("zeigt der zahlenden Person IBAN, PayPal und QR, alles escaped", async () => {
    const m = await mail("owes");
    expect(m.html).toContain("DE89 3704 0044 0532 0130 00");
    expect(m.html).toContain("https://paypal.me/annaM/50.00EUR");
    expect(m.html).toContain(`cid:${m.attachments[0].cid}`);
    expect(m.attachments[0].content.subarray(1, 4).toString()).toBe("PNG");
    expect(m.html).not.toContain("<b>Ostsee</b>");
    expect(m.text).toContain("IBAN: DE89");
  });
  it("zeigt sie der empfangenden Person nicht", async () => {
    const m = await mail("receives");
    expect(m.html + m.text).not.toContain("DE89");
  });
});

it("getPaymentDetails: ein Lesefehler liefert eine leere Map statt zu werfen", async () => {
  const f = createFakeSupabase({ person_payment_details: [{ person_id: ME, sealed: sealPaymentDetails(ME, details) }] });
  f.failOn({ table: "person_payment_details", action: "select" });
  expect((await getPaymentDetails(f.client as never, [ME])).size).toBe(0);
});

describe("payableDebts: wessen Zahlungsdaten sind sichtbar?", () => {
  const debts = [{ from_person_id: "ben", to: "anna" }, { from_person_id: "carl", to: "anna" }];
  const base = { debts, personId: "ben", announcedAt: "2026-06-11", changesPendingSince: null };
  it("nur für die eigenen Schulden", () =>
    expect(payableDebts(base)).toEqual({ visible: [debts[0]], waitingForUpdate: false }));
  it.each([
    ["Skipper ohne eigene Schuld", { personId: "skipper" }],
    ["empfangende Person", { personId: "anna" }],
    ["ohne Login", { personId: null }],
    ["vor der Abrechnung", { announcedAt: null }],
  ])("nichts für: %s", (_n, o) => expect(payableDebts({ ...base, ...o }).visible).toEqual([]));
  it("nach einer Änderung erst wieder mit der Update-Mail", () =>
    expect(payableDebts({ ...base, changesPendingSince: "2026-06-12" })).toEqual({ visible: [], waitingForUpdate: true }));
});

describe("Verschlüsselung", () => {
  it("öffnet nur den unveränderten Inhalt derselben Person mit demselben Schlüssel", () => {
    const sealed = sealPaymentDetails(ME, details)!;
    expect(sealed).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/); // wie der DB-CHECK
    expect(openPaymentDetails(ME, sealed)).toEqual(details);
    expect(openPaymentDetails("andere-person", sealed)).toBeNull();
    const [v, iv, tag, body] = sealed.split(".");
    expect(openPaymentDetails(ME, [v, iv, tag, (body[0] === "A" ? "B" : "A") + body.slice(1)].join("."))).toBeNull();
    expect(openPaymentDetails(ME, "DE89370400440532013000")).toBeNull();
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "anderer");
    expect(openPaymentDetails(ME, sealed)).toBeNull();
    vi.unstubAllEnvs();
  });
  it("ohne Schlüssel wird nicht gespeichert", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    expect(sealPaymentDetails(ME, details)).toBeNull();
    vi.unstubAllEnvs();
  });
  it("gleiche Daten ergeben nie denselben Text", () =>
    expect(sealPaymentDetails(ME, details)).not.toBe(sealPaymentDetails(ME, details)));
});

/**
 * Feste Vorgabe: Zahlungsdaten sieht nur die Person selbst und wer ihr Geld
 * schickt. Wer hier eine Stelle ergänzt, muss genau das dort sicherstellen.
 */
it("Zahlungsdaten werden nur an den bekannten Stellen gelesen", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []);
  const readers = [...files("app"), ...files("lib"), ...files("components")]
    .filter((f) => /\b(getPaymentDetails|readPaymentDetails|openPaymentDetails)\(/.test(readFileSync(f, "utf8")))
    .map((f) => f.replaceAll("\\", "/"));
  expect(readers.sort()).toEqual([
    "app/profile/actions.ts", // eigener Datenexport
    "app/profile/page.tsx", // eigenes Profil
    "app/trips/[id]/debts/page.tsx", // zahlende Person (payableDebts)
    "lib/actions/settlement.ts", // Abrechnungsmail, nur „du zahlst“-Zeilen
    "lib/payments/seal.ts",
    "lib/payments/store.ts",
    "lib/settlement-reminders.ts", // Erinnerung an zahlende Personen
  ]);
});
