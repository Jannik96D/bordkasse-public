import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

import { cleanupPaymentDetails, deleteSettledPaymentDetails } from "@/lib/payments/retention";
import { createFakeSupabase, type Row } from "./helpers/fake-supabase";

const NOW = Date.parse("2026-07-20T01:00:00Z");
const ago = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

/** Offene Überweisungen je Törn: empfangende Personen. */
function setup(trips: Row[], open: Record<string, string[]> = {}, updatedAt = ago(20)) {
  const f = createFakeSupabase({
    person_payment_details: [{ person_id: "anna", sealed: "x", updated_at: updatedAt }],
    trip_members: trips.map((t) => ({ trip_id: t.id, person_id: "anna" })),
    trips: trips.map((t) => ({ end_date: "2026-07-01", settlement_announced_at: null, retention_purged_at: null, ...t })),
  });
  f.onRpc("simplify_debts", (a) => ({ data: (open[a.p_trip_id as string] ?? []).map((to_person_id) => ({ to_person_id })) }));
  return f;
}
const left = (f: ReturnType<typeof setup>) => f.rows("person_payment_details").length;
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("nach einem Bezahlt-Häkchen", () => {
  it("löscht, wenn niemand mehr an die Person zahlt", async () => {
    const f = setup([{ id: "t1", settlement_announced_at: ago(10) }], { t1: ["ben"] });
    await deleteSettledPaymentDetails(f.client as never, "anna");
    expect(left(f)).toBe(0);
  });
  it.each<[string, Row[], Record<string, string[]>]>([
    ["im selben Törn fehlt noch eine Zahlung", [{ id: "t1", settlement_announced_at: ago(10) }], { t1: ["anna"] }],
    ["in einem anderen abgerechneten Törn fehlt noch eine", [{ id: "t1", settlement_announced_at: ago(10) }, { id: "t2", settlement_announced_at: ago(3) }], { t2: ["anna"] }],
  ])("behält sie, solange: %s", async (_n, trips, open) => {
    const f = setup(trips, open);
    await deleteSettledPaymentDetails(f.client as never, "anna");
    expect(left(f)).toBe(1);
  });
  it("Lesefehler: nichts löschen, nicht werfen", async () => {
    const f = setup([{ id: "t1", settlement_announced_at: ago(10) }]);
    f.failOn({ table: "trips", action: "select" });
    await deleteSettledPaymentDetails(f.client as never, "anna");
    expect(left(f)).toBe(1);
  });
});

describe("täglicher Lauf", () => {
  const run = (f: ReturnType<typeof setup>) => cleanupPaymentDetails(f.client as never, NOW);
  it.each<[string, Row[], Record<string, string[]>, string, number]>([
    ["abgerechnet, nichts offen → weg", [{ id: "t1", settlement_announced_at: ago(5) }], {}, ago(20), 0],
    ["… auch wenn der nächste Törn schon geplant ist", [{ id: "t1", settlement_announced_at: ago(5) }, { id: "t2", end_date: "2026-09-01" }], {}, ago(20), 0],
    ["noch offen → bleibt", [{ id: "t1", settlement_announced_at: ago(5) }], { t1: ["anna"] }, ago(20), 1],
    ["erst nach der letzten Abrechnung eingetragen, neuer Törn steht an → bleibt", [{ id: "t1", settlement_announced_at: ago(40) }, { id: "t2", end_date: "2026-09-01" }], {}, ago(20), 1],
    ["Törn nie abgerechnet und lange vorbei → weg", [{ id: "t1", end_date: "2026-01-01" }], {}, ago(20), 0],
    ["kein Törn, gerade eingetragen → bleibt", [], {}, ago(2), 1],
    ["kein Törn, eine Woche ungenutzt → weg", [], {}, ago(8), 0],
    ["Törn schon gelöscht → zählt nicht", [{ id: "t1", settlement_announced_at: ago(5), retention_purged_at: ago(1) }], { t1: ["anna"] }, ago(20), 0],
  ])("%s", async (_n, trips, open, updated, expected) => {
    const f = setup(trips, open, updated);
    expect(await run(f)).toEqual({ deleted: 1 - expected, failed: 0 });
    expect(left(f)).toBe(expected);
  });
  it("währenddessen neu gespeichert → bleibt", async () => {
    const f = setup([], {}, ago(8));
    f.onFrom("trip_members", 1, () => { f.rows("person_payment_details")[0].updated_at = ago(0); });
    await run(f);
    expect(left(f)).toBe(1);
  });
  it("Fehler zählt, löscht nichts", async () => {
    const f = setup([{ id: "t1", settlement_announced_at: ago(5) }]);
    f.failOn({ table: "trip_members", action: "select" });
    expect(await run(f)).toEqual({ deleted: 0, failed: 1 });
    expect(left(f)).toBe(1);
  });
});
