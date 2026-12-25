/**
 * Zahlungsdaten vor dem Törn (Anzahlung, weitere Zahlungen): eintragen kann sie
 * nur, wer selbst vorstreckt; sehen nur, wer freigegeben ist UND noch Geld schuldet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/authz", () => ({ requireMember: vi.fn() }));
vi.mock("@/lib/email/send", () => ({ sendMails: vi.fn(async () => []) }));
vi.mock("@/lib/notify/web-push", () => ({ sendPushToPersons: vi.fn() }));

import {
  deletePaymentDetails, extendPaymentRelease, loadOwnPaymentDetails, loadPaymentInfo, loadPrepaymentInfo, releasePaymentDetails,
} from "@/lib/actions/payment-details";
import { requireMember } from "@/lib/auth/authz";
import { sendMails } from "@/lib/email/send";
import { prepaymentPageState } from "@/lib/payments/prepayment";
import { cleanupPaymentDetails } from "@/lib/payments/retention";
import { sealPaymentDetails } from "@/lib/payments/seal";
import { createAdminClient } from "@/lib/supabase/admin";
import { createFakeSupabase, type Row } from "./helpers/fake-supabase";

const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [TRIP, ANNA, BEN, CLARA, SKIPPER, FLUG, T1, T2] = [1, 3, 4, 5, 6, 7, 8, 9].map(id);
const IBAN = "DE89370400440532013000";
const details = { accountHolder: "Anna Müller", iban: IBAN, paypalHandle: null, weroId: "+4915112345678" };
const SECRET = /DE89|4915112345678|Müller/;
let ghosts: string[] = [];
let debts: Row[] = [];
const names = new Map([[ANNA, "Anna"], [BEN, "Ben"], [CLARA, "Clara"], [SKIPPER, "Skip"]]);
const NOW = Date.parse("2026-07-01T01:00:00Z");
const DAY = 86_400_000;

const row = (owner = ANNA, o: Row = {}): Row => ({
  trip_id: TRIP, person_id: owner, purpose: "prepayment", payer_ids: [BEN, CLARA],
  sealed: sealPaymentDetails(`${TRIP}:${owner}:prepayment`, details), updated_at: "2026-06-01T00:00:00Z", idle_since: null, ...o,
});
/** Anna streckt die Yacht vor, Ben den Flug. Der Skipper hat keinen eigenen Anteil. */
function setup(tables: Record<string, Row[]> = {}, trip: Row = {}) {
  const f = createFakeSupabase({
    trips: [{ id: TRIP, name: "Ostsee", trip_type: "sailing", skipper_id: SKIPPER, end_date: "2026-08-01", settlement_announced_at: null, retention_purged_at: null, ...trip }],
    prepayment_plan: [{ trip_id: TRIP, advancer_person_id: ANNA }],
    prepayment_tranches: [
      { id: T2, trip_id: TRIP, label: "Endzahlung", percent: 60, due_date: "2026-07-01" },
      { id: T1, trip_id: TRIP, label: "1. Anzahlung", percent: 40, due_date: "2026-05-01" },
    ],
    prepayment_obligations: [ANNA, BEN, CLARA].map((person_id) => ({ trip_id: TRIP, person_id, total_amount: 500 })),
    v_prepayment_payments: [],
    prepayment_items: [{ id: FLUG, trip_id: TRIP, label: "Flüge", payee_person_id: BEN }],
    prepayment_item_obligations: [BEN, CLARA].map((person_id) => ({ trip_id: TRIP, item_id: FLUG, person_id, amount: 180 })),
    v_prepayment_item_payments: [],
    v_prepayment_pending: [],
    v_prepayment_item_pending: [],
    persons_private: [...names.keys()].map((person_id) => ({ person_id, email: `${person_id}@example.test` })),
    trip_members: [ANNA, BEN, CLARA, SKIPPER].map((person_id) => ({ trip_id: TRIP, person_id })),
    trip_payment_details: [row()],
    persons: [...names].map(([pid, display_name]) => ({ id: pid, display_name, auth_user_id: ghosts.includes(pid) ? null : `auth-${pid}` })),
    ...tables,
  });
  f.onRpc("simplify_debts", () => ({ data: debts }));
  f.onRpc("bump_login_rate_limit", () => ({ data: true }));
  vi.mocked(createAdminClient).mockReturnValue(f.client as never);
  return f;
}
const as = (personId: string) => vi.mocked(requireMember).mockResolvedValue({ ok: true, personId });
const save = (o: Record<string, string>, payers = [BEN, CLARA]) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ trip_id: TRIP, purpose: "prepayment", ...o })) fd.append(k, v);
  for (const p of payers) fd.append("payer_ids", p);
  return releasePaymentDetails({ status: "idle" }, fd);
};
const paid = (person_id: string, tranche_id: string, paid_amount: number) => ({ trip_id: TRIP, person_id, tranche_id, paid_amount });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PAYMENT_DETAILS_KEY", "nur-fuer-tests-".padEnd(40, "x"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  ghosts = [];
  debts = [];
  as(ANNA);
});

describe("wer sieht die Daten?", () => {
  it("Clara schuldet Anna eine Rate: sieht Daten und die früheste offene Rate", async () => {
    setup();
    as(CLARA);
    expect(await loadPrepaymentInfo(TRIP, "plan")).toMatchObject({
      ok: true, data: { iban: IBAN, weroId: "+4915112345678", amount: "200,00", reference: "Ostsee 1. Anzahlung, Clara" },
    });
  });
  it("erste Rate bezahlt → Betrag der nächsten", async () => {
    setup({ v_prepayment_payments: [paid(CLARA, T1, 200)] });
    as(CLARA);
    expect(await loadPrepaymentInfo(TRIP, "plan")).toMatchObject({ ok: true, data: { amount: "300,00" } });
  });
  it.each([
    ["alles bezahlt", CLARA, { v_prepayment_payments: [paid(CLARA, T1, 500)] }],
    ["Skipper ohne eigenen Anteil", SKIPPER, {}],
    ["vorstreckende Person hat gewechselt", CLARA, { prepayment_plan: [{ trip_id: TRIP, advancer_person_id: BEN }] }],
    ["Anna ist nicht mehr dabei", CLARA, { trip_members: [BEN, CLARA].map((person_id) => ({ trip_id: TRIP, person_id })) }],
  ])("nichts, wenn: %s", async (_n, who, tables) => {
    setup(tables as Record<string, Row[]>);
    as(who);
    const res = await loadPrepaymentInfo(TRIP, "plan");
    expect(res.ok).toBe(false);
    expect(JSON.stringify(res)).not.toMatch(SECRET);
  });
  it("Skipper teilt sich selbst einen Cent bei Anna zu: ohne Freigabe nichts", async () => {
    setup({
      prepayment_items: [{ id: FLUG, trip_id: TRIP, label: "x", payee_person_id: ANNA }],
      prepayment_item_obligations: [{ trip_id: TRIP, item_id: FLUG, person_id: SKIPPER, amount: 0.01 }],
    });
    as(SKIPPER);
    const res = await loadPrepaymentInfo(TRIP, FLUG);
    expect(res.ok).toBe(false);
    expect(JSON.stringify(res)).not.toMatch(SECRET);
  });
  it("schon Gemeldetes wird nicht noch einmal angefordert", async () => {
    const pending = (amount: number) => ({ v_prepayment_pending: [{ trip_id: TRIP, tranche_id: T1, person_id: CLARA, amount }] });
    setup(pending(200));
    as(CLARA);
    expect(await loadPrepaymentInfo(TRIP, "plan")).toMatchObject({ ok: true, data: { amount: "300,00" } });
    // Alles gemeldet, aber noch nicht überwiesen: weiter sichtbar und als gemeldet beschriftet.
    const f = setup(pending(500));
    expect(await loadPrepaymentInfo(TRIP, "plan")).toMatchObject({ ok: true, data: { amount: "500,00", reference: "Ostsee 1. Anzahlung, Clara" } });
    expect((await prepaymentPageState(f.client as never, TRIP, CLARA, NOW))?.myPayments[0].label).toBe("1. Anzahlung (schon gemeldet)");
  });
  it("ein Anteil am Flug öffnet nur Bens Daten, nicht Annas", async () => {
    setup({ prepayment_obligations: [] });
    as(CLARA);
    expect((await loadPrepaymentInfo(TRIP, FLUG)).ok).toBe(false); // Ben hat nichts eingetragen
    setup({ trip_payment_details: [row(BEN)] });
    expect(await loadPrepaymentInfo(TRIP, FLUG)).toMatchObject({ ok: true, data: { amount: "180,00" } });
    setup({ trip_payment_details: [row(BEN)], v_prepayment_item_payments: [{ trip_id: TRIP, item_id: FLUG, person_id: CLARA, paid_amount: 180 }] });
    expect((await loadPrepaymentInfo(TRIP, FLUG)).ok).toBe(false);
  });
  it("wer nicht zum Törn gehört, scheitert am Guard", async () => {
    setup();
    vi.mocked(requireMember).mockResolvedValue({ ok: false, message: "nein" });
    expect((await loadPrepaymentInfo(TRIP, "plan")).ok).toBe(false);
  });
  it("Daten von vor dem Törn gelten nicht als Freigabe nach der Abrechnung", async () => {
    setup({ trip_payment_details: [row(ANNA, { payer_ids: [CLARA] })] }, { settlement_announced_at: "2026-06-30T00:00:00Z" })
      .onRpc("simplify_debts", () => ({ data: [{ from_person_id: CLARA, to_person_id: ANNA, amount: 5 }] }));
    as(CLARA);
    expect((await loadPaymentInfo(TRIP, ANNA)).ok).toBe(false);
  });
  it("die Seite erfährt nur, WAS es gibt", async () => {
    const f = setup({ trip_payment_details: [row(ANNA, { payer_ids: [CLARA] })] });
    const state = (p: string, now = NOW) => prepaymentPageState(f.client as never, TRIP, p, now);
    expect(await state(CLARA)).toEqual({ myPayments: [{ source: "plan", label: "1. Anzahlung", to: ANNA }], payers: [], releasedTo: null });
    expect(await state(ANNA)).toEqual({ myPayments: [], payers: [{ id: BEN, amount: 500 }, { id: CLARA, amount: 500 }], releasedTo: [CLARA] });
    expect(await state(BEN)).toEqual({ myPayments: [], payers: [{ id: CLARA, amount: 180 }], releasedTo: null });
    expect(await state(SKIPPER)).toEqual({ myPayments: [], payers: [], releasedTo: null });
    expect(await state(ANNA, Date.parse("2026-09-15T00:00:00Z"))).toBeNull();
  });
});

describe("eintragen und freigeben", () => {
  beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("speichert verschlüsselt, Mail ohne Daten, füllt später das eigene Formular", async () => {
    const f = setup({ trip_payment_details: [] });
    expect(await save({ wero: "0151 12345678", iban: IBAN, account_holder: "Anna Müller" }, [CLARA, SKIPPER])).toEqual({ status: "ok" });
    expect(f.rows("trip_payment_details")).toMatchObject([{ person_id: ANNA, purpose: "prepayment", payer_ids: [CLARA] }]);
    expect(JSON.stringify(f.writes)).not.toMatch(SECRET);
    const [msgs] = vi.mocked(sendMails).mock.calls[0];
    expect(msgs.map((m) => m.to)).toEqual([`${CLARA}@example.test`]);
    expect(msgs[0].text).toContain(`/trips/${TRIP}/prepayments`);
    expect(JSON.stringify(msgs)).not.toMatch(SECRET);
    expect(await loadOwnPaymentDetails(TRIP)).toMatchObject({ wero: "+4915112345678", account_holder: "Anna Müller" });
    as(CLARA);
    expect(await loadOwnPaymentDetails(TRIP)).toBeNull();
  });
  it("Personen ohne Login bekommen keine Freigabe", async () => {
    ghosts = [CLARA];
    const f = setup({ trip_payment_details: [] });
    expect((await save({ wero: "0151 12345678" }, [CLARA])).status).toBe("error");
    expect(await save({ wero: "0151 12345678" })).toEqual({ status: "ok" });
    expect(f.rows("trip_payment_details")[0].payer_ids).toEqual([BEN]);
    expect((await extendPaymentRelease(TRIP, [CLARA], "prepayment")).ok).toBe(false);
  });
  it("wer nichts vorstreckt, kann nichts eintragen, auch nicht der Skipper für andere", async () => {
    const f = setup({ trip_payment_details: [] });
    for (const p of [SKIPPER, CLARA]) {
      as(p);
      expect((await save({ wero: "0151 12345678" })).status).toBe("error");
    }
    expect(f.rows("trip_payment_details")).toEqual([]);
  });
  it("mehr als 30 Tage nach dem Ende geht nichts mehr", async () => {
    setup({ trip_payment_details: [] }, { end_date: "2026-05-01" });
    expect((await save({ wero: "0151 12345678" })).status).toBe("error");
  });
  it("löschen betrifft nur die eigene Zeile und nicht die Freigabe nach der Abrechnung", async () => {
    const f = setup({ trip_payment_details: [row(), row(BEN), row(ANNA, { purpose: "settlement" })] });
    await deletePaymentDetails(TRIP, "prepayment");
    expect(f.rows("trip_payment_details").map((r) => [r.person_id, r.purpose])).toEqual([[BEN, "prepayment"], [ANNA, "settlement"]]);
  });
});

describe("automatisch löschen", () => {
  const run = (f: ReturnType<typeof setup>, now: number) => cleanupPaymentDetails(f.client as never, now);
  it("bleibt über Monate, solange jemand einen Anteil schuldet", async () => {
    const f = setup({ trip_payment_details: [row(ANNA, { updated_at: "2026-01-01T00:00:00Z" })] });
    for (let d = 0; d < 4; d++) await run(f, NOW + d * DAY);
    expect(f.rows("trip_payment_details")).toHaveLength(1);
  });
  const allPaid = { v_prepayment_payments: [paid(BEN, T1, 500), paid(CLARA, T1, 500)] };
  it("alle Anteile da, aber noch nicht abgerechnet: bleibt für das Formular danach", async () => {
    const f = setup(allPaid);
    for (let d = 0; d < 4; d++) await run(f, NOW + d * DAY);
    expect(f.rows("trip_payment_details")).toHaveLength(1);
  });
  it("abgerechnet und niemand schuldet mehr: nach zwei weiteren Tagen weg", async () => {
    const f = setup(allPaid, { settlement_announced_at: "2026-06-30T00:00:00Z" });
    debts = [{ from_person_id: BEN, to_person_id: ANNA, amount: 5 }];
    f.onRpc("simplify_debts", () => ({ data: debts }));
    for (let d = 0; d < 4; d++) await run(f, NOW + d * DAY);
    expect(f.rows("trip_payment_details")).toHaveLength(1);
    debts = [];
    await run(f, NOW + 4 * DAY);
    expect(await run(f, NOW + 6 * DAY)).toEqual({ deleted: 1, failed: 0 });
  });
  it("30 Tage nach dem Ende weg, auch wenn noch jemand schuldet", async () => {
    const f = setup();
    expect((await run(f, Date.parse("2026-08-30T01:00:00Z"))).deleted).toBe(0);
    expect((await run(f, Date.parse("2026-08-31T01:00:00Z"))).deleted).toBe(1);
  });
  it("Lesefehler zählt, löscht nichts", async () => {
    const f = setup({ trip_payment_details: [row(ANNA, { idle_since: "2026-06-01T00:00:00Z" })] });
    f.failOn({ table: "prepayment_obligations", action: "select" });
    expect(await run(f, NOW)).toEqual({ deleted: 0, failed: 1 });
  });
});
