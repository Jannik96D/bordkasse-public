/**
 * Feste Vorgabe: Zahlungsdaten sieht nur die Person selbst und wer ihr Geld
 * schicken muss — und zwar erst, wenn sie die Daten für genau diese Person
 * freigegeben hat. Gelöscht werden sie, sobald alle gezahlt haben.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/authz", () => ({ requireMember: vi.fn() }));
vi.mock("@/lib/email/send", () => ({ sendMails: vi.fn(async () => []) }));
vi.mock("@/lib/notify/web-push", () => ({ sendPushToPersons: vi.fn() }));

import {
  deletePaymentDetails, extendPaymentRelease, loadPaymentInfo, releasePaymentDetails,
} from "@/lib/actions/payment-details";
import { requireMember } from "@/lib/auth/authz";
import { sendMails } from "@/lib/email/send";
import { sendPushToPersons } from "@/lib/notify/web-push";
import { releaseState } from "@/lib/payments/release";
import { cleanupPaymentDetails } from "@/lib/payments/retention";
import { openPaymentDetails, sealPaymentDetails } from "@/lib/payments/seal";
import { createAdminClient } from "@/lib/supabase/admin";
import { createFakeSupabase, type Row } from "./helpers/fake-supabase";

const KEY = "nur-fuer-tests-".padEnd(40, "x");
const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [TRIP, OTHER_TRIP, ANNA, BEN, CLARA, SKIPPER] = [1, 2, 3, 4, 5, 6].map(id);
const IBAN = "DE89370400440532013000";
const details = { accountHolder: "Anna Müller", iban: IBAN, paypalHandle: "annaM", weroId: "+4915112345678" };
const names: Record<string, string> = { [ANNA]: "Anna", [BEN]: "Ben", [CLARA]: "Clara", [SKIPPER]: "Skip" };
const NOW = Date.parse("2026-07-20T01:00:00Z");
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

const debt = (from: string, to: string, amount = 50) => ({ from_person_id: from, from_name: names[from], to_person_id: to, amount });
const row = (payers: string[], o: Row = {}) => ({
  trip_id: TRIP, person_id: ANNA, purpose: "settlement", payer_ids: payers, sealed: sealPaymentDetails(`${TRIP}:${ANNA}`, details), updated_at: ago(24), idle_since: null, ...o,
});
let ghosts: string[] = [];
let debts: Record<string, ReturnType<typeof debt>[]> = {};

function setup(rows: Row[] = [], o: { trip?: Row; settled?: Row[] } = {}) {
  const f = createFakeSupabase({
    trips: [TRIP, OTHER_TRIP].map((t) => ({
      id: t, name: "Ostsee", trip_type: "sailing", settlement_announced_at: ago(48), retention_purged_at: null, ...o.trip,
    })),
    trip_payment_details: rows,
    settled_debts: o.settled ?? [],
    persons: Object.entries(names).map(([pid, display_name]) => ({ id: pid, display_name, auth_user_id: ghosts.includes(pid) ? null : `auth-${pid}` })),
    persons_private: Object.entries(names).map(([person_id, n]) => ({ person_id, email: `${n.toLowerCase()}@example.test` })),
  });
  f.onRpc("simplify_debts", (a) => ({ data: debts[a.p_trip_id as string] ?? [] }));
  f.onRpc("bump_login_rate_limit", () => ({ data: true }));
  vi.mocked(createAdminClient).mockReturnValue(f.client as never);
  return f;
}
const as = (personId: string) => vi.mocked(requireMember).mockResolvedValue({ ok: true, personId });
const form = (o: Record<string, string | string[]>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ trip_id: TRIP, ...o })) for (const x of [v].flat()) fd.append(k, x);
  return fd;
};
const release = (o: Record<string, string | string[]>) => releasePaymentDetails({ status: "idle" }, form(o));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PAYMENT_DETAILS_KEY", KEY);
  vi.spyOn(console, "error").mockImplementation(() => {});
  debts = { [TRIP]: [debt(BEN, ANNA)] };
  ghosts = [];
  as(ANNA);
});

describe("wer sieht die Daten?", () => {
  it("Ben: schuldet Anna Geld und ist freigegeben", async () => {
    setup([row([BEN])]);
    as(BEN);
    const res = await loadPaymentInfo(TRIP, ANNA);
    expect(res).toMatchObject({ ok: true, data: { iban: IBAN, weroId: "+4915112345678", amount: "50,00", reference: "Ostsee, Ben" } });
    if (res.ok) expect(res.data.qr).toMatch(/^data:image\/png;base64,/);
  });
  it("Clara legt sich mit einer erfundenen Ausgabe eine Schuld an: ohne Freigabe nichts", async () => {
    setup([row([BEN])]);
    debts[TRIP].push(debt(CLARA, ANNA, 999));
    as(CLARA);
    const res = await loadPaymentInfo(TRIP, ANNA);
    expect(res.ok).toBe(false);
    expect(JSON.stringify(res)).not.toMatch(/DE89|4915|annaM|Müller/);
  });
  it("Skipper ohne eigene Schuld: nichts", async () => {
    setup([row([BEN])]);
    as(SKIPPER);
    expect((await loadPaymentInfo(TRIP, ANNA)).ok).toBe(false);
  });
  it("Freigabe allein genügt nicht, wenn keine Zahlung (mehr) besteht", async () => {
    setup([row([BEN, CLARA])]);
    as(CLARA);
    expect((await loadPaymentInfo(TRIP, ANNA)).ok).toBe(false);
  });
  it("Freigabe gilt nur für diesen Törn", async () => {
    setup([row([BEN])]);
    debts[OTHER_TRIP] = [debt(BEN, ANNA)];
    as(BEN);
    expect((await loadPaymentInfo(OTHER_TRIP, ANNA)).ok).toBe(false);
  });
  it("wer nicht zum Törn gehört, scheitert am Guard", async () => {
    setup([row([BEN])]);
    vi.mocked(requireMember).mockResolvedValue({ ok: false, message: "nein" });
    expect((await loadPaymentInfo(TRIP, ANNA)).ok).toBe(false);
  });
  it.each([[1, true], [49, false]])("%s h nach dem eigenen Häkchen sichtbar: %s, auch wenn andere noch schulden", async (hours, visible) => {
    debts = { [TRIP]: [debt(CLARA, ANNA)] };
    const settled_at = new Date(Date.now() - hours * 3_600_000).toISOString();
    setup([row([BEN, CLARA])], { settled: [{ id: "s", trip_id: TRIP, from_person_id: BEN, to_person_id: ANNA, amount: 50, applies: true, settled_at }] });
    as(BEN);
    expect((await loadPaymentInfo(TRIP, ANNA)).ok).toBe(visible);
  });
  it("die Seite erfährt nur, WER freigegeben hat", async () => {
    const f = setup([row([BEN])]);
    const state = async (p: string) => {
      const s = await releaseState(f.client as never, TRIP, p);
      return { releasedToMe: [...s.releasedToMe], mine: s.myPayerIds };
    };
    expect(await state(BEN)).toEqual({ releasedToMe: [ANNA], mine: null });
    expect(await state(CLARA)).toEqual({ releasedToMe: [], mine: null });
    expect(await state(ANNA)).toEqual({ releasedToMe: [], mine: [BEN] });
  });
  it("nur diese Dateien öffnen den verschlüsselten Inhalt", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []);
    const using = (re: RegExp) =>
      [...files("app"), ...files("lib"), ...files("components")].filter((f) => re.test(readFileSync(f, "utf8"))).sort();
    expect(using(/\bopenPaymentDetails\(/)).toEqual([
      "app/profile/actions.ts", // eigener Datenexport
      "lib/payments/prepayment.ts",
      "lib/payments/release.ts",
      "lib/payments/seal.ts",
    ]);
    expect(using(/\bpaymentFor\(/)).toEqual(["lib/actions/payment-details.ts", "lib/payments/release.ts"]);
    expect(using(/\bprepaymentInfoFor\(/)).toEqual(["lib/actions/payment-details.ts", "lib/payments/prepayment.ts"]);
    // Der alte Klartext-Kontakt im Anzahlungsplan wird nirgends mehr gelesen oder geschrieben.
    expect(using(/\bwero_id\b/)).toEqual([]);
  });
});

describe("freigeben", () => {
  it("speichert verschlüsselt und nur für angezeigte Personen, die wirklich zahlen", async () => {
    const f = setup();
    debts[TRIP].push(debt(CLARA, ANNA));
    // Clara kam nach dem Öffnen der Seite dazu, der Skipper wird untergeschoben.
    expect(await release({ wero: "0151 12345678", iban: IBAN, account_holder: "Anna Müller", payer_ids: [BEN, SKIPPER] })).toEqual({ status: "ok" });
    const [saved] = f.rows("trip_payment_details");
    expect(saved).toMatchObject({ trip_id: TRIP, person_id: ANNA, payer_ids: [BEN] });
    expect(JSON.stringify(f.writes)).not.toMatch(/DE89|4915112345678|Müller/);
    expect(openPaymentDetails(`${TRIP}:${ANNA}`, saved.sealed as string)).toMatchObject({ iban: IBAN, weroId: "+4915112345678" });
  });
  it("Personen ohne Login bekommen keine Freigabe (der Skipper könnte sich als sie anmelden)", async () => {
    ghosts = [CLARA];
    const f = setup();
    debts[TRIP].push(debt(CLARA, ANNA));
    expect((await release({ paypal: "annaM", payer_ids: [CLARA] })).status).toBe("error");
    expect(await release({ paypal: "annaM", payer_ids: [BEN, CLARA] })).toEqual({ status: "ok" });
    expect(f.rows("trip_payment_details")[0].payer_ids).toEqual([BEN]);
    expect((await extendPaymentRelease(TRIP, [CLARA])).ok).toBe(false);
  });
  it("wer nur anderen etwas schuldet, bekommt keine Freigabe", async () => {
    const f = setup();
    debts[TRIP].push(debt(CLARA, BEN));
    expect(await release({ paypal: "annaM", payer_ids: [BEN, CLARA] })).toEqual({ status: "ok" });
    expect(f.rows("trip_payment_details")[0].payer_ids).toEqual([BEN]);
  });
  it("Mail und Push gehen nur an Freigegebene und nennen keine Daten", async () => {
    setup();
    await release({ iban: IBAN, account_holder: "Anna Müller", paypal: "annaM", payer_ids: [BEN] });
    const [msgs] = vi.mocked(sendMails).mock.calls[0];
    expect(msgs.map((m) => m.to)).toEqual(["ben@example.test"]);
    expect(vi.mocked(sendPushToPersons).mock.calls[0][1]).toEqual([BEN]);
    expect(JSON.stringify([msgs, vi.mocked(sendPushToPersons).mock.calls[0][2]])).not.toMatch(/DE89|annaM|Müller/);
  });
  it.each<[string, Record<string, string | string[]>, string | undefined]>([
    ["falsche IBAN", { iban: "DE00", account_holder: "Anna" }, "iban"],
    ["IBAN ohne Kontoinhaber", { iban: IBAN }, "account_holder"],
    ["fremde Adresse als PayPal", { paypal: "https://evil.example/x" }, "paypal"],
    ["unklare Nummer", { wero: "06 12 34 56 78" }, "wero"],
    ["gar nichts eingetragen", {}, "wero"],
    ["niemand davon zahlt mir etwas", { paypal: "annaM", payer_ids: [CLARA] }, undefined],
  ])("lehnt ab: %s", async (_n, input, field) => {
    const f = setup();
    const res = await release({ payer_ids: [BEN], ...input });
    expect(res.status).toBe("error");
    expect((res as { field?: string }).field).toBe(field);
    expect(f.rows("trip_payment_details")).toEqual([]);
  });
  it.each<[string, Row]>([
    ["vor der Abrechnung", { settlement_announced_at: null }],
    ["nach der Löschung des Törns", { retention_purged_at: ago(1) }],
  ])("geht nicht %s", async (_n, trip) => {
    const f = setup([], { trip });
    expect((await release({ paypal: "annaM", payer_ids: [BEN] })).status).toBe("error");
    expect(f.rows("trip_payment_details")).toEqual([]);
  });
  it("ohne eigenen Schlüssel wird nichts gespeichert", async () => {
    vi.stubEnv("PAYMENT_DETAILS_KEY", "");
    const f = setup();
    expect((await release({ paypal: "annaM", payer_ids: [BEN] })).status).toBe("error");
    expect(f.rows("trip_payment_details")).toEqual([]);
  });
  it("Erweitern nimmt nur neue echte Zahlende auf", async () => {
    const f = setup([row([BEN])]);
    expect((await extendPaymentRelease(TRIP, [CLARA])).ok).toBe(false);
    debts[TRIP].push(debt(CLARA, ANNA));
    expect((await extendPaymentRelease(TRIP, [CLARA, SKIPPER])).ok).toBe(true);
    expect(f.rows("trip_payment_details")[0].payer_ids).toEqual([BEN, CLARA]);
    expect(vi.mocked(sendMails).mock.calls[0][0].map((m) => m.to)).toEqual(["clara@example.test"]);
  });
  it("niemand kann fremde Daten freigeben oder löschen", async () => {
    const f = setup([row([BEN])]);
    debts[TRIP].push(debt(CLARA, BEN));
    as(BEN);
    expect((await extendPaymentRelease(TRIP, [CLARA])).ok).toBe(false);
    await deletePaymentDetails(TRIP);
    expect(f.rows("trip_payment_details")).toHaveLength(1);
    as(ANNA);
    await deletePaymentDetails(TRIP);
    expect(f.rows("trip_payment_details")).toHaveLength(0);
  });
});

describe("automatisch löschen", () => {
  const run = (f: ReturnType<typeof setup>, now = NOW) => cleanupPaymentDetails(f.client as never, now);
  const left = (f: ReturnType<typeof setup>) => f.rows("trip_payment_details").length;
  const DAY = 24 * 3_600_000;

  it("bleibt, solange jemand schuldet", async () => {
    const f = setup([row([BEN])]);
    for (let d = 0; d < 5; d++) await run(f, NOW + d * DAY);
    expect(left(f)).toBe(1);
  });
  it("alle haben gezahlt: nach zwei weiteren Tagen weg", async () => {
    debts = {};
    const f = setup([row([BEN])]);
    expect(await run(f)).toEqual({ deleted: 0, failed: 0 });
    await run(f, NOW + DAY);
    expect(left(f)).toBe(1);
    expect(await run(f, NOW + 2 * DAY - 60_000)).toEqual({ deleted: 1, failed: 0 }); // Cron startet etwas früher
    expect(left(f)).toBe(0);
  });
  it("eine kurzzeitig falsche Buchung oder ein Fehlklick löscht nichts", async () => {
    const f = setup([row([BEN])]);
    const real = debts;
    debts = {};
    await run(f);
    debts = real;
    await run(f, NOW + DAY);
    expect(f.rows("trip_payment_details")[0].idle_since).toBeNull();
    debts = {};
    await run(f, NOW + 2 * DAY);
    expect(left(f)).toBe(1);
  });
  it("nach 90 Tagen weg, auch bei offener Schuld", async () => {
    const f = setup([row([BEN], { updated_at: ago(90 * 24) })]);
    expect(await run(f)).toEqual({ deleted: 1, failed: 0 });
  });
  it("währenddessen neu freigegeben → bleibt", async () => {
    debts = {};
    const f = setup([row([BEN], { idle_since: ago(72) })]);
    f.onRpc("simplify_debts", () => { f.rows("trip_payment_details")[0].updated_at = ago(0); return { data: [] }; });
    await run(f);
    expect(left(f)).toBe(1);
  });
  it("Lesefehler zählt, löscht nichts", async () => {
    const f = setup([row([BEN], { idle_since: ago(72) })]);
    f.onRpc("simplify_debts", () => ({ error: { message: "boom" } }));
    expect(await run(f)).toEqual({ deleted: 0, failed: 1 });
    expect(left(f)).toBe(1);
  });
});

describe("Verschlüsselung", () => {
  const ctx = `${TRIP}:${ANNA}`;
  it("öffnet nur unverändert, für dieselbe Person im selben Törn, mit demselben Schlüssel", () => {
    const sealed = sealPaymentDetails(ctx, details)!;
    expect(sealed).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/); // wie der DB-CHECK
    expect(openPaymentDetails(ctx, sealed)).toEqual(details);
    expect(openPaymentDetails(`${TRIP}:${BEN}`, sealed)).toBeNull();
    expect(openPaymentDetails(`${OTHER_TRIP}:${ANNA}`, sealed)).toBeNull();
    const [v, iv, tag, body] = sealed.split(".");
    const flip = (x: string) => (x[0] === "A" ? "B" : "A") + x.slice(1);
    expect(openPaymentDetails(ctx, [v, iv, tag, flip(body)].join("."))).toBeNull();
    expect(openPaymentDetails(ctx, [v, iv, flip(tag), body].join("."))).toBeNull();
    expect(openPaymentDetails(ctx, [v, iv, tag.slice(0, 6), body].join("."))).toBeNull(); // gekürzter Tag
    vi.stubEnv("PAYMENT_DETAILS_KEY", KEY.replace("nur", "xxx"));
    expect(openPaymentDetails(ctx, sealed)).toBeNull();
  });
  it("ein zu kurzer Schlüssel schaltet die Funktion ab", () => {
    vi.stubEnv("PAYMENT_DETAILS_KEY", "kurz");
    expect(sealPaymentDetails(ctx, details)).toBeNull();
  });
});
