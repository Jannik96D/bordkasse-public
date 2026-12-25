// Abgerechnete, beendete Törns lassen sich vom Eigentümer/Admin komplett
// löschen (Test-Törns sollen nicht in der Statistik stehen) — nur mit
// Törnname als Bestätigung und nur, wenn kein Geld mehr offen ist.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/authz", () => ({
  requireSkipperOrAdmin: vi.fn(),
  requireTripOwnerOrAdmin: vi.fn(),
  requireAdmin: vi.fn(),
  requireAdminOrTripCreator: vi.fn(),
  isAdmin: vi.fn(),
}));
vi.mock("@/lib/queries/prepayments", () => ({ getPrepaymentPoolBalances: vi.fn(), countPendingPayments: vi.fn() }));
vi.mock("@/lib/queries/prepayment-items", () => ({ getItemPotBalances: vi.fn(), getItems: vi.fn() }));
vi.mock("@/lib/queries/surplus", () => ({ getSurpluses: vi.fn() }));
vi.mock("@/lib/db/audit", () => ({ logAudit: vi.fn() }));

import { deleteTrip } from "@/lib/actions/trips";
import { requireTripOwnerOrAdmin } from "@/lib/auth/authz";
import { createAdminClient } from "@/lib/supabase/admin";
import { countPendingPayments, getPrepaymentPoolBalances } from "@/lib/queries/prepayments";
import { getItemPotBalances, getItems } from "@/lib/queries/prepayment-items";
import { getSurpluses } from "@/lib/queries/surplus";
import { logAudit } from "@/lib/db/audit";
import { matchesTripName } from "@/lib/trip-name";

const TRIP = "aaaaaaaa-0000-4000-8000-000000000001";
const P1 = "aaaaaaaa-0000-4000-8000-000000000002";
const NAME = "Test Törn 2026";

let trip: Record<string, unknown>;
let calls: string[];
let deletedIds: string[];
let deleteError: { message: string } | null;
const rpc = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-10T12:00:00"));
  trip = {
    name: NAME,
    end_date: "2026-10-09",
    settlement_announced_at: "2026-10-09T18:00:00Z",
    retention_purged_at: null,
  };
  calls = [];
  deletedIds = [];
  deleteError = null;
  vi.mocked(requireTripOwnerOrAdmin).mockReset().mockResolvedValue({ ok: true, personId: P1 });
  rpc.mockReset().mockImplementation(async () => {
    calls.push("purge");
    return { data: "ok", error: null };
  });
  vi.mocked(createAdminClient).mockReturnValue({
    rpc,
    from: (table: string) => {
      if (table !== "trips") throw new Error(`unerwartete Tabelle ${table}`);
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: trip, error: null }) }) }),
        delete: () => ({
          eq: async (_col: string, id: string) => {
            calls.push("delete");
            deletedIds.push(id);
            return { error: deleteError };
          },
        }),
      };
    },
  } as never);
  vi.mocked(getPrepaymentPoolBalances).mockReset().mockResolvedValue([]);
  vi.mocked(getItemPotBalances).mockReset().mockResolvedValue(new Map());
  vi.mocked(getSurpluses).mockReset().mockResolvedValue([]);
  vi.mocked(countPendingPayments).mockReset().mockResolvedValue(0);
  vi.mocked(getItems).mockReset().mockResolvedValue([]);
  vi.mocked(logAudit).mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const expectNothingDeleted = () => expect(calls).toEqual([]);

describe("deleteTrip bei abgerechneten Törns", () => {
  it("leert erst die Daten, löscht dann genau diesen Törn", async () => {
    expect(await deleteTrip(TRIP, NAME)).toEqual({ ok: true });
    expect(calls).toEqual(["purge", "delete"]);
    expect(rpc).toHaveBeenCalledWith("purge_trip_data", { p_trip_id: TRIP, p_force: true });
    expect(deletedIds).toEqual([TRIP]);
    expect(logAudit).toHaveBeenCalledOnce();
  });

  it("lehnt Nicht-Eigentümer ab", async () => {
    vi.mocked(requireTripOwnerOrAdmin).mockResolvedValue({ ok: false, message: "nein" });
    expect((await deleteTrip(TRIP, NAME)).ok).toBe(false);
    expectNothingDeleted();
  });

  it.each([undefined, "", "Anderer Törn", null, {}])("lehnt ohne passenden Namen ab (%s)", async (name) => {
    const res = await deleteTrip(TRIP, name as string);
    expect(res.ok).toBe(false);
    expect(res.message).toContain("Name");
    expectNothingDeleted();
  });

  it("lehnt am letzten Törntag noch ab", async () => {
    trip.end_date = "2026-10-10";
    const res = await deleteTrip(TRIP, NAME);
    expect(res.message).toContain("läuft aber noch");
    expectNothingDeleted();
  });

  it("lehnt bei offenen Schulden ab und lässt den Törn stehen", async () => {
    rpc.mockResolvedValue({ data: "debts_open", error: null });
    const res = await deleteTrip(TRIP, NAME);
    expect(res.message).toContain("offene Schulden");
    expect(deletedIds).toEqual([]);
  });

  it.each([
    { data: null, error: { message: "kaputt" } },
    { data: "etwas_neues", error: null },
  ])("löscht nicht, wenn die Datenlöschung nicht ok meldet", async (answer) => {
    rpc.mockResolvedValue(answer);
    expect((await deleteTrip(TRIP, NAME)).ok).toBe(false);
    expect(deletedIds).toEqual([]);
  });

  it("lehnt bei offener Anzahlung ab", async () => {
    vi.mocked(getPrepaymentPoolBalances).mockResolvedValue([{ person_id: P1, soll: 100, paid: 40, balance: -60 }]);
    expect((await deleteTrip(TRIP, NAME)).message).toContain("Anzahlung");
    expectNothingDeleted();
  });

  it("lehnt bei gemeldeter, unbestätigter Anzahlung ab, auch wenn das Soll gedeckt ist", async () => {
    vi.mocked(getPrepaymentPoolBalances).mockResolvedValue([{ person_id: P1, soll: 100, paid: 100, balance: 0 }]);
    vi.mocked(countPendingPayments).mockResolvedValue(1);
    expect((await deleteTrip(TRIP, NAME)).message).toContain("bestätigen oder ablehnen");
    expectNothingDeleted();
  });

  it("löscht nicht, wenn die Meldungen nicht lesbar sind", async () => {
    vi.mocked(countPendingPayments).mockRejectedValue(new Error("DB weg"));
    expect((await deleteTrip(TRIP, NAME)).ok).toBe(false);
    expectNothingDeleted();
  });

  it("lehnt bei einer Überzahlung ab, die nicht in die Bordkasse übernommen wurde", async () => {
    vi.mocked(getPrepaymentPoolBalances).mockResolvedValue([{ person_id: P1, soll: 100, paid: 140, balance: 40 }]);
    expect((await deleteTrip(TRIP, NAME)).message).toContain("Anzahlung");
    expectNothingDeleted();
  });

  it("rechnet einen Überschuss nur der Person an, die ihn eingezahlt hat", async () => {
    vi.mocked(getPrepaymentPoolBalances).mockResolvedValue([
      { person_id: "ben", soll: 100, paid: 140, balance: 40 },
      { person_id: "clara", soll: 100, paid: 100, balance: 0 },
    ]);
    vi.mocked(getSurpluses).mockResolvedValue([{ person_id: "ben", advancer_id: P1, amount: 40, item_id: null }]);
    expect((await deleteTrip(TRIP, NAME)).ok).toBe(true);
  });

  it("lehnt bei offenen weiteren Zahlungen ab", async () => {
    vi.mocked(getItemPotBalances).mockResolvedValue(new Map([[P1, 12]]));
    expect((await deleteTrip(TRIP, NAME)).message).toContain("weiteren Zahlungen");
    expectNothingDeleted();
  });

  // Ohne jede Buchung sind die Salden leer, der Anteil ist trotzdem offen.
  const item = (cell: { person_id: string; soll: number; paid: number; pending: number }) =>
    [{ payee_person_id: P1, cells: [cell] }] as never;
  it.each([
    { person_id: "ben", soll: 180, paid: 0, pending: 0 },
    { person_id: "ben", soll: 180, paid: 0, pending: 180 },
    { person_id: "ben", soll: 180, paid: 180, pending: 20 },
  ])("lehnt bei unbezahltem oder nur gemeldetem Anteil ab (%o)", async (cell) => {
    vi.mocked(getItems).mockResolvedValue(item(cell));
    expect((await deleteTrip(TRIP, NAME)).message).toContain("weiteren Zahlungen");
    expectNothingDeleted();
  });

  it.each([
    { person_id: "ben", soll: 180, paid: 180, pending: 0 },
    { person_id: P1, soll: 180, paid: 0, pending: 0 },
  ])("bezahlter Anteil bzw. eigener Anteil der vorstreckenden Person blockt nicht (%o)", async (cell) => {
    vi.mocked(getItems).mockResolvedValue(item(cell));
    expect((await deleteTrip(TRIP, NAME)).ok).toBe(true);
  });

  it("löscht nicht, wenn der Zahlungsstand nicht lesbar ist", async () => {
    vi.mocked(getPrepaymentPoolBalances).mockRejectedValue(new Error("DB weg"));
    expect((await deleteTrip(TRIP, NAME)).ok).toBe(false);
    expectNothingDeleted();
  });

  it("bereits anonymisierter Törn: nur noch die Zeile samt Statistik löschen", async () => {
    trip.retention_purged_at = "2026-10-10T01:00:00Z";
    expect((await deleteTrip(TRIP, NAME)).ok).toBe(true);
    expect(calls).toEqual(["delete"]);
  });

  it("Cron war schneller (already_purged) → Törn wird trotzdem gelöscht", async () => {
    rpc.mockResolvedValue({ data: "already_purged", error: null });
    expect((await deleteTrip(TRIP, NAME)).ok).toBe(true);
    expect(deletedIds).toEqual([TRIP]);
  });

  it("scheitert erst das Löschen der Zeile, sagt die Meldung, was schon weg ist", async () => {
    deleteError = { message: "timeout" };
    const res = await deleteTrip(TRIP, NAME);
    expect(res.ok).toBe(false);
    expect(res.message).toContain("Daten sind gelöscht");
    expect(logAudit).not.toHaveBeenCalled();
  });
});

describe("matchesTripName", () => {
  it("ignoriert Groß-/Kleinschreibung und Leerzeichen", () => {
    expect(matchesTripName("  test  törn 2026 ", NAME)).toBe(true);
    expect(matchesTripName("Test Törn 2026".normalize("NFD"), NAME)).toBe(true);
  });
  it("nimmt typografische Zeichen der Handytastatur an", () => {
    expect(matchesTripName("Anna’s „Törn“ – 2026", `Anna's "Törn" - 2026`)).toBe(true);
    expect(matchesTripName("Annas Törn", "Anna's Törn")).toBe(false);
  });
  it("leere Eingabe passt nie", () => {
    expect(matchesTripName(" ", " ")).toBe(false);
  });
});
