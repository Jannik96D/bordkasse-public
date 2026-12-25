/** Beim Hinzufügen entscheidet man, wo die neue Person dabei ist. */
import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { applyJoinChoice } from "@/lib/prepayments/join";
import { createFakeSupabase } from "./helpers/fake-supabase";

const T = "trip";
const [A, B, NEU] = ["a", "b", "neu"];

function fake(opts: { method?: string; split?: string; providerPaid?: boolean } = {}) {
  const f = createFakeSupabase({
    trips: [{ id: T, start_date: "2027-05-01", end_date: "2027-05-10" }],
    trip_members: [A, B, NEU].map((p) => ({ trip_id: T, person_id: p, on_board_from: null, on_board_to: null, in_prepayment: true })),
    prepayment_plan: [{ trip_id: T, split_method: opts.method ?? "gleichmaessig", total_amount: 900 }],
    prepayment_obligations: [A, B].map((p) => ({ trip_id: T, person_id: p, total_amount: 450 })),
    prepayment_items: [{ id: "i", trip_id: T, label: "Flüge", total_amount: 300, split_type: opts.split ?? "gleichmaessig" }],
    prepayment_item_obligations: [A, B].map((p) => ({ item_id: "i", trip_id: T, person_id: p, amount: 150 })),
    transactions: opts.providerPaid ? [{ id: "x", trip_id: T, item_id: "i", type: "expense", deleted_at: null }] : [],
    prepayment_item_reminder_log: [],
  });
  f.onRpc("mark_post_settlement_change", () => ({}));
  return f;
}
const run = (f: ReturnType<typeof fake>, plan: boolean, itemIds: string[]) =>
  applyJoinChoice(f.client as never, T, NEU, { plan, itemIds });
const soll = (f: ReturnType<typeof fake>, table: string, key: string) =>
  Object.fromEntries(f.tables[table].map((o) => [o.person_id, o[key]]));
const flag = (f: ReturnType<typeof fake>) => f.tables.trip_members.find((m) => m.person_id === NEU)!.in_prepayment;

describe("applyJoinChoice", () => {
  it("ohne Haken ändert sich an keiner Zahlung etwas, die Person zählt nicht mit", async () => {
    const f = fake();
    expect(await run(f, false, [])).toEqual([]);
    expect(flag(f)).toBe(false);
    expect(soll(f, "prepayment_obligations", "total_amount")).toEqual({ a: 450, b: 450 });
    expect(soll(f, "prepayment_item_obligations", "amount")).toEqual({ a: 150, b: 150 });
  });

  it("mit Haken wird neu auf drei verteilt", async () => {
    const f = fake();
    expect(await run(f, true, ["i"])).toEqual([]);
    expect(flag(f)).toBe(true);
    expect(soll(f, "prepayment_obligations", "total_amount")).toEqual({ a: 300, b: 300, neu: 300 });
    expect(soll(f, "prepayment_item_obligations", "amount")).toEqual({ a: 100, b: 100, neu: 100 });
    expect(f.rpcCalls.map((c) => c.name)).toContain("mark_post_settlement_change");
  });

  it("ohne Plan wird nicht nach der Anzahlung gefragt und nichts markiert", async () => {
    const f = fake();
    await applyJoinChoice(f.client as never, T, NEU, { plan: null, itemIds: ["i"] });
    expect(flag(f)).toBe(true);
    expect(f.rpcCalls.map((c) => c.name)).toContain("mark_post_settlement_change");
  });

  it("eine fremde Zahlung wird nicht angefasst", async () => {
    const f = fake();
    f.tables.prepayment_items[0].trip_id = "anderer";
    expect(await run(f, false, ["i"])).toHaveLength(1);
    expect(soll(f, "prepayment_item_obligations", "amount")).toEqual({ a: 150, b: 150 });
  });

  it("individuell, Kojen oder schon überwiesen: Hinweis statt Änderung", async () => {
    const f = fake({ method: "kojen", split: "individuell" });
    expect(await run(f, true, ["i"])).toHaveLength(2);
    const g = fake({ providerPaid: true });
    expect((await run(g, false, ["i"]))[0]).toContain("an den Anbieter");
    expect(soll(g, "prepayment_item_obligations", "amount")).toEqual({ a: 150, b: 150 });
  });
});
