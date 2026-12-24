import { describe, expect, it } from "vitest";
import { movedNote, netPersonRates, netRates } from "@/lib/prepayments/net-rates";

const rate = (key: string, soll: number, paid: number, pending = 0, dueDate = key) => ({
  key,
  soll,
  paid,
  pending,
  dueDate,
});
const get = (m: ReturnType<typeof netRates>, key: string) => m.get(key)!;

describe("netRates", () => {
  it("Personen kommen dazu: Überschuss aus Rate 1 mindert Rate 2", () => {
    // 3000 € auf 4 → 6 Personen: Anteil 750 → 500, Rate 1 (30 %) 225 → 150.
    const m = netRates([rate("1", 150, 225), rate("2", 350, 0)]);
    expect(get(m, "1")).toEqual({ paid: 150, pending: 0, moved: -75 });
    expect(get(m, "2")).toEqual({ paid: 75, pending: 0, moved: 75 });
  });

  it("ohne Überschuss bleibt jede Zahlung auf ihrer Rate (auch Rate 2 vor Rate 1)", () => {
    const m = netRates([rate("1", 150, 0), rate("2", 350, 350)]);
    expect(get(m, "1").paid).toBe(0);
    expect(get(m, "2").paid).toBe(350);
  });

  it("füllt die früheste Fälligkeit zuerst, unabhängig von der Listenreihenfolge", () => {
    const m = netRates([
      rate("c", 100, 0, 0, "2027-03-01"),
      rate("a", 100, 180, 0, "2027-01-01"),
      rate("b", 100, 0, 0, "2027-02-01"),
    ]);
    expect([get(m, "a").paid, get(m, "b").paid, get(m, "c").paid]).toEqual([100, 80, 0]);
  });

  it("Rest ohne offene Rate bleibt als Überzahlung stehen, Σ unverändert", () => {
    const m = netRates([rate("1", 100, 260), rate("2", 100, 0)]);
    expect(get(m, "1").paid).toBe(160);
    expect(get(m, "2").paid).toBe(100);
  });

  it("Soll 0 auf allen Raten: nichts verschieben", () => {
    const m = netRates([rate("1", 0, 50), rate("2", 0, 0)]);
    expect(get(m, "1").paid).toBe(50);
  });

  it("Meldung über die alte Summe: Überschuss der Meldung deckt andere Lücken, nie über das Soll", () => {
    const m = netRates([rate("1", 150, 225), rate("2", 350, 0, 350), rate("3", 100, 0)]);
    expect(get(m, "2")).toEqual({ paid: 75, pending: 275, moved: 75 });
    expect(get(m, "3").pending).toBe(75);
  });

  it("rechnet in Cent", () => {
    const m = netRates([rate("1", 0.1, 0.3), rate("2", 0.2, 0)]);
    expect(get(m, "2").paid).toBe(0.2);
    expect(get(m, "1").paid).toBe(0.1);
  });

  it("movedNote nennt Richtung und Betrag", () => {
    expect(movedNote(75)).toContain("Überschuss");
    expect(movedNote(-75)).toContain("verrechnet");
    expect(movedNote(0)).toBe("");
  });
});

describe("netPersonRates — Rundung", () => {
  const tranches = (percents: number[]) =>
    percents.map((percent, i) => ({ id: `t${i}`, percent, due_date: `2026-0${i + 1}-01` }));
  const sums = (total: number, percents: number[], paidFirst: number) => {
    const rows = [...netPersonRates(total, tranches(percents), (id) => (id === "t0" ? paidFirst : 0)).values()];
    return {
      open: Math.round(rows.reduce((s, r) => s + r.open, 0) * 100) / 100,
      over: Math.round(rows.reduce((s, r) => s + Math.max(0, r.paid - r.soll), 0) * 100) / 100,
    };
  };

  it("voll gezahlt bleibt nichts offen und nichts überzahlt", () => {
    expect(sums(100.02, [25, 25, 25, 25], 100.02)).toEqual({ open: 0, over: 0 });
    expect(sums(10.03, [33.33, 33.33, 33.34], 10.03)).toEqual({ open: 0, over: 0 });
    expect(sums(100.02, [25, 25, 25, 25], 110.02)).toEqual({ open: 0, over: 10 });
  });
});
