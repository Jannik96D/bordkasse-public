/**
 * Read-Pfad für das Anzahlungs-Modul.
 * Spec: docs/prepayments.md
 */

import { netPersonRates } from "@/lib/prepayments/net-rates";
import { cache } from "react";
import { readClient } from "@/lib/supabase/read-client";
import type { PrepaymentSplitMethod } from "@/lib/validation/prepayment-schema";
import { getItems } from "@/lib/queries/prepayment-items";
import { itemsNavRelevant } from "@/lib/prepayments/item-ui";

export interface PrepaymentPlan {
  trip_id: string;
  split_method: PrepaymentSplitMethod;
  total_amount: number;
  /** Vorstrecker der Yachtanzahlung. NULL = Trip-Skipper. */
  advancer_person_id: string | null;
  whatsapp_template: string | null;
}

export interface CabinType {
  id: string;
  trip_id: string;
  label: string;
  price_per_person: number;
  capacity: number;
  sort_order: number;
}

export interface Tranche {
  id: string;
  trip_id: string;
  due_date: string;
  label: string;
  percent: number;
  wero_request_link: string | null;
  sort_order: number;
}

export interface Obligation {
  trip_id: string;
  person_id: string;
  cabin_type_id: string | null;
  total_amount: number;
}

// cache(): pro Request dedupliziert — getPlan wird beim Öffnen eines Charter-
// Törns mehrfach aufgerufen (Layout-NavState + Übersichts-Page + Trip-Progress),
// getCharterPaidTotal doppelt. Wie getTrip/getTripMembers in trips.ts; kein
// Cross-Request-Cache → keine Stale-Gefahr (Fund E-2).
export const getPlan = cache(async (tripId: string): Promise<PrepaymentPlan | null> => {
  const supabase = await readClient();
  const { data } = await supabase
    .from("prepayment_plan")
    .select("trip_id, split_method, total_amount, advancer_person_id, whatsapp_template")
    .eq("trip_id", tripId)
    .maybeSingle();
  if (!data) return null;
  return {
    ...data,
    total_amount: Number(data.total_amount),
  } as PrepaymentPlan;
});

export async function getCabinTypes(tripId: string): Promise<CabinType[]> {
  const supabase = await readClient();
  const { data } = await supabase
    .from("cabin_types")
    .select("id, trip_id, label, price_per_person, capacity, sort_order")
    .eq("trip_id", tripId)
    .order("sort_order")
    .order("label");
  return (data ?? []).map((c) => ({
    ...c,
    price_per_person: Number(c.price_per_person),
  })) as CabinType[];
}

export async function getTranches(tripId: string): Promise<Tranche[]> {
  const supabase = await readClient();
  const { data } = await supabase
    .from("prepayment_tranches")
    .select("id, trip_id, due_date, label, percent, wero_request_link, sort_order")
    .eq("trip_id", tripId)
    .order("sort_order")
    .order("due_date");
  return (data ?? []).map((t) => ({
    ...t,
    percent: Number(t.percent),
  })) as Tranche[];
}

export async function getObligations(tripId: string): Promise<Obligation[]> {
  const supabase = await readClient();
  const { data, error } = await supabase
    .from("prepayment_obligations")
    .select("trip_id, person_id, cabin_type_id, total_amount")
    .eq("trip_id", tripId);
  // Wie in getPrepaymentPoolBalances: ein stiller Fehler ließe die Matrix
  // „Soll 0" für alle anzeigen und würde damit Geldstände erfinden.
  if (error) throw new Error(`Anzahlungs-Sollbeträge konnten nicht geladen werden: ${error.message}`);
  return (data ?? []).map((o) => ({
    ...o,
    total_amount: Number(o.total_amount),
  })) as Obligation[];
}

export interface PaymentAggregate {
  /** trip_id ist konstant, hier nicht im Key */
  tranche_id: string;
  person_id: string;
  paid_amount: number;
}

/**
 * Aggregierte Eingangs-Zahlungen pro (tranche_id, person_id).
 * Quelle: v_prepayment_payments (Gutschriften credit_from -> Skipper mit tranche_id ≠ NULL).
 */
export async function getPaymentAggregates(tripId: string): Promise<PaymentAggregate[]> {
  const supabase = await readClient();
  const { data, error } = await supabase
    .from("v_prepayment_payments")
    .select("tranche_id, person_id, paid_amount")
    .eq("trip_id", tripId);
  // Wie getObligations: ein verschluckter Fehler hier zeigt in der Matrix für
  // JEDEN „nichts bezahlt" — der Vorstrecker mahnt dann Leute, die längst
  // gezahlt haben. Lieber eine Fehlerseite als eine falsche Geldaussage.
  if (error) throw new Error(`Anzahlungs-Zahlungen konnten nicht geladen werden: ${error.message}`);
  return (data ?? [])
    .filter((p) => p.tranche_id && p.person_id)
    .map((p) => ({
      tranche_id: p.tranche_id as string,
      person_id: p.person_id as string,
      paid_amount: Number(p.paid_amount),
    }));
}

/**
 * Anzahlungspool-Saldo pro Person — „was muss diese Person noch zur
 * Anzahlung beitragen?"-Sicht.
 *
 * NUR Crewbeiträge zählen in `paid`:
 *   - für normale Crew:  Σ credit_given mit tranche_id (Zahlung an Vorstrecker)
 *   - für Vorstrecker:   Σ self_credit (Selbstverrechnung des eigenen Anteils)
 *
 * Charterauslagen (`paid_by` mit tranche_id, typisch Vorstrecker → Vercharterer)
 * zählen NICHT in `paid` — sie sind kein „Beitrag zum Crew-Pool", sondern
 * eine separate Bewegung „Geld aus Pool an Vercharterer". Wird in einem
 * eigenen Block angezeigt (siehe getCharterPaidTotal).
 *
 * `soll` kommt aus prepayment_obligations.total_amount.
 *
 * Σ über alle Personen ≈ 0 wenn alle Crew ihren Anteil geleistet haben
 * (oder treuhänderisch beim Vorstrecker via Self-Credit erfüllt ist).
 */
export interface PrepaymentPoolBalance {
  person_id: string;
  soll: number;
  /** Crew-Beitrag (Zahlung an Vorstrecker bzw. Self-Credit). Charterauslagen sind NICHT enthalten. */
  paid: number;
  /** paid − soll: + = überzahlt, − = schuldet noch, 0 = ausgeglichen. */
  balance: number;
}

export async function getPrepaymentPoolBalances(
  tripId: string,
  /** Nur für Läufe ohne Session (Cron), sonst gilt die RLS der angemeldeten Person. */
  client?: Awaited<ReturnType<typeof readClient>>,
): Promise<PrepaymentPoolBalance[]> {
  const supabase = client ?? (await readClient());
  const [{ data: oblRows, error: oblErr }, { data: txRows, error: txErr }] = await Promise.all([
    supabase
      .from("prepayment_obligations")
      .select("person_id, total_amount")
      .eq("trip_id", tripId),
    supabase
      .from("v_pool_credits")
      .select("credit_from, credit_to, amount, is_refund")
      .eq("trip_id", tripId),
  ]);
  // Fail-loud statt „0 Zeilen": ein verschluckter Lesefehler auf einer der
  // beiden Seiten sieht auf der Bilanz-Seite wie „Soll 0 / alles bezahlt" aus
  // (bzw. „nichts bezahlt") — eine falsche Geldaussage ohne jede Spur. Wirft
  // wie getTrip in die Error-Boundary (markiert, deutsch), statt zu lügen.
  if (oblErr) throw new Error(`Anzahlungs-Sollbeträge konnten nicht geladen werden: ${oblErr.message}`);
  if (txErr) throw new Error(`Anzahlungs-Buchungen konnten nicht geladen werden: ${txErr.message}`);

  const sollById = new Map<string, number>();
  for (const o of oblRows ?? []) sollById.set(o.person_id, Number(o.total_amount));

  // `v_pool_credits` (0068) liefert nur bestätigte, nicht gelöschte Anzahlungs-
  // Gutschriften, unabhängig davon, an wen sie gingen (nach einem Wechsel der
  // vorstreckenden Person zeigt credit_to auf die frühere). Eine Rückzahlung
  // (`is_refund`) mindert die Einzahlung der Person, die das Geld zurückbekommt,
  // und ist keine Einzahlung der vorstreckenden Person — sonst bliebe der Pool
  // dauerhaft „offen" und sperrte die Sofort-Löschung (purgeTripNow).
  const paidById = new Map<string, number>();
  const add = (id: string | null, v: number) => {
    if (id) paidById.set(id, (paidById.get(id) ?? 0) + v);
  };
  for (const t of txRows ?? []) {
    if (t.is_refund) add(t.credit_to, -Number(t.amount));
    else add(t.credit_from, Number(t.amount));
  }

  const ids = new Set<string>([...sollById.keys(), ...paidById.keys()]);
  return [...ids].map((person_id) => {
    const soll = sollById.get(person_id) ?? 0;
    const paid = paidById.get(person_id) ?? 0;
    return { person_id, soll, paid, balance: paid - soll };
  });
}

/**
 * Σ aller Charter-Überweisungen (Vorstrecker → Vercharterer).
 * Eine Charter-Überweisung ist `transactions.type='expense'` mit
 * `tranche_id` ≠ NULL — wird separat von den Crew-Pool-Beiträgen angezeigt.
 */
export const getCharterPaidTotal = cache(async (tripId: string): Promise<number> => {
  const supabase = await readClient();
  const { data } = await supabase
    .from("transactions")
    .select("amount")
    .eq("trip_id", tripId)
    .eq("type", "expense")
    .not("tranche_id", "is", null)
    .is("deleted_at", null);
  return (data ?? []).reduce((s, r) => s + Number(r.amount), 0);
});

/**
 * Pro Tranche: was hat der Vorstrecker schon als Ausgabe (an die
 * Charteragentur) erfasst? Wird im Reminder-Banner verwendet, um zu
 * zeigen, was noch zu überweisen ist.
 *
 * Eine Skipper→Charter-Überweisung ist eine `transactions.type='expense'`
 * Buchung mit `tranche_id` ≠ NULL und `paid_by` = der Vorstrecker.
 */
export async function getCharterPaymentsPerTranche(tripId: string): Promise<Record<string, number>> {
  const supabase = await readClient();
  const { data } = await supabase
    .from("transactions")
    .select("tranche_id, amount")
    .eq("trip_id", tripId)
    .eq("type", "expense")
    .is("deleted_at", null)
    .not("tranche_id", "is", null);
  const map: Record<string, number> = {};
  for (const r of data ?? []) {
    if (r.tranche_id) {
      map[r.tranche_id] = (map[r.tranche_id] ?? 0) + Number(r.amount);
    }
  }
  return map;
}

/** Einzelne bestätigte Einzahlung (Gutschrift mit Tranche) — für die Liste im Erfassen-Dialog. */
export interface PaymentEntry {
  transaction_id: string;
  tranche_id: string;
  person_id: string;
  amount: number;
  date: string;
  description: string | null;
}

/**
 * Bestätigte Einzahlungen einzeln (statt aggregiert wie getPaymentAggregates):
 * der Erfassen-Dialog listet sie, damit eine versehentliche Doppel-/Überzahlung
 * direkt dort entfernt werden kann. Gleiche Menge wie v_prepayment_payments.
 */
export async function getPaymentEntries(tripId: string): Promise<PaymentEntry[]> {
  const supabase = await readClient();
  const { data, error } = await supabase
    .from("transactions")
    .select("id, tranche_id, credit_from, amount, date, description")
    .eq("trip_id", tripId)
    .eq("type", "credit")
    .not("tranche_id", "is", null)
    .not("confirmed_at", "is", null)
    .is("deleted_at", null)
    .order("date", { ascending: false })
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Einzahlungen konnten nicht geladen werden: ${error.message}`);
  return (data ?? [])
    .filter((r) => r.tranche_id && r.credit_from)
    .map((r) => ({
      transaction_id: r.id as string,
      tranche_id: r.tranche_id as string,
      person_id: r.credit_from as string,
      amount: Number(r.amount),
      date: r.date as string,
      description: (r.description as string | null) ?? null,
    }));
}

/**
 * Selbst-Meldungen (Phase 2): noch nicht vom Skipper bestätigte
 * Anzahlungs-Gutschriften. Wird im Matrix-UI für ⏳-Indikatoren benutzt.
 */
export interface PendingPayment {
  transaction_id: string;
  tranche_id: string;
  person_id: string;
  amount: number;
  date: string;
  description: string | null;
  created_at: string;
}

export async function getPendingPayments(tripId: string): Promise<PendingPayment[]> {
  const supabase = await readClient();
  const { data } = await supabase
    .from("v_prepayment_pending")
    .select("transaction_id, tranche_id, person_id, amount, date, description, created_at")
    .eq("trip_id", tripId)
    .order("created_at", { ascending: false });
  return (data ?? []).map((p) => ({
    transaction_id: p.transaction_id as string,
    tranche_id: p.tranche_id as string,
    person_id: p.person_id as string,
    amount: Number(p.amount),
    date: p.date as string,
    description: p.description as string | null,
    created_at: p.created_at as string,
  }));
}

/**
 * Zahl der gemeldeten, noch nicht bestätigten Einzahlungen zur Anzahlung.
 * Wirft bei Lesefehlern: Grundlage für „darf der Törn gelöscht werden?".
 */
export async function countPendingPayments(tripId: string): Promise<number> {
  const supabase = await readClient();
  const { count, error } = await supabase
    .from("v_prepayment_pending")
    .select("transaction_id", { count: "exact", head: true })
    .eq("trip_id", tripId);
  if (error || count === null) throw new Error(`countPendingPayments: ${error?.message ?? "kein Ergebnis"}`);
  return count;
}

/**
 * Soll der „Anzahlung"-Eintrag in der Navigation für diesen Betrachter
 * erscheinen? Anzahlungen verschwinden bewusst aus dem Hauptsichtfeld und
 * tauchen nur auf, solange sie für die Person gerade relevant sind:
 *   - Crew:    solange eine eigene Tranche offen ist ODER eine eigene
 *              Selbstmeldung noch auf Bestätigung wartet (Pending bleibt
 *              sichtbar, bis der Vorstrecker bestätigt).
 *   - Manager: solange irgendeine Crew-Tranche offen ist ODER eine
 *              Selbstmeldung wartet ODER der Vorstrecker der Charteragentur
 *              noch etwas schuldet.
 *
 * Ohne Plan/Tranchen sofort `false` — auf Trips ohne Anzahlungsplan kostet
 * das nur eine günstige `getPlan`-Query und der Eintrag bleibt aus.
 * `isManager` (Skipper / Admin / Vorstrecker) wird intern aus dem Plan
 * abgeleitet, damit der Plan nicht doppelt geladen werden muss.
 */
type NavViewer = {
  personId: string | null;
  isAdmin: boolean;
  isTripSkipper: boolean;
  tripSkipperId: string | null;
};

export async function getPrepaymentNavState(tripId: string, viewer: NavViewer): Promise<{ show: boolean }> {
  const [planShow, itemsShow] = await Promise.all([planNavShow(tripId, viewer), itemsNavShow(tripId, viewer)]);
  return { show: planShow || itemsShow };
}

/**
 * Reise-Posten (PR4b): der Anzahlungen-Tab erscheint auch bei Törns OHNE Plan,
 * sobald es einen für die Person relevanten Posten gibt. Läuft im Trip-Layout
 * → Lesefehler werden eingefangen (kein Posten-Tab statt Absturz aller Tabs;
 * die Anzahlungs-Seite meldet den Fehler dann selbst sichtbar).
 */
async function itemsNavShow(tripId: string, viewer: NavViewer): Promise<boolean> {
  try {
    const items = await getItems(tripId);
    return itemsNavRelevant(items, {
      personId: viewer.personId,
      isManager: viewer.isAdmin || viewer.isTripSkipper,
    });
  } catch (e) {
    // Tab bleibt aus (statt alle Törn-Tabs zu crashen) — aber nicht stumm.
    console.error("[bordkasse:nav] Weitere Zahlungen für den Anzahlungen-Tab nicht ladbar:", tripId, e instanceof Error ? e.message : e);
    return false;
  }
}

async function planNavShow(tripId: string, viewer: NavViewer): Promise<boolean> {
  const plan = await getPlan(tripId);
  if (!plan) return false;

  // Nach dem Plan-Gate hängen tranches/obligations/payments/pending nur noch
  // von tripId ab → in EINER Welle laden statt hintereinander (Fund E-3). Ist
  // ein Plan da (der Regelfall hier), hat er praktisch immer Tranchen; die
  // seltenen „Plan ohne Tranchen"-Trips kosten dann ein paar günstige,
  // ungenutzte Queries — der Gegenwert ist eine gesparte Round-Trip-Welle bei
  // jedem Charter-Törn-Render. getCharterPaidTotal bleibt manager-only (unten).
  // ⚠️ Diese Funktion läuft im Trip-LAYOUT (app/trips/[id]/layout.tsx) und
  // entscheidet nur, ob der Anzahlungs-Tab sichtbar ist. Die Queries darin
  // werfen inzwischen bei Lesefehlern (bewusst — sie tragen Geldaussagen);
  // ungefangen würde das jeden Tab des Törns in die Root-Error-Boundary
  // reißen, obwohl hier gar kein Betrag angezeigt wird. Deshalb: einfangen
  // und den Tab EINBLENDEN (`show: true`). Fail-safe in die harmlose
  // Richtung — der Nutzer landet höchstens auf einer Seite, die den Fehler
  // dann selbst und sichtbar meldet, statt einen unbenutzbaren Törn zu haben.
  let tranches, obligations, payments, pending;
  try {
    [tranches, obligations, payments, pending] = await Promise.all([
      getTranches(tripId),
      getObligations(tripId),
      getPaymentAggregates(tripId),
      getPendingPayments(tripId),
    ]);
  } catch {
    return true;
  }
  if (tranches.length === 0) return false;

  const advancerId = plan.advancer_person_id ?? viewer.tripSkipperId;
  const isManager =
    viewer.isAdmin ||
    viewer.isTripSkipper ||
    (!!viewer.personId && advancerId === viewer.personId);

  const paidByKey = new Map<string, number>();
  for (const p of payments) paidByKey.set(`${p.tranche_id}::${p.person_id}`, p.paid_amount);
  const sollByPerson = new Map<string, number>();
  for (const o of obligations) sollByPerson.set(o.person_id, o.total_amount);

  const openFor = (personId: string): number => {
    const totalSoll = sollByPerson.get(personId) ?? 0;
    if (totalSoll <= 0) return 0;
    const netted = netPersonRates(totalSoll, tranches, (tid) => paidByKey.get(`${tid}::${personId}`) ?? 0);
    return [...netted.values()].reduce((sum, r) => sum + r.open, 0);
  };

  if (!isManager) {
    if (!viewer.personId) return false;
    const myOpen = openFor(viewer.personId) > 0.005;
    const myPending = pending.some((p) => p.person_id === viewer.personId);
    return myOpen || myPending;
  }

  const anyCrewOpen = obligations.some((o) => openFor(o.person_id) > 0.005);
  const anyPending = pending.length > 0;
  // Gesamt-basiert: der Vorstrecker schuldet dem Vercharterer nur, solange die
  // SUMME seiner Überweisungen unter der Plansumme liegt (Überzahlung einer
  // Tranche deckt eine andere) — konsistent mit der Bilanz (getCharterPaidTotal).
  const charterPaidTotal = await getCharterPaidTotal(tripId);
  const advancerOwes = plan.total_amount - charterPaidTotal > 0.005;
  return anyCrewOpen || anyPending || advancerOwes;
}


/** Personen, die bewusst nicht in der Anzahlung sind (`trip_members.in_prepayment`). */
export async function getPlanExclusions(tripId: string): Promise<string[]> {
  const supabase = await readClient();
  const { data, error } = await supabase
    .from("trip_members")
    .select("person_id")
    .eq("trip_id", tripId)
    .eq("in_prepayment", false);
  if (error) throw new Error(`Auswahl zur Anzahlung konnte nicht geladen werden: ${error.message}`);
  return (data ?? []).map((r) => r.person_id as string);
}
