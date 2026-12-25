/**
 * Verrechnung von Überzahlungen über die Raten EINER Person (reine Logik).
 *
 * Anlass: Kommen während der Anzahlung Personen dazu, sinkt der Anteil aller —
 * eine schon bezahlte Rate ist dann überzahlt. Ohne Verrechnung verlangte die
 * App die nächste Rate trotzdem in voller Höhe.
 *
 * Regel: Jede Zahlung zählt zuerst für ihre eigene Rate. Nur der Überschuss
 * wandert auf offene Raten (früheste Fälligkeit zuerst). Was nirgends gebraucht
 * wird, bleibt auf der ursprünglichen Rate stehen und erscheint als „überzahlt".
 * Σ bezahlt und Σ gemeldet bleiben je Person unverändert. Die Buchungen selbst
 * werden nicht angefasst — das ist reine Anzeige-/Forderungslogik.
 *
 * Spec: docs/prepayments.md, „Verrechnung von Überzahlungen".
 */

import { formatEuro, round2 } from "@/lib/utils";

/** Zusatz für die Ratenzeile, damit die Verrechnung nachvollziehbar bleibt. */
export function movedNote(moved: number, movedPending = 0): string {
  if (movedPending > 0.005) return `${movedNote(moved)} · ${formatEuro(movedPending)} aus Meldung`;
  if (moved > 0.005) return ` · inkl. ${formatEuro(moved)} Überschuss`;
  if (moved < -0.005) return ` · ${formatEuro(-moved)} verrechnet`;
  return "";
}

export interface RateAmounts {
  key: string;
  soll: number;
  /** Bestätigt auf diese Rate gebucht. */
  paid: number;
  /** Gemeldet, noch nicht bestätigt. */
  pending?: number;
  dueDate: string;
}

export interface NettedRate {
  /** Bestätigt, nach Verrechnung. */
  paid: number;
  /** Gemeldet, nach Verrechnung. */
  pending: number;
  /** Bestätigter Betrag, der dazukam (+) bzw. an andere Raten abging (−). */
  moved: number;
}

/** Verschiebt Überschüsse (Cent) in die Lücken; verändert beide Arrays nicht. */
function shift(values: number[], capacity: number[], order: number[]): number[] {
  const out = [...values];
  for (const to of order) {
    let gap = capacity[to] - out[to];
    for (const from of order) {
      if (gap <= 0) break;
      const surplus = out[from] - capacity[from];
      if (surplus <= 0) continue;
      const take = Math.min(gap, surplus);
      out[from] -= take;
      out[to] += take;
      gap -= take;
    }
  }
  return out;
}

export function netRates(rates: RateAmounts[]): Map<string, NettedRate> {
  const cents = (n: number) => Math.round(n * 100);
  // Stabil sortiert: bei gleicher Fälligkeit gilt die übergebene Reihenfolge.
  const order = rates.map((_, i) => i).sort((a, b) => rates[a].dueDate.localeCompare(rates[b].dueDate) || a - b);

  const soll = rates.map((r) => cents(r.soll));
  const rawPaid = rates.map((r) => cents(r.paid));
  const paid = shift(rawPaid, soll, order);
  // Gemeldetes darf nur füllen, was nach den bestätigten Zahlungen offen ist.
  const room = soll.map((s, i) => Math.max(0, s - paid[i]));
  const pending = shift(rates.map((r) => cents(r.pending ?? 0)), room, order);

  return new Map(
    rates.map((r, i) => [
      r.key,
      { paid: paid[i] / 100, pending: pending[i] / 100, moved: (paid[i] - rawPaid[i]) / 100 },
    ]),
  );
}

export interface PersonRate extends NettedRate {
  soll: number;
  /** Eigene Meldung dieser Rate (vor Verrechnung). */
  ownPending: number;
  /** Nach bestätigten Zahlungen offen. */
  open: number;
  /** Offen und auch nicht gemeldet — nur das darf angemahnt werden. */
  unreported: number;
}

/**
 * Raten EINER Person aus Gesamtanteil + Tranchen: Soll je Rate, Verrechnung,
 * offene Beträge. Einzige Stelle für diese Rechnung — Anzeige, Mails, Cron und
 * `recordPayment` rufen sie auf.
 *
 * Rundung: Soll je Rate = round2(Anteil × %), die letzte Rate bekommt den Rest
 * — Σ Soll = Anteil. Sonst fordert die App selbst Cents zu viel oder zu wenig.
 */
export function netPersonRates(
  totalSoll: number,
  tranches: { id: string; percent: number | string; due_date: string }[],
  paid: (trancheId: string) => number,
  pending: (trancheId: string) => number = () => 0,
): Map<string, PersonRate> {
  const rates = tranches.map((t) => ({
    key: t.id,
    soll: round2((totalSoll * Number(t.percent)) / 100),
    paid: paid(t.id),
    pending: pending(t.id),
    dueDate: t.due_date,
  }));
  const percentSum = tranches.reduce((s, t) => s + Number(t.percent), 0);
  if (rates.length > 0 && Math.abs(percentSum - 100) < 0.01) {
    const last = rates.reduce((a, b) => (b.dueDate >= a.dueDate ? b : a));
    last.soll = round2(totalSoll - rates.reduce((s, r) => s + (r === last ? 0 : r.soll), 0));
  }
  const netted = netRates(rates);
  return new Map(
    rates.map((r) => {
      const n = netted.get(r.key)!;
      const open = round2(Math.max(0, r.soll - n.paid));
      return [r.key, { ...n, soll: r.soll, ownPending: r.pending, open, unreported: round2(Math.max(0, open - n.pending)) }];
    }),
  );
}
