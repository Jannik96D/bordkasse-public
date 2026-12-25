/**
 * Vitest-Suite für die Berechnungslogik.
 *
 * Deckt Test-Szenarien S1–S7 aus docs/calculation-rules.md ab.
 * Wird auch als "Property-Test" verwendet, um TS-Mirror und SQL-View
 * konsistent zu halten — wenn ein S-Szenario hier passt, sollte das
 * gleiche Setup gegen die DB ebenfalls passen (siehe supabase/_smoke_tests.sql).
 */

import { describe, expect, it } from "vitest";
import {
  calculateShares,
  computeBalances,
  simplifyDebts,
  type Member,
  type Transaction,
  type BalanceRow,
} from "@/lib/calc";
import { round2 as libRound2, parseAmountDe, formatAmount } from "@/lib/utils";

// ── parseAmountDe: deutsche Eingaben inkl. Tausenderpunkt ──────────────────
// Die naive Variante `Number(s.replace(",", "."))` machte aus „3.700" die Zahl
// 3.7 — als Anzahlungs-Gesamtsumme also ein Charter-Soll von 3,70 € statt
// 3.700 €, ohne jede Fehlermeldung. Und der Platzhalter des Felds lautet
// wörtlich „z.B. 3.700,00", was dieselbe Funktion als NaN ablehnte.
describe("parseAmountDe — deutsche Betragseingaben", () => {
  it("liest Komma als Dezimaltrennzeichen", () => {
    expect(parseAmountDe("47,30")).toBe(47.3);
    expect(parseAmountDe("0,05")).toBe(0.05);
  });

  it("liest Tausenderpunkte, auch zusammen mit Komma", () => {
    expect(parseAmountDe("3.700,00")).toBe(3700);
    expect(parseAmountDe("3.700")).toBe(3700);
    expect(parseAmountDe("1.234.567,89")).toBe(1234567.89);
  });

  it("deutet einen Dezimalpunkt NICHT als Tausenderpunkt um", () => {
    // Wer „3.7" tippt, meint 3,70 € — nicht 37 € und nicht 3700 €.
    expect(parseAmountDe("3.7")).toBe(3.7);
    expect(parseAmountDe("3.70")).toBe(3.7);
    expect(parseAmountDe("0.5")).toBe(0.5);
  });

  it("liefert null bei leer/unparsbar (Aufrufer entscheidet über den Default)", () => {
    expect(parseAmountDe("")).toBeNull();
    expect(parseAmountDe("   ")).toBeNull();
    expect(parseAmountDe("abc")).toBeNull();
    expect(parseAmountDe("3,,7")).toBeNull();
  });

  it("ist die Umkehrung von formatAmount", () => {
    for (const n of [0, 0.05, 47.3, 675, 3700, 1234567.89]) {
      expect(parseAmountDe(formatAmount(n))).toBe(n);
    }
  });
});

// ── round2: halbe Cents von Null weg, wie Postgres ROUND (Fund C-6) ─────────
describe("round2 — Rundungsparität mit Postgres ROUND", () => {
  it("rundet positive halbe Cents auf (wie bisher)", () => {
    // 10.125 = 10 + 1/8 → exakt darstellbar, 1012.5 rundet auf 1013.
    expect(libRound2(10.125)).toBe(10.13);
  });
  it("rundet negative halbe Cents VON NULL WEG (nicht Richtung +∞)", () => {
    // Math.round(-10.125*100)/100 gäbe -10.12 — Postgres ROUND gibt -10.13.
    expect(libRound2(-10.125)).toBe(-10.13);
  });
  it("lässt Nicht-Halb-Cent-Werte unverändert korrekt runden", () => {
    expect(libRound2(-10.124)).toBe(-10.12);
    expect(libRound2(-10.126)).toBe(-10.13);
    expect(libRound2(0)).toBe(0);
  });
});

// ── Test-Crew (10 Personen, 11-Tage-Törn 5.–15. April) ──────────────────
const baseMember = (
  id: string,
  name: string,
  alc: boolean,
  fromDay = "2026-04-05",
  toDay = "2026-04-15",
): Member => ({
  personId: id,
  displayName: name,
  isAlcoholic: alc,
  effectiveFrom: fromDay,
  effectiveTo: toDay,
  days: dayDiff(fromDay, toDay),
});

function dayDiff(from: string, to: string): number {
  const a = new Date(from).getTime();
  const b = new Date(to).getTime();
  return Math.round((b - a) / 86_400_000) + 1;
}

const crew: Member[] = [
  baseMember("p1", "Anna", false),
  baseMember("p2", "Ben", false),
  baseMember("p3", "Carla", true),
  baseMember("p4", "Diana", true),
  baseMember("p5", "Erik", true),
  baseMember("p6", "Finn", false, "2026-04-10", "2026-04-15"), // 6 Tage
  baseMember("p7", "Greta", false),
  baseMember("p8", "Henri", false),
  baseMember("p9", "Iris", false),
  baseMember("p10", "Jonas", false),
];

const sharesByPerson = (tx: Transaction) =>
  Object.fromEntries(
    calculateShares(tx, crew).map((s) => [s.personId, round2(s.share)]),
  );

const round2 = (n: number) => Math.round(n * 100) / 100;

// ────────────────────────────────────────────────────────────────────────
// S1: Gleichmäßig
// ────────────────────────────────────────────────────────────────────────
describe("S1: Gleichmäßig", () => {
  it("verteilt 100€ auf 10 Crew → je 10€", () => {
    const tx: Transaction = {
      id: "s1",
      type: "expense",
      date: "2026-04-06",
      amount: 100,
      alcoholAmount: 0,
      paidBy: "p1",
      splitType: "equal",
    };
    const shares = sharesByPerson(tx);
    for (const m of crew) {
      expect(shares[m.personId]).toBe(10);
    }
  });
});

// ────────────────────────────────────────────────────────────────────────
// S2: An Bord (ohne Finn)
// ────────────────────────────────────────────────────────────────────────
describe("S2: An Bord", () => {
  it("80€ am 08.04. → 9 Anwesende je 8.89€, Finn 0", () => {
    const tx: Transaction = {
      id: "s2",
      type: "expense",
      date: "2026-04-08",
      amount: 80,
      alcoholAmount: 0,
      paidBy: "p1",
      splitType: "on_board",
    };
    const shares = sharesByPerson(tx);
    expect(shares["p6"]).toBeUndefined(); // Finn nicht da
    expect(round2(80 / 9)).toBe(8.89);
    for (const m of crew.filter((m) => m.personId !== "p6")) {
      expect(shares[m.personId]).toBe(8.89);
    }
  });
});

// ────────────────────────────────────────────────────────────────────────
// S3: An Bord + Alkohol
// ────────────────────────────────────────────────────────────────────────
describe("S3: An Bord + Alkohol", () => {
  it("100€/30€ am 12.04., 10 da, 3 Trinker → Trinker 17, andere 7", () => {
    const tx: Transaction = {
      id: "s3",
      type: "expense",
      date: "2026-04-12",
      amount: 100,
      alcoholAmount: 30,
      paidBy: "p1",
      splitType: "on_board",
    };
    const shares = sharesByPerson(tx);
    const drinkers = ["p3", "p4", "p5"];
    for (const id of drinkers) expect(shares[id]).toBe(17);
    for (const m of crew) {
      if (!drinkers.includes(m.personId)) {
        expect(shares[m.personId]).toBe(7);
      }
    }
    // Summe-Check
    const total = Object.values(shares).reduce((a, b) => a + b, 0);
    expect(round2(total)).toBe(100);
  });
});

// ────────────────────────────────────────────────────────────────────────
// S4: Zeitanteilig
// ────────────────────────────────────────────────────────────────────────
describe("S4: Zeitanteilig", () => {
  it("210€ Sprit, 9×11 + 1×6 = 105 Personentage → 22 / 12", () => {
    const tx: Transaction = {
      id: "s4",
      type: "expense",
      date: "2026-04-08",
      amount: 210,
      alcoholAmount: 0,
      paidBy: "p1",
      splitType: "time_proportional",
    };
    const shares = sharesByPerson(tx);
    expect(shares["p6"]).toBe(12); // Finn, 6 Tage
    for (const m of crew.filter((m) => m.personId !== "p6")) {
      expect(shares[m.personId]).toBe(22);
    }
    const total = Object.values(shares).reduce((a, b) => a + b, 0);
    expect(round2(total)).toBe(210);
  });
});

// ────────────────────────────────────────────────────────────────────────
// S4b: Zeitanteilig + Alkohol
// ────────────────────────────────────────────────────────────────────────
describe("S4b: Zeitanteilig + Alkohol", () => {
  it("200€/60€ Alkohol, 9×11 + 1×6 Tage, 3 Trinker à 11 Tage", () => {
    const tx: Transaction = {
      id: "s4b",
      type: "expense",
      date: "2026-04-08",
      amount: 200,
      alcoholAmount: 60,
      paidBy: "p1",
      splitType: "time_proportional",
    };
    const shares = sharesByPerson(tx);
    // Base 140€ auf 105 Personentage → Full 14.67€, Finn 8€
    // Alkohol 60€ auf 33 Trinker-Tage → jeder Trinker 20€
    const drinkers = ["p3", "p4", "p5"];
    for (const id of drinkers) expect(shares[id]).toBe(34.67); // 14.67 + 20
    expect(shares["p6"]).toBe(8); // Finn, 6 Tage, kein Trinker
    for (const m of crew.filter(
      (m) => m.personId !== "p6" && !drinkers.includes(m.personId),
    )) {
      expect(shares[m.personId]).toBe(14.67);
    }
    // Saldo-Invariante: Summe der unrounded Shares ≈ 200
    const rawTotal = calculateShares(tx, crew).reduce((a, s) => a + s.share, 0);
    expect(Math.abs(rawTotal - 200)).toBeLessThan(0.01);
  });
});

// ────────────────────────────────────────────────────────────────────────
// 0068: Anbieter-Überweisung mit Rate — nur wer in der Anzahlung ist
// ────────────────────────────────────────────────────────────────────────
describe("Ausgabe mit Rate und Personen ohne Anzahlung", () => {
  const four = crew.slice(0, 4).map((m, i) => ({ ...m, inPrepayment: i !== 3 }));
  const last = four[3].personId;
  const base: Transaction = {
    id: "rate", type: "expense", date: "2026-04-08", amount: 3000, alcoholAmount: 0,
    paidBy: "p1", splitType: "equal", trancheId: "t1",
  };
  const by = (tx: Transaction) =>
    Object.fromEntries(calculateShares(tx, four).map((s) => [s.personId, round2(s.share)]));

  it.each(["equal", "on_board", "time_proportional"] as const)("%s: 3 tragen je 1.000 €, die vierte Person nichts", (splitType) => {
    const shares = by({ ...base, splitType });
    expect(shares[last]).toBeUndefined();
    expect(shares["p1"]).toBe(1000);
  });

  it("ohne Rate zählen alle", () => {
    expect(by({ ...base, trancheId: null })[last]).toBe(750);
  });

  it("individuell: ausdrücklich Markierte zählen trotzdem", () => {
    expect(by({ ...base, splitType: "individual", participants: ["p1", last] })[last]).toBe(1500);
  });

  it("pro Person: ausdrücklich eingetragene Beträge zählen trotzdem", () => {
    const shares = by({ ...base, splitType: "per_person", participantAmounts: [{ personId: last, amount: 3000 }] });
    expect(shares[last]).toBe(3000);
  });
});

// ────────────────────────────────────────────────────────────────────────
// S5: Individuell
// ────────────────────────────────────────────────────────────────────────
describe("S5: Individuell", () => {
  it("120€ Schwimmwesten für 3 Markierte → je 40, andere 0", () => {
    const tx: Transaction = {
      id: "s5",
      type: "expense",
      date: "2026-04-08",
      amount: 120,
      alcoholAmount: 0,
      paidBy: "p1",
      splitType: "individual",
      participants: ["p2", "p3", "p4"],
    };
    const shares = sharesByPerson(tx);
    expect(shares["p2"]).toBe(40);
    expect(shares["p3"]).toBe(40);
    expect(shares["p4"]).toBe(40);
    expect(shares["p1"]).toBeUndefined();
    expect(shares["p10"]).toBeUndefined();
  });
});

// ────────────────────────────────────────────────────────────────────────
// S6: Gutschrift "An Alle" (mit Vorgeschichte Yacht-Zeitanteilig)
// ────────────────────────────────────────────────────────────────────────
describe("S6: Gutschrift An Alle", () => {
  it("Yacht 2400€ zeitanteilig + Ben →Alle 240€", () => {
    const txs: Transaction[] = [
      {
        id: "yacht",
        type: "expense",
        date: "2026-04-05",
        amount: 2400,
        alcoholAmount: 0,
        paidBy: "p1",
        splitType: "time_proportional",
      },
      {
        id: "credit-alle",
        type: "credit",
        date: "2026-04-05",
        amount: 240,
        alcoholAmount: 0,
        creditFrom: "p2", // Ben
        creditTo: null,    // "Alle"
      },
    ];

    const balances = computeBalances(txs, crew);
    const byId = Object.fromEntries(balances.map((b) => [b.personId, b]));

    // Salden gemäß docs/calculation-rules.md §S6
    expect(round2(byId["p1"].balance)).toBe(2121.9);   // Anna 2121.90
    expect(round2(byId["p2"].balance)).toBe(-11.43);   // Ben
    expect(round2(byId["p6"].balance)).toBe(-163.81);  // Finn
    expect(round2(byId["p7"].balance)).toBe(-278.10);  // andere

    // Saldo-Invariante: Summe ≈ 0
    const total = balances.reduce((a, b) => a + b.balance, 0);
    expect(Math.abs(total)).toBeLessThan(0.01);
  });
});

// ────────────────────────────────────────────────────────────────────────
// S7: Schulden-Greedy
// ────────────────────────────────────────────────────────────────────────
describe("S7: Schulden-Greedy", () => {
  it("300€ Anna (gleichmäßig) + 150€ Erik (an_bord, alle 10 da) → 9 Überweisungen", () => {
    // S7 setzt voraus, dass alle 10 da sind. Wir bauen die Crew dafür neu.
    const fullCrew: Member[] = crew.map((m) =>
      m.personId === "p6" ? { ...m, effectiveFrom: "2026-04-05", days: 11 } : m,
    );

    const txs: Transaction[] = [
      {
        id: "s7-1",
        type: "expense",
        date: "2026-04-06",
        amount: 300,
        alcoholAmount: 0,
        paidBy: "p1", // Anna
        splitType: "equal",
      },
      {
        id: "s7-2",
        type: "expense",
        date: "2026-04-07",
        amount: 150,
        alcoholAmount: 0,
        paidBy: "p5", // Erik
        splitType: "on_board",
      },
    ];

    const balances = computeBalances(txs, fullCrew);
    const byId = Object.fromEntries(balances.map((b) => [b.personId, round2(b.balance)]));

    expect(byId["p1"]).toBe(255);
    expect(byId["p5"]).toBe(105);
    for (const id of ["p2", "p3", "p4", "p6", "p7", "p8", "p9", "p10"]) {
      expect(byId[id]).toBe(-45);
    }

    const debts = simplifyDebts(balances);
    expect(debts.length).toBe(9);

    // Sanity-Check: Summe der Beträge muss Summe der absoluten Salden
    // (nur positive Seite) entsprechen = 360
    const totalTransferred = debts.reduce((a, d) => a + d.amount, 0);
    expect(round2(totalTransferred)).toBe(360);
  });

  it("Cent-Reste: keine verlorenen/doppelten Cents, jeder Transfer gerundet", () => {
    // Drei Schuldner mit Cent-Resten (aus zeitanteiliger Aufteilung), ein
    // Gläubiger. Summe = 0. Regressions-Test für die Rundungs-Parität SQL↔TS.
    const balances: BalanceRow[] = [
      { personId: "a", paid: 0, share: 33.33, creditGiven: 0, creditReceived: 0, balance: -33.33 },
      { personId: "b", paid: 0, share: 33.33, creditGiven: 0, creditReceived: 0, balance: -33.33 },
      { personId: "c", paid: 0, share: 33.34, creditGiven: 0, creditReceived: 0, balance: -33.34 },
      { personId: "d", paid: 100, share: 0, creditGiven: 0, creditReceived: 0, balance: 100 },
    ];
    const debts = simplifyDebts(balances);
    // Alle fließen zum einzigen Gläubiger d.
    expect(debts.every((t) => t.toPersonId === "d")).toBe(true);
    // Jeder Transfer ist auf 2 NK gerundet.
    for (const t of debts) expect(round2(t.amount)).toBe(t.amount);
    // Summe der Überweisungen exakt = Forderung, kein Cent verloren/doppelt.
    const total = debts.reduce((a, t) => a + t.amount, 0);
    expect(round2(total)).toBe(100);
  });

  it("rundet ungerundete Eingangs-Salden vor dem Matching (SQL-Parität)", () => {
    // Ungerundete Salden (wie computeBalances sie liefern kann) dürfen nicht
    // zu einem unrunden Transferbetrag führen.
    const balances: BalanceRow[] = [
      { personId: "x", paid: 0, share: 0, creditGiven: 0, creditReceived: 0, balance: -49.999 },
      { personId: "y", paid: 0, share: 0, creditGiven: 0, creditReceived: 0, balance: 49.999 },
    ];
    const debts = simplifyDebts(balances);
    expect(debts).toHaveLength(1);
    expect(debts[0]).toMatchObject({ fromPersonId: "x", toPersonId: "y", amount: 50 });
  });

  it("Tiebreaker Schuldner-Seite (Fund 21, PR 9d): bei exakt gleichem Betrag entscheidet die kleinere Person-ID", () => {
    // Zwei Schuldner UND zwei Gläubiger exakt gleich hoch (je 20€). `Array.sort`
    // ist seit ES2019 stabil — bei Gleichstand OHNE Tiebreak bliebe also die
    // Array-Reihenfolge erhalten. Damit ein Regressions-Fund (Tiebreak entfernt)
    // den Test WIRKLICH kippt, muss die Einfüge-Reihenfolge der Schuldner
    // gegenüber der Gläubiger bewusst GEGENLÄUFIG zur erwarteten lexikografischen
    // Ordnung sein: Schuldner absteigend (z vor a) eingefügt, Gläubiger bereits
    // aufsteigend (b vor w) — nur so ergibt "keine Umsortierung" (Bug) eine
    // ANDERE Paarung (z↔b, a↔w) als der Tiebreak (a↔b, z↔w).
    //
    // ⚠️ Deckt NUR den Schuldner-Tiebreak ab — weil die Gläubiger hier bereits
    // in aufsteigender (= korrekter) Reihenfolge eingefügt sind, würde ein
    // Regressions-Fund, der NUR den Gläubiger-Tiebreak entfernt, diesen Test
    // NICHT kippen (Grill-Review-Fund F-2). Siehe nächster Test für die
    // Gläubiger-Seite. Mutationsgetestet: ohne den `byIdAsc`-Tiebreak auf der
    // Schuldner-Sortierung in lib/calc/debts.ts schlägt dieser Test fehl.
    const balances: BalanceRow[] = [
      { personId: "z-debtor", paid: 0, share: 20, creditGiven: 0, creditReceived: 0, balance: -20 },
      { personId: "b-creditor", paid: 20, share: 0, creditGiven: 0, creditReceived: 0, balance: 20 },
      { personId: "a-debtor", paid: 0, share: 20, creditGiven: 0, creditReceived: 0, balance: -20 },
      { personId: "w-creditor", paid: 20, share: 0, creditGiven: 0, creditReceived: 0, balance: 20 },
    ];
    const debts = simplifyDebts(balances);
    expect(debts).toHaveLength(2);
    // Kleinste Schuldner-ID (a-debtor) → kleinste Gläubiger-ID (b-creditor).
    expect(debts.find((d) => d.fromPersonId === "a-debtor")).toMatchObject({
      toPersonId: "b-creditor",
      amount: 20,
    });
    // Größte Schuldner-ID (z-debtor) → größte Gläubiger-ID (w-creditor).
    expect(debts.find((d) => d.fromPersonId === "z-debtor")).toMatchObject({
      toPersonId: "w-creditor",
      amount: 20,
    });
  });

  it("Tiebreaker Gläubiger-Seite (Fund 21, PR 9d, Grill-Review-Fund F-2): spiegelbildlicher Fall", () => {
    // Gegenstück zum vorigen Test: hier sind die SCHULDNER bereits aufsteigend
    // (klein vor groß) eingefügt, die GLÄUBIGER bewusst absteigend (groß vor
    // klein) — isoliert damit den Gläubiger-Tiebreak. Mutationsgetestet: ohne
    // den `byIdAsc`-Tiebreak auf der Gläubiger-Sortierung schlägt dieser Test
    // fehl, auch wenn der Schuldner-Tiebreak intakt bleibt.
    const balances: BalanceRow[] = [
      { personId: "a-debtor", paid: 0, share: 20, creditGiven: 0, creditReceived: 0, balance: -20 },
      { personId: "w-creditor", paid: 20, share: 0, creditGiven: 0, creditReceived: 0, balance: 20 },
      { personId: "z-debtor", paid: 0, share: 20, creditGiven: 0, creditReceived: 0, balance: -20 },
      { personId: "b-creditor", paid: 20, share: 0, creditGiven: 0, creditReceived: 0, balance: 20 },
    ];
    const debts = simplifyDebts(balances);
    expect(debts).toHaveLength(2);
    expect(debts.find((d) => d.fromPersonId === "a-debtor")).toMatchObject({
      toPersonId: "b-creditor",
      amount: 20,
    });
    expect(debts.find((d) => d.fromPersonId === "z-debtor")).toMatchObject({
      toPersonId: "w-creditor",
      amount: 20,
    });
  });
});

// ────────────────────────────────────────────────────────────────────────
// S8: Pro Person (individuelle Beträge pro Person)
// ────────────────────────────────────────────────────────────────────────
describe("S8: Pro Person", () => {
  it("56,30€ Restaurant mit gemischten Beträgen", () => {
    const tx: Transaction = {
      id: "s8",
      type: "expense",
      date: "2026-04-08",
      amount: 56.3,
      alcoholAmount: 0,
      paidBy: "p1",
      splitType: "per_person",
      participantAmounts: [
        { personId: "p1", amount: 12.5 }, // Anna (Jannik)
        { personId: "p2", amount: 14.5 }, // Ben
        { personId: "p3", amount: 20 }, // Carla (= 3 + 17 vom Mini-Rechner)
        { personId: "p7", amount: 9.3 }, // Greta
      ],
    };
    const shares = calculateShares(tx, crew);
    const byId = Object.fromEntries(shares.map((s) => [s.personId, round2(s.share)]));
    expect(byId["p1"]).toBe(12.5);
    expect(byId["p2"]).toBe(14.5);
    expect(byId["p3"]).toBe(20);
    expect(byId["p7"]).toBe(9.3);
    // Andere haben keinen Anteil
    expect(byId["p4"]).toBeUndefined();
    expect(byId["p6"]).toBeUndefined();
    // Summe = amount
    const rawTotal = shares.reduce((a, s) => a + s.share, 0);
    expect(round2(rawTotal)).toBe(56.3);
  });

  it("Pro Person mit Trinkgeld verteilt proportional", () => {
    // 60€ Rechnung: Anna 20, Ben 30, Carla 10 — Trinkgeld 6€ (10%)
    // → Anna 22, Ben 33, Carla 11, Σ = 66
    const tx: Transaction = {
      id: "s8-tip",
      type: "expense",
      date: "2026-04-08",
      amount: 60,
      alcoholAmount: 0,
      tipAmount: 6,
      paidBy: "p1",
      splitType: "per_person",
      participantAmounts: [
        { personId: "p1", amount: 20 },
        { personId: "p2", amount: 30 },
        { personId: "p3", amount: 10 },
      ],
    };
    const shares = calculateShares(tx, crew);
    const byId = Object.fromEntries(shares.map((s) => [s.personId, round2(s.share)]));
    expect(byId["p1"]).toBe(22);
    expect(byId["p2"]).toBe(33);
    expect(byId["p3"]).toBe(11);
    const rawTotal = shares.reduce((a, s) => a + s.share, 0);
    expect(Math.abs(rawTotal - 66)).toBeLessThan(0.01);
  });

  it("Trinkgeld mit tipDistribution='equal' verteilt flat pro Beteiligter", () => {
    // 60€ Rechnung: Anna 20, Ben 30, Carla 10 — Trinkgeld 6€, equal-Modus
    // → jeder bekommt 6/3 = 2€ Trinkgeld dazu
    // Anna 22, Ben 32, Carla 12, Σ = 66
    const tx: Transaction = {
      id: "s8-tip-equal",
      type: "expense",
      date: "2026-04-08",
      amount: 60,
      alcoholAmount: 0,
      tipAmount: 6,
      tipDistribution: "equal",
      paidBy: "p1",
      splitType: "per_person",
      participantAmounts: [
        { personId: "p1", amount: 20 },
        { personId: "p2", amount: 30 },
        { personId: "p3", amount: 10 },
      ],
    };
    const shares = calculateShares(tx, crew);
    const byId = Object.fromEntries(shares.map((s) => [s.personId, round2(s.share)]));
    expect(byId["p1"]).toBe(22);
    expect(byId["p2"]).toBe(32);
    expect(byId["p3"]).toBe(12);
    const rawTotal = shares.reduce((a, s) => a + s.share, 0);
    expect(Math.abs(rawTotal - 66)).toBeLessThan(0.01);
  });

  it("Alkohol-Anteil wird NICHT doppelt verteilt (Einzelbeträge enthalten Alkohol bereits)", () => {
    // Regressions-Test für 0029: Bei "Pro Person" ist Σ pp_amount = amount,
    // der Alkohol steckt bereits in den Einzelbeträgen. Ein zusätzlicher
    // alcohol_share würde den Betrag doppelt verteilen (Σ = 72 statt 60).
    // 60€ Restaurant: Anna 20, Ben 30, Carla 10 (Carla = Trinkerin), 12€ Alkohol.
    const tx: Transaction = {
      id: "s8-alcohol",
      type: "expense",
      date: "2026-04-08",
      amount: 60,
      alcoholAmount: 12,
      paidBy: "p1",
      splitType: "per_person",
      participantAmounts: [
        { personId: "p1", amount: 20 }, // Anna (Nicht-Trinkerin)
        { personId: "p2", amount: 30 }, // Ben (Nicht-Trinker)
        { personId: "p3", amount: 10 }, // Carla (Trinkerin)
      ],
    };
    const byId = sharesByPerson(tx);
    // Jeder zahlt exakt seinen Einzelbetrag — kein Alkohol-Aufschlag.
    expect(byId["p1"]).toBe(20);
    expect(byId["p2"]).toBe(30);
    expect(byId["p3"]).toBe(10);
    // Summe = amount (NICHT amount + alcoholAmount).
    const rawTotal = calculateShares(tx, crew).reduce((a, s) => a + s.share, 0);
    expect(round2(rawTotal)).toBe(60);
  });

  it("Trinkgeld landet auf JEDEM Beteiligten, niemals auf Nicht-Beteiligten", () => {
    // Restaurant-Szenario: Crew 5 essen mit, 5 nicht. Trinkgeld 18€.
    // Jeder Beteiligte muss einen Anteil > eigenem Bestellbetrag bekommen
    // (= Bestellung + sein Trinkgeld-Anteil). Nicht-Beteiligte: kein Anteil.
    const tx: Transaction = {
      id: "tip-distribution",
      type: "expense",
      date: "2026-04-08",
      amount: 90,
      alcoholAmount: 0,
      tipAmount: 18, // 20%
      paidBy: "p1",
      splitType: "per_person",
      participantAmounts: [
        { personId: "p1", amount: 15 },
        { personId: "p2", amount: 25 },
        { personId: "p3", amount: 30 },
        { personId: "p4", amount: 12 },
        { personId: "p7", amount: 8 },
      ],
    };
    const shares = calculateShares(tx, crew);
    const byId = Object.fromEntries(shares.map((s) => [s.personId, s.share]));

    // Beteiligte: jeder bekommt eigenen Betrag × 1,2 (Trinkgeld-Faktor 18/90).
    const factor = 1.2;
    expect(round2(byId["p1"])).toBe(round2(15 * factor)); // 18
    expect(round2(byId["p2"])).toBe(round2(25 * factor)); // 30
    expect(round2(byId["p3"])).toBe(round2(30 * factor)); // 36
    expect(round2(byId["p4"])).toBe(round2(12 * factor)); // 14.40
    expect(round2(byId["p7"])).toBe(round2(8 * factor));  // 9.60

    // Nicht-Beteiligte: explizit kein Eintrag (calculateShares filtert share=0).
    for (const id of ["p5", "p6", "p8", "p9", "p10"]) {
      expect(byId[id]).toBeUndefined();
    }

    // Σ aller Anteile = amount + tip_amount
    const rawTotal = shares.reduce((a, s) => a + s.share, 0);
    expect(Math.abs(rawTotal - 108)).toBeLessThan(0.01);

    // Bilanz: Anna (paid_by) hat 108€ ausgelegt, eigener Anteil 18€,
    // also Saldo +90. Niemand hat von außen reingebucht, also Σ = 0.
    const balances = computeBalances([tx], crew);
    const anna = balances.find((b) => b.personId === "p1")!;
    expect(round2(anna.paid)).toBe(108); // 90 + 18 Trinkgeld
    expect(round2(anna.balance)).toBe(90); // 108 - 18 eigener Anteil
    const sumBalances = balances.reduce((a, b) => a + b.balance, 0);
    expect(Math.abs(sumBalances)).toBeLessThan(0.01);
  });
});

// ────────────────────────────────────────────────────────────────────────
// Edge-Cases
// ────────────────────────────────────────────────────────────────────────
describe("Edge-Cases", () => {
  it("Alkohol-Anteil bei null Trinkern → auf alle Active verteilen", () => {
    const noDrinkerCrew = crew.map((m) => ({ ...m, isAlcoholic: false }));
    const tx: Transaction = {
      id: "edge1",
      type: "expense",
      date: "2026-04-12",
      amount: 100,
      alcoholAmount: 30,
      paidBy: "p1",
      splitType: "equal",
    };
    const shares = Object.fromEntries(
      calculateShares(tx, noDrinkerCrew).map((s) => [s.personId, round2(s.share)]),
    );
    // Alle bekommen vollen Anteil = 100/10 = 10
    for (const m of noDrinkerCrew) {
      expect(shares[m.personId]).toBe(10);
    }
  });

  it("Saldo-Summe bleibt 0 auch bei Mix aus Ausgaben + Gutschriften", () => {
    const txs: Transaction[] = [
      { id: "a", type: "expense", date: "2026-04-08", amount: 100, alcoholAmount: 0, paidBy: "p1", splitType: "equal" },
      { id: "b", type: "credit",  date: "2026-04-08", amount: 50,  alcoholAmount: 0, creditFrom: "p2", creditTo: "p3" },
      { id: "c", type: "credit",  date: "2026-04-08", amount: 90,  alcoholAmount: 0, creditFrom: "p4", creditTo: null },
    ];
    const balances = computeBalances(txs, crew);
    const total = balances.reduce((a, b) => a + b.balance, 0);
    expect(Math.abs(total)).toBeLessThan(0.01);
  });

  it("An Bord mit 0 Anwesenden am Datum → keine Anteile, Zahler hält die Auslage", () => {
    // Datum VOR Törn-Start: niemand ist „an Bord" → die Ausgabe wird nicht
    // verteilt. Dokumentiert die reale View-Semantik: keine Shares, der
    // Zahler trägt den vollen Betrag (Saldo ≠ 0, weil unallokiert).
    const tx: Transaction = {
      id: "edge-onboard-empty",
      type: "expense",
      date: "2026-04-01", // vor effectiveFrom (5.4.) → niemand aktiv
      amount: 80,
      alcoholAmount: 0,
      paidBy: "p1",
      splitType: "on_board",
    };
    expect(calculateShares(tx, crew)).toHaveLength(0);

    const balances = computeBalances([tx], crew);
    const byId = Object.fromEntries(balances.map((b) => [b.personId, round2(b.balance)]));
    expect(byId["p1"]).toBe(80); // Zahler hält die volle Auslage
    for (const m of crew.filter((m) => m.personId !== "p1")) {
      expect(byId[m.personId]).toBe(0);
    }
  });

  it("Gutschrift „An Alle“ bei N=2 → ein Empfänger, Saldo-Summe 0", () => {
    const twoCrew: Member[] = [crew[0], crew[1]]; // Anna, Ben
    const tx: Transaction = {
      id: "edge-all-n2",
      type: "credit",
      date: "2026-04-05",
      amount: 240,
      alcoholAmount: 0,
      creditFrom: "p1", // Anna zahlt an „Alle"
      creditTo: null,
    };
    const balances = computeBalances([tx], twoCrew);
    const byId = Object.fromEntries(balances.map((b) => [b.personId, round2(b.balance)]));
    expect(byId["p1"]).toBe(240); // Anna hat gegeben
    expect(byId["p2"]).toBe(-240); // Ben bekommt den vollen Betrag zugerechnet
    const total = balances.reduce((a, b) => a + b.balance, 0);
    expect(Math.abs(total)).toBeLessThan(0.01);
  });
});
