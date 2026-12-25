import { describe, expect, it } from "vitest";

import {
  epcPayload, formatIban, isValidIban, normalizeIban, normalizePaypal, normalizeWero, paymentReference, paypalUrl, planWeroOf,
} from "@/lib/payments/details";

const IBAN = "DE89370400440532013000"; // offizielles Beispiel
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

describe("Wero-Kontakt aus dem Anzahlungsplan vorausfüllen", () => {
  const plan = { advancer_person_id: "anna", wero_id: " +4915112345678 " };
  it("nur bei der vorstreckenden Person selbst", () => {
    expect(planWeroOf(plan, "skipper", "anna")).toBe("+4915112345678");
    expect(planWeroOf(plan, "skipper", "skipper")).toBe("");
    expect(planWeroOf(plan, "skipper", null)).toBe("");
  });
  it("ohne eigene Angabe streckt der Skipper vor", () =>
    expect(planWeroOf({ ...plan, advancer_person_id: null }, "skipper", "skipper")).toBe("+4915112345678"));
  it("ohne Plan oder ohne Kontakt leer", () => {
    expect(planWeroOf(null, "anna", "anna")).toBe("");
    expect(planWeroOf({ ...plan, wero_id: null }, "x", "anna")).toBe("");
  });
});
