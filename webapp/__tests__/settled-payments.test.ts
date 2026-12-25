/**
 * 0068 — ein Häkchen ist eine echte Zahlung: gebucht wird nur über
 * `settle_debt`, aufgehoben nur über die ID der Zahlung.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/authz", () => ({ requireMember: vi.fn(), requireSkipperOrAdmin: vi.fn() }));
vi.mock("@/lib/db/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/email/send", () => ({ sendMails: vi.fn(async () => []) }));
vi.mock("@/lib/notify/web-push", () => ({ sendPushToPersons: vi.fn() }));

import { toggleDebtSettled } from "@/lib/actions/settled-debts";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireMember, requireSkipperOrAdmin } from "@/lib/auth/authz";
import { personHasBookingTrace } from "@/lib/auth/cross-trip";
import { createFakeSupabase } from "./helpers/fake-supabase";

const TRIP = "aaaaaaaa-0000-4000-8000-000000000010";
const ANNA = "aaaaaaaa-0000-4000-8000-000000000001";
const BEN = "aaaaaaaa-0000-4000-8000-000000000002";
const CARL = "aaaaaaaa-0000-4000-8000-000000000003";
const PAY = "aaaaaaaa-0000-4000-8000-000000000099";

function fake(settled: Record<string, unknown>[] = []) {
  const f = createFakeSupabase({
    trips: [{ id: TRIP, settlement_announced_at: "2026-01-01", name: "T" }],
    settled_debts: settled,
    transactions: [],
    transaction_participants: [],
    prepayment_items: [],
  });
  vi.mocked(createAdminClient).mockReturnValue(f.client as never);
  return f;
}
const as = (personId: string, lead = false) => {
  vi.mocked(requireMember).mockResolvedValue({ ok: true, personId } as never);
  vi.mocked(requireSkipperOrAdmin).mockResolvedValue(lead ? { ok: true, personId } : { ok: false, message: "nein" });
};
const base = { tripId: TRIP, fromPersonId: BEN, toPersonId: ANNA, amount: 50 };
const paid = { id: PAY, trip_id: TRIP, from_person_id: BEN, to_person_id: ANNA, amount: 50, applies: true };

beforeEach(() => vi.clearAllMocks());

describe("Häkchen setzen", () => {
  it("bucht über settle_debt mit dem Akteur", async () => {
    as(BEN);
    const f = fake();
    f.onRpc("settle_debt", () => ({ data: [{ id: PAY, amount: 50 }] }));
    expect((await toggleDebtSettled({ ...base, settled: true })).ok).toBe(true);
    expect(f.rpcCalls.filter((c) => c.name !== "bump_login_rate_limit")).toEqual([
      { name: "settle_debt", args: { p_trip_id: TRIP, p_from: BEN, p_to: ANNA, p_amount: 50, p_by: BEN } },
    ]);
  });

  it("meldet eine nicht (mehr) bestehende Schuld", async () => {
    as(BEN);
    const f = fake();
    f.onRpc("settle_debt", () => ({ data: [] }));
    const res = await toggleDebtSettled({ ...base, settled: true });
    expect(res.ok).toBe(false);
    expect(res.message).toContain("nicht (mehr)");
  });

  it("die Leitung darf stellvertretend, gebucht unter ihrem Namen", async () => {
    as(CARL, true);
    const f = fake();
    f.onRpc("settle_debt", () => ({ data: [{ id: PAY, amount: 50 }] }));
    expect((await toggleDebtSettled({ ...base, settled: true })).ok).toBe(true);
    expect(f.rpcCalls.find((c) => c.name === "settle_debt")?.args).toMatchObject({ p_by: CARL });
  });

  it("Unbeteiligte dürfen nicht", async () => {
    as(CARL);
    const f = fake();
    expect((await toggleDebtSettled({ ...base, settled: true })).ok).toBe(false);
    expect(f.rpcCalls).toEqual([]);
  });
});

describe("Häkchen entfernen", () => {
  it("die Leitung darf ein fremdes Häkchen entfernen, Unbeteiligte nicht", async () => {
    as(CARL);
    const a = fake([paid]);
    expect((await toggleDebtSettled({ ...base, settled: false, settlementId: PAY })).ok).toBe(false);
    expect(a.rows("settled_debts")).toHaveLength(1);
    as(CARL, true);
    const b = fake([paid]);
    expect((await toggleDebtSettled({ ...base, settled: false, settlementId: PAY })).ok).toBe(true);
    expect(b.rows("settled_debts")).toHaveLength(0);
  });

  it("löscht genau die Zahlung mit dieser ID", async () => {
    as(ANNA);
    const f = fake([paid, { ...paid, id: "aaaaaaaa-0000-4000-8000-000000000098" }]);
    expect((await toggleDebtSettled({ ...base, settled: false, settlementId: PAY })).ok).toBe(true);
    expect(f.tables.settled_debts.map((r) => r.id)).toEqual(["aaaaaaaa-0000-4000-8000-000000000098"]);
  });

  it("prüft die Berechtigung an der Zeile, nicht an den Formularwerten", async () => {
    as(CARL);
    const f = fake([paid]);
    const res = await toggleDebtSettled({ ...base, fromPersonId: CARL, settled: false, settlementId: PAY });
    expect(res.ok).toBe(false);
    expect(f.tables.settled_debts).toHaveLength(1);
  });

  it("ohne ID passiert nichts", async () => {
    as(ANNA);
    const f = fake([paid]);
    expect((await toggleDebtSettled({ ...base, settled: false })).ok).toBe(false);
    expect(f.tables.settled_debts).toHaveLength(1);
  });
});

describe("Buchungsspur", () => {
  it("eine zählende Zahlung hält die Person in der Crew, eine alte nicht", async () => {
    const f = fake([paid]);
    expect(await personHasBookingTrace(f.client as never, TRIP, BEN)).toBe(true);
    expect(await personHasBookingTrace(f.client as never, TRIP, CARL)).toBe(false);
    f.tables.settled_debts[0].applies = false;
    expect(await personHasBookingTrace(f.client as never, TRIP, BEN)).toBe(false);
  });
});
