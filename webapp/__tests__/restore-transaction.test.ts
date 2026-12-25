import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/get-current-person", () => ({ getCurrentPerson: vi.fn() }));
vi.mock("@/lib/auth/authz", () => ({
  isAdmin: vi.fn(async () => false), requireMember: vi.fn(), requireSkipperOrAdmin: vi.fn(), requireSkipperAdminOrAdvancer: vi.fn(),
}));

import { deleteTransaction, restoreTransaction } from "@/lib/actions/transactions";
import { requireMember, requireSkipperAdminOrAdvancer, requireSkipperOrAdmin } from "@/lib/auth/authz";
import { createAdminClient } from "@/lib/supabase/admin";
import { createFakeSupabase, type Row } from "./helpers/fake-supabase";

const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [TRIP, OTHER_TRIP, ANNA, BEN, CARL, TX, RATE] = [1, 2, 3, 4, 5, 6, 7].map(id);
const no = { ok: false as const, message: "nein" };

function setup(tx: Row = {}, extra: Record<string, Row[]> = {}) {
  const f = createFakeSupabase({
    trips: [{ id: TRIP, archived: false, start_date: "2026-06-01", end_date: "2026-06-10" }],
    trip_members: [ANNA, BEN].map((person_id) => ({ trip_id: TRIP, person_id })),
    transactions: [{
      id: TX, trip_id: TRIP, type: "expense", date: "2026-06-02", split_type: "equal", paid_by: BEN, created_by: BEN,
      credit_from: null, credit_to: null, credit_to_all: false, tranche_id: null, item_id: null, category_id: null,
      deleted_at: "2026-06-03T10:00:00Z", deleted_pool: "bordkasse", ...tx,
    }],
    transaction_participants: [], trip_categories: [], audit_log: [], ...extra,
  });
  f.onRpc("mark_post_settlement_change", () => ({ data: null }));
  vi.mocked(createAdminClient).mockReturnValue(f.client as never);
  return f;
}
const as = (personId: string, lead = false) => {
  vi.mocked(requireMember).mockResolvedValue({ ok: true, personId });
  vi.mocked(requireSkipperOrAdmin).mockResolvedValue(lead ? { ok: true, personId } : no);
  vi.mocked(requireSkipperAdminOrAdvancer).mockResolvedValue(lead ? { ok: true, personId } : no);
};
const stillDeleted = (f: ReturnType<typeof setup>) => expect(f.rows("transactions")[0].deleted_at).not.toBeNull();

beforeEach(() => { vi.clearAllMocks(); as(BEN); });

describe("restoreTransaction", () => {
  it("holt die eigene Ausgabe zurück und setzt den Bilanz-Marker", async () => {
    const f = setup();
    expect(await restoreTransaction(TX, TRIP)).toEqual({ ok: true });
    expect(f.rows("transactions")[0]).toMatchObject({ deleted_at: null, deleted_pool: null });
    expect(f.rpcCalls.map((c) => c.name)).toContain("mark_post_settlement_change");
  });
  it("Löschen und Zurückholen ergeben wieder denselben Stand", async () => {
    const f = setup({ deleted_at: null, deleted_pool: null });
    expect(await deleteTransaction(TX, TRIP)).toMatchObject({ ok: true, restorable: true });
    expect(f.rows("transactions")[0].deleted_pool).toBe("bordkasse");
    expect((await restoreTransaction(TX, TRIP)).ok).toBe(true);
    expect(f.rows("transactions")[0].deleted_at).toBeNull();
  });
  it("schon zurückgeholt: kein zweiter Schreibzugriff", async () => {
    const f = setup({ deleted_at: null });
    expect(await restoreTransaction(TX, TRIP)).toEqual({ ok: true });
    expect(f.writes).toEqual([]);
  });

  it.each<[string, Row, () => void]>([
    ["fremde Ausgabe als Crewmitglied", { created_by: ANNA }, () => as(BEN)],
    ["eigene Gutschrift ohne Skipper-Rolle", { type: "credit", split_type: null, paid_by: null, credit_from: BEN, credit_to: ANNA }, () => as(BEN)],
    ["Buchung eines anderen Törns", { trip_id: OTHER_TRIP }, () => as(BEN, true)],
    ["zahlende Person nicht mehr dabei", { paid_by: CARL }, () => as(BEN, true)],
    ["Einzahlung zur Anzahlung", { type: "credit", split_type: null, paid_by: null, credit_from: BEN, credit_to: ANNA, tranche_id: RATE, deleted_pool: "tranche" }, () => as(ANNA, true)],
    ["Buchung einer weiteren Zahlung", { item_id: id(9), deleted_pool: "item" }, () => as(ANNA, true)],
    ["vor 0069 gelöscht", { deleted_pool: null }, () => as(ANNA, true)],
    ["Rate inzwischen gelöscht", { deleted_pool: "tranche", tranche_id: null }, () => as(ANNA, true)],
    ["Überweisung mit Rate ohne passende Rolle", { deleted_pool: "tranche", tranche_id: RATE }, () => as(BEN)],
    ["„An Bord“ außerhalb des Törns", { split_type: "on_board", date: "2026-07-01" }, () => as(BEN)],
    ["individuell ohne Beteiligte", { split_type: "individual" }, () => as(BEN)],
    ["Gutschrift von A an A", { type: "credit", split_type: null, paid_by: null, credit_from: BEN, credit_to: BEN }, () => as(ANNA, true)],
    ["anonymisierte Buchung", { paid_by: null }, () => as(ANNA, true)],
  ])("lehnt ab: %s", async (_n, tx, login) => {
    const f = setup(tx);
    login();
    const res = await restoreTransaction(TX, TRIP);
    expect(res.ok).toBe(false);
    stillDeleted(f);
  });
  it("lehnt ab, wenn eine beteiligte Person fehlt", async () => {
    const f = setup({ split_type: "individual" }, { transaction_participants: [{ transaction_id: TX, person_id: CARL }] });
    expect((await restoreTransaction(TX, TRIP)).ok).toBe(false);
    stillDeleted(f);
  });
  it("lehnt im archivierten Törn ab", async () => {
    const f = setup({}, { trips: [{ id: TRIP, archived: true }] });
    expect((await restoreTransaction(TX, TRIP)).ok).toBe(false);
    stillDeleted(f);
  });
  it("Überweisung mit Rate: der Skipper darf", async () => {
    const f = setup({ deleted_pool: "tranche", tranche_id: RATE });
    as(ANNA, true);
    expect((await restoreTransaction(TX, TRIP)).ok).toBe(true);
    expect(f.rows("transactions")[0].deleted_at).toBeNull();
  });
});

it("Rate verschwindet zwischen Prüfung und Schreiben: nichts rutscht in die Bordkasse", async () => {
  const f = setup({ deleted_pool: "tranche", tranche_id: RATE });
  as(ANNA, true);
  f.onFrom("transaction_participants", 1, () => { f.rows("transactions")[0].tranche_id = null; });
  expect((await restoreTransaction(TX, TRIP)).ok).toBe(false);
  stillDeleted(f);
});

describe("deleteTransaction meldet Fehler", () => {
  it("Schreibfehler", async () => {
    const f = setup({ deleted_at: null, deleted_pool: null });
    f.failOn({ table: "transactions", action: "update" });
    expect(await deleteTransaction(TX, TRIP)).toMatchObject({ ok: false, message: expect.stringContaining("Löschen fehlgeschlagen") });
    expect(f.rows("audit_log")).toEqual([]);
  });
  it("„Rückgängig“ für eine Überweisung mit Rate nur mit passender Rolle", async () => {
    const tx = { tranche_id: RATE, deleted_at: null, deleted_pool: null };
    setup(tx);
    expect(await deleteTransaction(TX, TRIP)).toMatchObject({ ok: true, restorable: false });
    as(ANNA, true);
    setup(tx);
    expect(await deleteTransaction(TX, TRIP)).toMatchObject({ ok: true, restorable: true });
  });
  it("Einzahlungen sind nicht wiederherstellbar", async () => {
    setup({ type: "credit", credit_from: BEN, credit_to: ANNA, tranche_id: RATE, deleted_at: null, deleted_pool: null });
    as(ANNA, true);
    expect(await deleteTransaction(TX, TRIP)).toMatchObject({ ok: true, restorable: false });
  });
});
