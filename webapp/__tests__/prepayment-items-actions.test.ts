// Reise-Posten — Server-Actions (lib/actions/prepayment-items.ts, PR4a).
//
// Läuft gegen den filternden In-Memory-Fake (__tests__/helpers/fake-supabase):
// geprüft wird, was am Ende WIRKLICH in den Tabellen steht. Abgedeckt:
// Rollen, Archiv-Guard, Cross-Trip/IDOR (fremde Posten-, Kategorie-,
// Personen-IDs), Löschschutz, Idempotenz, Teilfehler-Rollback, Empfänger-
// Rechte und die Bilanz-Invariante (per_person = Soll → Gesamtbilanz je
// Person 0, auch bei ungleichem Soll und einem Mitglied ohne Soll).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/authz", () => ({
  requireMember: vi.fn(),
  requireSkipperOrAdmin: vi.fn(),
  requireSkipperAdminOrItemPayee: vi.fn(),
}));
vi.mock("@/lib/auth/get-current-person", () => ({ getCurrentPerson: vi.fn() }));

import {
  saveItem,
  deleteItem,
  recordItemPayment,
  submitItemSelfPayment,
  confirmItemSelfPayment,
  rejectItemSelfPayment,
  recordItemProviderPayment,
  deleteItemPayment,
} from "@/lib/actions/prepayment-items";
import { getCurrentPerson } from "@/lib/auth/get-current-person";
import { requireMember, requireSkipperOrAdmin, requireSkipperAdminOrItemPayee } from "@/lib/auth/authz";
import { createAdminClient } from "@/lib/supabase/admin";
import { createFakeSupabase, type Row } from "./helpers/fake-supabase";

const mockedPerson = vi.mocked(getCurrentPerson);
const mockedMember = vi.mocked(requireMember);
const mockedSkipper = vi.mocked(requireSkipperOrAdmin);
const mockedPayee = vi.mocked(requireSkipperAdminOrItemPayee);
const mockedAdmin = vi.mocked(createAdminClient);

const TRIP = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER_TRIP = "aaaaaaaa-0000-4000-8000-000000000099";
const SKIPPER = "aaaaaaaa-0000-4000-8000-000000000002"; // auch Default-Empfänger
const ANNA = "aaaaaaaa-0000-4000-8000-000000000003";
const BEN = "aaaaaaaa-0000-4000-8000-000000000004";
const CLARA = "aaaaaaaa-0000-4000-8000-000000000005"; // reist selbst an, kein Soll
const STRANGER = "aaaaaaaa-0000-4000-8000-000000000006"; // Crew eines anderen Törns
const ITEM = "aaaaaaaa-0000-4000-8000-0000000000d1";
const FOREIGN_ITEM = "aaaaaaaa-0000-4000-8000-0000000000d9";
const CAT = "aaaaaaaa-0000-4000-8000-0000000000c1";
const FOREIGN_CAT = "aaaaaaaa-0000-4000-8000-0000000000c9";
const KEY1 = "aaaaaaaa-0000-4000-8000-0000000000e1";
const KEY2 = "aaaaaaaa-0000-4000-8000-0000000000e2";

function baseTables(extra: Partial<Record<string, Row[]>> = {}): Record<string, Row[]> {
  return {
    trips: [
      { id: TRIP, archived: false, skipper_id: SKIPPER, start_date: "2027-05-01", end_date: "2027-05-10" },
      { id: OTHER_TRIP, archived: false, skipper_id: STRANGER, start_date: "2027-06-01", end_date: "2027-06-10" },
    ],
    trip_members: [
      { trip_id: TRIP, person_id: SKIPPER, on_board_from: null, on_board_to: null },
      { trip_id: TRIP, person_id: ANNA, on_board_from: null, on_board_to: null },
      { trip_id: TRIP, person_id: BEN, on_board_from: null, on_board_to: null },
      { trip_id: TRIP, person_id: CLARA, on_board_from: null, on_board_to: null },
      { trip_id: OTHER_TRIP, person_id: STRANGER, on_board_from: null, on_board_to: null },
    ],
    trip_categories: [
      { id: CAT, trip_id: TRIP, name: "An-/Abreise", icon: "Plane" },
      { id: FOREIGN_CAT, trip_id: OTHER_TRIP, name: "An-/Abreise", icon: "Plane" },
    ],
    prepayment_items: [
      {
        id: FOREIGN_ITEM, trip_id: OTHER_TRIP, category_id: null, label: "Fremd", total_amount: 50,
        due_date: null, payee_person_id: STRANGER, split_type: "gleichmaessig", sort_order: 0,
      },
    ],
    prepayment_item_obligations: [],
    transactions: [],
    transaction_participants: [],
    audit_log: [],
    ...extra,
  } as Record<string, Row[]>;
}

/** Posten ITEM: 300 € Flüge, Empfänger SKIPPER, ungleiches Soll, Clara ohne Soll. */
function withItem(extra: Partial<Record<string, Row[]>> = {}) {
  return baseTables({
    prepayment_items: [
      ...baseTables().prepayment_items,
      {
        id: ITEM, trip_id: TRIP, category_id: CAT, label: "Flüge", total_amount: 300,
        due_date: "2027-03-01", payee_person_id: SKIPPER, split_type: "individuell", sort_order: 0,
      },
    ],
    prepayment_item_obligations: [
      { item_id: ITEM, trip_id: TRIP, person_id: SKIPPER, amount: 50 },
      { item_id: ITEM, trip_id: TRIP, person_id: ANNA, amount: 100 },
      { item_id: ITEM, trip_id: TRIP, person_id: BEN, amount: 150 },
      { item_id: ITEM, trip_id: TRIP, person_id: CLARA, amount: 0 },
    ],
    ...extra,
  });
}

function payloadFd(payload: Record<string, unknown>): FormData {
  const f = new FormData();
  f.set("payload", JSON.stringify(payload));
  return f;
}
function fd(values: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) f.set(k, v);
  return f;
}

let fake: ReturnType<typeof createFakeSupabase>;
function setupFake(tables: Record<string, Row[]>) {
  fake = createFakeSupabase(tables);
  // Jede RPC muss registriert sein (sonst liefert der Fake einen Fehler).
  fake.onRpc("mark_post_settlement_change", () => ({ data: null }));
  fake.onRpc("move_item_payee", (args) => {
    const item = fake.rows("prepayment_items").find((i) => i.id === args.p_item_id);
    if (item) item.payee_person_id = args.p_new_payee;
    return { data: 0 };
  });
  mockedAdmin.mockReturnValue(fake.client as never);
  return fake;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedPerson.mockResolvedValue({ id: SKIPPER, display_name: "Skipper" } as never);
  mockedSkipper.mockResolvedValue({ ok: true, personId: SKIPPER });
  mockedMember.mockResolvedValue({ ok: true, personId: ANNA });
  mockedPayee.mockResolvedValue({ ok: true, personId: SKIPPER, tripId: TRIP, payeePersonId: SKIPPER });
});

/** Gesamtbilanz je Person wie v_balances (paid − share + credit_given − credit_received). */
function totalBalance(tables: Record<string, Row[]>, person: string): number {
  const live = (tables.transactions ?? []).filter((t) => !t.deleted_at && (t.type !== "credit" || t.confirmed_at));
  let b = 0;
  for (const t of live) {
    if (t.type === "expense") {
      if (t.paid_by === person) b += Number(t.amount);
      const parts = (tables.transaction_participants ?? []).filter((p) => p.transaction_id === t.id && p.person_id === person);
      for (const p of parts) b -= Number(p.amount);
    } else {
      if (t.credit_from === person) b += Number(t.amount);
      if (t.credit_to === person) b -= Number(t.amount);
    }
  }
  return Math.round(b * 100) / 100;
}

// ─────────────────────────────────────────────────────────────────────────
describe("saveItem — anlegen", () => {
  it("legt einen gleichmäßigen Posten an: Σ Soll = Summe exakt, Empfänger = Skipper als Default", async () => {
    setupFake(baseTables());
    const res = await saveItem({ status: "idle" }, payloadFd({
      trip_id: TRIP, id: ITEM, category_id: CAT, label: "Bahn", total_amount: "100,00", split_type: "gleichmaessig",
    }));
    expect(res).toEqual({ status: "ok", itemId: ITEM });
    const item = fake.rows("prepayment_items").find((r) => r.id === ITEM)!;
    expect(item.payee_person_id).toBe(SKIPPER);
    expect(item.trip_id).toBe(TRIP);
    const obl = fake.rows("prepayment_item_obligations").filter((r) => r.item_id === ITEM);
    expect(obl).toHaveLength(4);
    expect(Math.round(obl.reduce((s, o) => s + Number(o.amount), 0) * 100)).toBe(10000);
    expect(obl.every((o) => o.trip_id === TRIP)).toBe(true);
  });

  it("weist einen Empfänger ab, der nicht Crew dieses Törns ist", async () => {
    setupFake(baseTables());
    const res = await saveItem({ status: "idle" }, payloadFd({
      trip_id: TRIP, id: ITEM, label: "Bahn", total_amount: "100", split_type: "gleichmaessig", payee_person_id: STRANGER,
    }));
    expect(res.status).toBe("error");
    expect(fake.rows("prepayment_items").some((r) => r.id === ITEM)).toBe(false);
  });

  it("weist eine Kategorie eines fremden Törns ab", async () => {
    setupFake(baseTables());
    const res = await saveItem({ status: "idle" }, payloadFd({
      trip_id: TRIP, id: ITEM, category_id: FOREIGN_CAT, label: "Bahn", total_amount: "100", split_type: "gleichmaessig",
    }));
    expect(res.status).toBe("error");
    if (res.status === "error") expect(res.message).toContain("Kategorie");
    expect(fake.rows("prepayment_items").some((r) => r.id === ITEM)).toBe(false);
  });

  it("weist eine Posten-ID eines FREMDEN Törns ab und lässt den fremden Posten unangetastet (Klasse F1)", async () => {
    setupFake(baseTables());
    const res = await saveItem({ status: "idle" }, payloadFd({
      // Empfänger explizit aus DIESEM Törn — sonst fiele der Versuch schon am
      // Empfänger-Check und der ID-Guard bliebe ungetestet.
      trip_id: TRIP, id: FOREIGN_ITEM, label: "Gekapert", total_amount: "999", split_type: "gleichmaessig",
      payee_person_id: SKIPPER,
    }));
    expect(res.status).toBe("error");
    const foreign = fake.rows("prepayment_items").find((r) => r.id === FOREIGN_ITEM)!;
    expect(foreign.label).toBe("Fremd");
    expect(foreign.trip_id).toBe(OTHER_TRIP);
    expect(fake.rows("prepayment_item_obligations")).toHaveLength(0);
  });

  it("individuell: Σ Einzelbeträge ≠ Summe wird abgewiesen", async () => {
    setupFake(baseTables());
    const res = await saveItem({ status: "idle" }, payloadFd({
      trip_id: TRIP, id: ITEM, label: "Flüge", total_amount: "300", split_type: "individuell",
      obligations: [{ person_id: ANNA, amount: "100" }, { person_id: BEN, amount: "150" }],
    }));
    expect(res.status).toBe("error");
    expect(fake.rows("prepayment_items").some((r) => r.id === ITEM)).toBe(false);
  });

  it("individuell: eine Person aus einem fremden Törn wird abgewiesen", async () => {
    setupFake(baseTables());
    const res = await saveItem({ status: "idle" }, payloadFd({
      trip_id: TRIP, id: ITEM, label: "Flüge", total_amount: "300", split_type: "individuell",
      obligations: [{ person_id: ANNA, amount: "150" }, { person_id: STRANGER, amount: "150" }],
    }));
    expect(res.status).toBe("error");
    expect(fake.rows("prepayment_items").some((r) => r.id === ITEM)).toBe(false);
  });

  it("archivierter Törn → kein Schreiben", async () => {
    const tables = baseTables();
    tables.trips[0].archived = true;
    setupFake(tables);
    const res = await saveItem({ status: "idle" }, payloadFd({
      trip_id: TRIP, id: ITEM, label: "Bahn", total_amount: "100", split_type: "gleichmaessig",
    }));
    expect(res.status).toBe("error");
    if (res.status === "error") expect(res.message).toContain("archiviert");
    expect(fake.rows("prepayment_items").some((r) => r.id === ITEM)).toBe(false);
  });

  it("ohne Skipper-/Admin-Recht → kein Schreiben", async () => {
    setupFake(baseTables());
    mockedSkipper.mockResolvedValue({ ok: false, message: "Nur Skipper dürfen das ändern." });
    const res = await saveItem({ status: "idle" }, payloadFd({
      trip_id: TRIP, id: ITEM, label: "Bahn", total_amount: "100", split_type: "gleichmaessig",
    }));
    expect(res.status).toBe("error");
    expect(fake.writes.filter((w) => w.table !== "audit_log")).toHaveLength(0);
  });

  it("Rollback: scheitert das Soll, verschwindet der eben angelegte Posten wieder", async () => {
    setupFake(baseTables());
    fake.failOn({ table: "prepayment_item_obligations", action: "insert" });
    const res = await saveItem({ status: "idle" }, payloadFd({
      trip_id: TRIP, id: ITEM, label: "Bahn", total_amount: "100", split_type: "gleichmaessig",
    }));
    expect(res.status).toBe("error");
    expect(fake.rows("prepayment_items").some((r) => r.id === ITEM)).toBe(false);
  });

  it("Audit-Log ohne Freitext-Bezeichnung", async () => {
    setupFake(baseTables());
    await saveItem({ status: "idle" }, payloadFd({
      trip_id: TRIP, id: ITEM, label: "Flug für Anna Müller", total_amount: "100", split_type: "gleichmaessig",
    }));
    const audit = fake.rows("audit_log").find((a) => a.table_name === "prepayment_items")!;
    expect(JSON.stringify(audit.payload)).not.toContain("Anna");
  });
});

describe("saveItem — ändern", () => {
  const indiv = (amounts: [string, string][]) => ({
    trip_id: TRIP, id: ITEM, category_id: CAT, label: "Flüge", total_amount: "300", split_type: "individuell",
    obligations: amounts.map(([person_id, amount]) => ({ person_id, amount })),
  });
  const providerTx = { id: "tx-prov", trip_id: TRIP, type: "expense", item_id: ITEM, amount: 300, paid_by: SKIPPER, deleted_at: null, confirmed_at: "x" };

  it("verteilt das Soll neu (Delete + Insert)", async () => {
    setupFake(withItem());
    const res = await saveItem({ status: "idle" }, payloadFd(indiv([[ANNA, "150"], [BEN, "150"]])));
    expect(res.status).toBe("ok");
    const obl = fake.rows("prepayment_item_obligations").filter((r) => r.item_id === ITEM);
    expect(obl.map((o) => `${o.person_id}:${o.amount}`).sort()).toEqual([`${ANNA}:150`, `${BEN}:150`].sort());
  });

  it("sperrt eine Soll-Änderung, sobald eine Anbieter-Zahlung gebucht ist", async () => {
    setupFake(withItem({ transactions: [providerTx] }));
    const res = await saveItem({ status: "idle" }, payloadFd(indiv([[ANNA, "150"], [BEN, "150"]])));
    expect(res.status).toBe("error");
    if (res.status === "error") expect(res.message).toContain("Anbieter");
    const anna = fake.rows("prepayment_item_obligations").find((r) => r.person_id === ANNA)!;
    expect(anna.amount).toBe(100);
  });

  it("erlaubt trotz Anbieter-Zahlung eine reine Umbenennung (Soll unverändert)", async () => {
    setupFake(withItem({ transactions: [providerTx] }));
    const res = await saveItem({ status: "idle" }, payloadFd({
      ...indiv([[SKIPPER, "50"], [ANNA, "100"], [BEN, "150"], [CLARA, "0"]]), label: "Flüge Hin+Rück",
    }));
    expect(res.status).toBe("ok");
    expect(fake.rows("prepayment_items").find((r) => r.id === ITEM)!.label).toBe("Flüge Hin+Rück");
  });

  describe("Erinnerungs-Log (PR5) bei Änderungen", () => {
    const log = [
      { trip_id: TRIP, item_id: ITEM, person_id: ANNA, reminder_type: "item_crew_3d" },
      { trip_id: TRIP, item_id: ITEM, person_id: SKIPPER, reminder_type: "item_payee_3d" },
      { trip_id: TRIP, item_id: FOREIGN_ITEM, person_id: STRANGER, reminder_type: "item_crew_3d" },
    ];
    const same = () => indiv([[SKIPPER, "50"], [ANNA, "100"], [BEN, "150"], [CLARA, "0"]]);
    const itemLog = () => fake.rows("prepayment_item_reminder_log").filter((r) => r.item_id === ITEM);

    it("reine Umbenennung lässt die Erinnerungen stehen", async () => {
      setupFake(withItem({ prepayment_item_reminder_log: log }));
      const res = await saveItem({ status: "idle" }, payloadFd({ ...same(), label: "Flüge neu", due_date: "2027-03-01" }));
      expect(res.status).toBe("ok");
      expect(itemLog()).toHaveLength(2);
    });

    it("verschobene Fälligkeit setzt die Erinnerungen dieses Postens zurück (fremde bleiben)", async () => {
      setupFake(withItem({ prepayment_item_reminder_log: log }));
      const res = await saveItem({ status: "idle" }, payloadFd({ ...same(), due_date: "2027-04-01" }));
      expect(res.status).toBe("ok");
      expect(itemLog()).toHaveLength(0);
      expect(fake.rows("prepayment_item_reminder_log")).toHaveLength(1);
    });

    it("Empfängerwechsel (Fälligkeit + Soll gleich) setzt die Erinnerungen zurück", async () => {
      setupFake(withItem({ prepayment_item_reminder_log: log }));
      const res = await saveItem({ status: "idle" }, payloadFd({ ...same(), due_date: "2027-03-01", payee_person_id: ANNA }));
      expect(res.status).toBe("ok");
      expect(fake.rpcCalls.some((c) => c.name === "move_item_payee")).toBe(true);
      expect(itemLog()).toHaveLength(0);
    });

    it("neu verteiltes Soll setzt die Erinnerungen zurück", async () => {
      setupFake(withItem({ prepayment_item_reminder_log: log }));
      const res = await saveItem({ status: "idle" }, payloadFd({ ...indiv([[ANNA, "150"], [BEN, "150"]]), due_date: "2027-03-01" }));
      expect(res.status).toBe("ok");
      expect(itemLog()).toHaveLength(0);
    });
  });

  it("Empfängerwechsel läuft über move_item_payee (atomar in SQL)", async () => {
    setupFake(withItem());
    const res = await saveItem({ status: "idle" }, payloadFd({
      ...indiv([[SKIPPER, "50"], [ANNA, "100"], [BEN, "150"]]), payee_person_id: ANNA,
    }));
    expect(res.status).toBe("ok");
    expect(fake.rpcCalls).toContainEqual({ name: "move_item_payee", args: { p_item_id: ITEM, p_new_payee: ANNA, p_move_credits: false } });
    // Der Empfänger wird NICHT per normalem UPDATE gesetzt (der Trigger würde
    // bei hängenden Gutschriften blocken) — nur die Funktion darf das.
    expect(fake.writes.some((w) => w.table === "prepayment_items" && w.action === "update" &&
      (w.payload as Row).payee_person_id !== undefined)).toBe(false);
    // Settlement-Marker: credit_to wandert → Bilanz ändert sich.
    expect(fake.rpcCalls.some((c) => c.name === "mark_post_settlement_change")).toBe(true);
  });

  it("H1: Empfängerwechsel bei bestätigter Posten-Gutschrift → abgelehnt, kein RPC", async () => {
    setupFake(withItem({ transactions: [{ id: "c1", trip_id: TRIP, type: "credit", item_id: ITEM, credit_from: ANNA, credit_to: SKIPPER, amount: 100, confirmed_at: "x", deleted_at: null }] }));
    const res = await saveItem({ status: "idle" }, payloadFd({ ...indiv([[SKIPPER, "50"], [ANNA, "100"], [BEN, "150"]]), payee_person_id: ANNA }));
    expect(res).toMatchObject({ status: "error", field: "payee_person_id" });
    expect(fake.rpcCalls.some((c) => c.name === "move_item_payee")).toBe(false);
    expect(fake.rows("prepayment_items").find((r) => r.id === ITEM)!.payee_person_id).toBe(SKIPPER);
  });

  it("H1: auch eine offene Selbstmeldung oder die Selbstverrechnung des Empfängers blockt", async () => {
    for (const credit of [
      { credit_from: BEN, confirmed_at: null },
      { credit_from: SKIPPER, confirmed_at: "x" },
    ]) {
      setupFake(withItem({ transactions: [{ id: "c1", trip_id: TRIP, type: "credit", item_id: ITEM, credit_to: SKIPPER, amount: 50, deleted_at: null, ...credit }] }));
      const res = await saveItem({ status: "idle" }, payloadFd({ ...indiv([[SKIPPER, "50"], [ANNA, "100"], [BEN, "150"]]), payee_person_id: ANNA }));
      expect(res.status).toBe("error");
    }
  });

  it("H1: eine soft-gelöschte Gutschrift blockt den Wechsel nicht", async () => {
    setupFake(withItem({ transactions: [{ id: "c1", trip_id: TRIP, type: "credit", item_id: ITEM, credit_from: ANNA, credit_to: SKIPPER, amount: 100, confirmed_at: "x", deleted_at: "y" }] }));
    const res = await saveItem({ status: "idle" }, payloadFd({ ...indiv([[SKIPPER, "50"], [ANNA, "100"], [BEN, "150"]]), payee_person_id: ANNA }));
    expect(res.status).toBe("ok");
  });

  it("M2: Umbenennen ohne Anbieter-Zahlung verteilt bei gleichmäßig NICHT aus der aktuellen Crew neu", async () => {
    const t = withItem();
    t.prepayment_items = t.prepayment_items.map((i) => (i.id === ITEM ? { ...i, split_type: "gleichmaessig" } : i));
    t.prepayment_item_obligations = [
      { item_id: ITEM, trip_id: TRIP, person_id: SKIPPER, amount: 100 },
      { item_id: ITEM, trip_id: TRIP, person_id: ANNA, amount: 100 },
      { item_id: ITEM, trip_id: TRIP, person_id: BEN, amount: 100 },
    ];
    setupFake(t);
    const body = { trip_id: TRIP, id: ITEM, label: "Umbenannt", total_amount: "300", split_type: "gleichmaessig" };
    expect((await saveItem({ status: "idle" }, payloadFd(body))).status).toBe("ok");
    expect(fake.rows("prepayment_item_obligations").map((o) => o.amount)).toEqual([100, 100, 100]);
    // Mit redistribute: aus der aktuellen Crew (4 Personen) neu.
    expect((await saveItem({ status: "idle" }, payloadFd({ ...body, redistribute: true }))).status).toBe("ok");
    expect(fake.rows("prepayment_item_obligations").map((o) => o.amount)).toEqual([75, 75, 75, 75]);
  });

  it("Empfängerwechsel scheitert → Posten und Soll werden zurückgerollt", async () => {
    setupFake(withItem());
    fake.onRpc("move_item_payee", () => ({ error: { message: "prepayment_item_payee_invalid" } }));
    const res = await saveItem({ status: "idle" }, payloadFd({
      ...indiv([[ANNA, "150"], [BEN, "150"]]), label: "Neu", payee_person_id: ANNA,
    }));
    expect(res.status).toBe("error");
    expect(fake.rows("prepayment_items").find((r) => r.id === ITEM)!.label).toBe("Flüge");
    const obl = fake.rows("prepayment_item_obligations").filter((r) => r.item_id === ITEM);
    expect(obl).toHaveLength(4);
    expect(obl.find((o) => o.person_id === BEN)!.amount).toBe(150);
    expect(obl.find((o) => o.person_id === ANNA)!.amount).toBe(100);
  });

  it("sperrt den Empfängerwechsel, sobald der bisherige Empfänger an den Anbieter gezahlt hat", async () => {
    setupFake(withItem({ transactions: [providerTx] }));
    const res = await saveItem({ status: "idle" }, payloadFd({
      ...indiv([[SKIPPER, "50"], [ANNA, "100"], [BEN, "150"], [CLARA, "0"]]), payee_person_id: ANNA,
    }));
    expect(res.status).toBe("error");
    expect(fake.rpcCalls.some((c) => c.name === "move_item_payee")).toBe(false);
  });

  it("nach einer Anbieter-Zahlung: Umbenennen klappt auch nach einer Crew-Änderung, das Soll bleibt unangetastet", async () => {
    // gleichmäßiger Posten, gespeichertes Soll 100/100/100; danach kommt Clara
    // dazu — ein Neuberechnen ergäbe 75/75/75/75 und sperrte sonst jede Änderung.
    const t = withItem({ transactions: [providerTx] });
    t.prepayment_items = t.prepayment_items.map((i) => (i.id === ITEM ? { ...i, split_type: "gleichmaessig" } : i));
    t.prepayment_item_obligations = [
      { item_id: ITEM, trip_id: TRIP, person_id: SKIPPER, amount: 100 },
      { item_id: ITEM, trip_id: TRIP, person_id: ANNA, amount: 100 },
      { item_id: ITEM, trip_id: TRIP, person_id: BEN, amount: 100 },
    ];
    setupFake(t);
    const res = await saveItem({ status: "idle" }, payloadFd({
      trip_id: TRIP, id: ITEM, category_id: CAT, label: "Flüge (gebucht)", total_amount: "300", split_type: "gleichmaessig",
    }));
    expect(res.status).toBe("ok");
    expect(fake.rows("prepayment_items").find((r) => r.id === ITEM)!.label).toBe("Flüge (gebucht)");
    const obl = fake.rows("prepayment_item_obligations").filter((r) => r.item_id === ITEM);
    expect(obl.map((o) => o.amount)).toEqual([100, 100, 100]);
    expect(fake.writes.some((w) => w.table === "prepayment_item_obligations")).toBe(false);
  });

  it("Race: wird WÄHREND des Neuverteilens eine Anbieter-Zahlung gebucht, wird zurückgerollt", async () => {
    setupFake(withItem());
    // 3. from("transactions") = Nachkontrolle nach dem Soll-Insert.
    fake.onFrom("transactions", 2, () => fake.rows("transactions").push({ ...providerTx }));
    const res = await saveItem({ status: "idle" }, payloadFd(indiv([[ANNA, "150"], [BEN, "150"]])));
    expect(res.status).toBe("error");
    if (res.status === "error") expect(res.message).toContain("Während des Speicherns");
    expect(fake.rows("prepayment_item_obligations").find((o) => o.person_id === ANNA)!.amount).toBe(100);
  });

  it("Race: hat die parallele Anbieter-Zahlung schon nach dem NEUEN Soll verteilt, bleibt das neue Soll", async () => {
    setupFake(withItem());
    fake.onFrom("transactions", 2, () => {
      fake.rows("transactions").push({ ...providerTx });
      fake.rows("transaction_participants").push(
        { transaction_id: "tx-prov", person_id: ANNA, amount: 150 },
        { transaction_id: "tx-prov", person_id: BEN, amount: 150 },
      );
    });
    const res = await saveItem({ status: "idle" }, payloadFd(indiv([[ANNA, "150"], [BEN, "150"]])));
    expect(res.status).toBe("ok");
    expect(fake.rows("prepayment_item_obligations").find((o) => o.person_id === ANNA)!.amount).toBe(150);
  });

  it("scheitert auch das Zurücksetzen, sagt die Meldung das", async () => {
    setupFake(withItem());
    fake.failOn({ table: "prepayment_item_obligations", action: "insert" });
    fake.failOn({ table: "prepayment_item_obligations", action: "insert", nth: 2 });
    const res = await saveItem({ status: "idle" }, payloadFd({ ...indiv([[ANNA, "150"], [BEN, "150"]]), label: "Neu" }));
    expect(res.status).toBe("error");
    if (res.status === "error") expect(res.message).toContain("Zurücksetzen");
  });

  it("Rollback: scheitert das neue Soll, kommt das alte zurück", async () => {
    setupFake(withItem());
    fake.failOn({ table: "prepayment_item_obligations", action: "insert" });
    const res = await saveItem({ status: "idle" }, payloadFd({ ...indiv([[ANNA, "150"], [BEN, "150"]]), label: "Neu" }));
    expect(res.status).toBe("error");
    const obl = fake.rows("prepayment_item_obligations").filter((r) => r.item_id === ITEM);
    expect(obl).toHaveLength(4);
    expect(fake.rows("prepayment_items").find((r) => r.id === ITEM)!.label).toBe("Flüge");
  });
});

// ─────────────────────────────────────────────────────────────────────────
describe("deleteItem — Löschschutz", () => {
  const del = (item = ITEM) => deleteItem({ status: "idle" }, fd({ trip_id: TRIP, item_id: item }));

  it("blockt bei bestätigter Zahlung", async () => {
    setupFake(withItem({ transactions: [{ id: "c1", trip_id: TRIP, type: "credit", item_id: ITEM, amount: 100, confirmed_at: "x", deleted_at: null }] }));
    const res = await del();
    expect(res.status).toBe("error");
    if (res.status === "error") expect(res.message).toContain("bestätigte");
    expect(fake.rows("prepayment_items").some((r) => r.id === ITEM)).toBe(true);
  });

  it("blockt bei offener Selbstmeldung", async () => {
    setupFake(withItem({ transactions: [{ id: "c1", trip_id: TRIP, type: "credit", item_id: ITEM, amount: 100, confirmed_at: null, deleted_at: null }] }));
    const res = await del();
    expect(res.status).toBe("error");
    if (res.status === "error") expect(res.message).toContain("auf Bestätigung");
    expect(fake.rows("prepayment_items").some((r) => r.id === ITEM)).toBe(true);
  });

  it("löscht, wenn nur soft-gelöschte Zeilen daran hängen", async () => {
    setupFake(withItem({ transactions: [{ id: "c1", trip_id: TRIP, type: "credit", item_id: ITEM, amount: 100, confirmed_at: "x", deleted_at: "y" }] }));
    const res = await del();
    expect(res.status).toBe("ok");
    expect(fake.rows("prepayment_items").some((r) => r.id === ITEM)).toBe(false);
  });

  it("ein Posten eines fremden Törns wird nicht gelöscht (IDOR)", async () => {
    setupFake(withItem());
    const res = await del(FOREIGN_ITEM);
    expect(res.status).toBe("error");
    expect(fake.rows("prepayment_items").some((r) => r.id === FOREIGN_ITEM)).toBe(true);
  });

  it("übersetzt den Trigger-Fehler bei einem Race in eine verständliche Meldung", async () => {
    setupFake(withItem());
    fake.failOn({ table: "prepayment_items", action: "delete", error: { code: "P0001", message: "prepayment_item_has_payments" } });
    const res = await del();
    expect(res.status).toBe("error");
    if (res.status === "error") expect(res.message).toContain("bestätigte Zahlungen");
  });
});

// ─────────────────────────────────────────────────────────────────────────
describe("recordItemPayment — Crew → Empfänger", () => {
  const rec = (extra: Record<string, string> = {}) =>
    recordItemPayment({ status: "idle" }, fd({
      trip_id: TRIP, item_id: ITEM, person_id: ANNA, amount: "100,00", date: "2027-02-01", idempotency_key: KEY1, ...extra,
    }));

  it("bucht eine bestätigte Gutschrift an den Empfänger AUS DEM POSTEN", async () => {
    setupFake(withItem());
    const res = await rec({ credit_to: BEN }); // untergeschobener Empfänger wird ignoriert
    expect(res.status).toBe("ok");
    const tx = fake.rows("transactions");
    expect(tx).toHaveLength(1);
    expect(tx[0]).toMatchObject({ type: "credit", credit_from: ANNA, credit_to: SKIPPER, item_id: ITEM, trip_id: TRIP, amount: 100 });
    expect(tx[0].confirmed_at).toBeTruthy();
    expect(fake.rpcCalls.some((c) => c.name === "mark_post_settlement_change")).toBe(true);
  });

  it("Retry mit gleichem idempotency_key bucht nicht doppelt", async () => {
    setupFake(withItem());
    expect((await rec()).status).toBe("ok");
    const second = await rec();
    expect(second).toMatchObject({ status: "ok", duplicate: true });
    expect(fake.rows("transactions")).toHaveLength(1);
  });

  it("Posten eines fremden Törns (Auth liefert anderen Törn) → kein Insert", async () => {
    setupFake(withItem());
    mockedPayee.mockResolvedValue({ ok: true, personId: SKIPPER, tripId: OTHER_TRIP, payeePersonId: STRANGER });
    const res = await rec({ item_id: FOREIGN_ITEM });
    expect(res.status).toBe("error");
    expect(fake.rows("transactions")).toHaveLength(0);
  });

  it("ein idempotency_key, der zu einer ANDEREN Buchung gehört, ist kein „Duplikat“", async () => {
    setupFake(withItem({ transactions: [{ id: "other", trip_id: TRIP, type: "expense", item_id: null, idempotency_key: KEY1, amount: 5, deleted_at: null }] }));
    const res = await rec();
    expect(res.status).toBe("error");
    expect(fake.rows("transactions")).toHaveLength(1);
  });

  it("Audit-Log zeigt auf die neue Buchung, nicht auf den Posten", async () => {
    setupFake(withItem());
    await rec();
    const txId = fake.rows("transactions")[0].id;
    const audit = fake.rows("audit_log").find((a) => (a.payload as Row)?.kind === "item-payment")!;
    expect(audit.record_id).toBe(txId);
  });

  it("L1: ohne idempotency_key wird nichts gebucht", async () => {
    setupFake(withItem());
    const res = await recordItemPayment({ status: "idle" }, fd({ trip_id: TRIP, item_id: ITEM, person_id: ANNA, amount: "10", date: "2027-02-01" }));
    expect(res.status).toBe("error");
    expect(fake.rows("transactions")).toHaveLength(0);
  });

  it("P3: Deadlock (40P01) → „bitte erneut versuchen“", async () => {
    setupFake(withItem());
    fake.failOn({ table: "transactions", action: "insert", error: { code: "40P01", message: "deadlock detected" } });
    const res = await rec();
    expect(res.status).toBe("error");
    if (res.status === "error") expect(res.message).toContain("erneut versuchen");
  });

  it("Zahler aus einem fremden Törn → kein Insert", async () => {
    setupFake(withItem());
    const res = await rec({ person_id: STRANGER });
    expect(res.status).toBe("error");
    expect(fake.rows("transactions")).toHaveLength(0);
  });

  it("ohne Empfänger-/Skipper-Recht → kein Insert", async () => {
    setupFake(withItem());
    mockedPayee.mockResolvedValue({ ok: false, message: "Nur Skipper, Admin oder die Person, die diesen Posten empfängt, dürfen das." });
    expect((await rec()).status).toBe("error");
    expect(fake.rows("transactions")).toHaveLength(0);
  });

  it("archivierter Törn → kein Insert", async () => {
    const tables = withItem();
    tables.trips[0].archived = true;
    setupFake(tables);
    expect((await rec()).status).toBe("error");
    expect(fake.rows("transactions")).toHaveLength(0);
  });

  it("Audit-Log ohne Notiz-Freitext", async () => {
    setupFake(withItem());
    await rec({ note: "von Anna Müller per PayPal" });
    const audit = fake.rows("audit_log").find((a) => (a.payload as Row)?.kind === "item-payment")!;
    expect(JSON.stringify(audit.payload)).not.toContain("Müller");
  });
});

// ─────────────────────────────────────────────────────────────────────────
describe("Selbstmeldung → Bestätigung / Ablehnung", () => {
  it("submit: pending, credit_from = meldende Person (nie aus dem Formular), credit_to = Empfänger", async () => {
    setupFake(withItem());
    const res = await submitItemSelfPayment({ status: "idle" }, fd({
      trip_id: TRIP, item_id: ITEM, amount: "100", date: "2027-02-01", person_id: BEN, credit_from: BEN, idempotency_key: KEY1,
    }));
    expect(res.status).toBe("ok");
    const tx = fake.rows("transactions")[0];
    expect(tx).toMatchObject({ credit_from: ANNA, credit_to: SKIPPER, item_id: ITEM, confirmed_at: null });
    // Pending ändert keine Bilanz → kein Settlement-Marker.
    expect(fake.rpcCalls.some((c) => c.name === "mark_post_settlement_change")).toBe(false);
  });

  it("submit: Nicht-Mitglied → kein Insert", async () => {
    setupFake(withItem());
    mockedMember.mockResolvedValue({ ok: false, message: "Du bist nicht Mitglied dieses Törns." });
    const res = await submitItemSelfPayment({ status: "idle" }, fd({ trip_id: TRIP, item_id: ITEM, amount: "100", date: "2027-02-01", idempotency_key: KEY1 }));
    expect(res.status).toBe("error");
    expect(fake.rows("transactions")).toHaveLength(0);
  });

  it("submit: Posten eines fremden Törns → kein Insert", async () => {
    setupFake(withItem());
    const res = await submitItemSelfPayment({ status: "idle" }, fd({ trip_id: TRIP, item_id: FOREIGN_ITEM, amount: "100", date: "2027-02-01", idempotency_key: KEY1 }));
    expect(res.status).toBe("error");
    expect(fake.rows("transactions")).toHaveLength(0);
  });

  const pending = { trip_id: TRIP, type: "credit", item_id: ITEM, credit_from: ANNA, credit_to: SKIPPER, amount: 100, confirmed_at: null, deleted_at: null };

  it("confirm: bestätigt die offene Meldung", async () => {
    const id = "aaaaaaaa-0000-4000-8000-0000000000f1";
    setupFake(withItem({ transactions: [{ ...pending, id }] }));
    const res = await confirmItemSelfPayment({ status: "idle" }, fd({ transaction_id: id }));
    expect(res.status).toBe("ok");
    expect(fake.rows("transactions")[0].confirmed_at).toBeTruthy();
    expect(mockedPayee).toHaveBeenCalledWith(ITEM);
    expect(fake.rpcCalls.some((c) => c.name === "mark_post_settlement_change")).toBe(true);
  });

  it("confirm: ohne Empfänger-Recht am Posten der Buchung → unverändert", async () => {
    const id = "aaaaaaaa-0000-4000-8000-0000000000f1";
    setupFake(withItem({ transactions: [{ ...pending, id }] }));
    mockedPayee.mockResolvedValue({ ok: false, message: "nope" });
    expect((await confirmItemSelfPayment({ status: "idle" }, fd({ transaction_id: id }))).status).toBe("error");
    expect(fake.rows("transactions")[0].confirmed_at).toBeNull();
  });

  it("confirm: Rolle für einen ANDEREN Törn als die Buchung → unverändert (IDOR)", async () => {
    const id = "aaaaaaaa-0000-4000-8000-0000000000f1";
    setupFake(withItem({ transactions: [{ ...pending, id }] }));
    mockedPayee.mockResolvedValue({ ok: true, personId: STRANGER, tripId: OTHER_TRIP, payeePersonId: STRANGER });
    expect((await confirmItemSelfPayment({ status: "idle" }, fd({ transaction_id: id }))).status).toBe("error");
    expect(fake.rows("transactions")[0].confirmed_at).toBeNull();
  });

  it("confirm: eine Tranchen-Gutschrift ist keine Posten-Zahlung", async () => {
    const id = "aaaaaaaa-0000-4000-8000-0000000000f1";
    setupFake(withItem({ transactions: [{ ...pending, id, item_id: null, tranche_id: "t1" }] }));
    expect((await confirmItemSelfPayment({ status: "idle" }, fd({ transaction_id: id }))).status).toBe("error");
    expect(fake.rows("transactions")[0].confirmed_at).toBeNull();
  });

  it("confirm: archivierter Törn → unverändert", async () => {
    const id = "aaaaaaaa-0000-4000-8000-0000000000f1";
    const tables = withItem({ transactions: [{ ...pending, id }] });
    tables.trips[0].archived = true;
    setupFake(tables);
    expect((await confirmItemSelfPayment({ status: "idle" }, fd({ transaction_id: id }))).status).toBe("error");
    expect(fake.rows("transactions")[0].confirmed_at).toBeNull();
  });

  it("P3: unbekannte Buchung und fehlende Rechte liefern DIESELBE Meldung (kein Existenz-Leck)", async () => {
    const id = "aaaaaaaa-0000-4000-8000-0000000000f1";
    setupFake(withItem({ transactions: [{ ...pending, id }] }));
    mockedPayee.mockResolvedValue({ ok: false, message: "x" });
    const forbidden = await confirmItemSelfPayment({ status: "idle" }, fd({ transaction_id: id }));
    const missing = await confirmItemSelfPayment({ status: "idle" }, fd({ transaction_id: "aaaaaaaa-0000-4000-8000-0000000000f9" }));
    expect(forbidden).toEqual(missing);
    // Auch für Fremde keine Auskunft „schon bestätigt".
    setupFake(withItem({ transactions: [{ ...pending, id, confirmed_at: "x" }] }));
    mockedPayee.mockResolvedValue({ ok: false, message: "x" });
    expect(await confirmItemSelfPayment({ status: "idle" }, fd({ transaction_id: id }))).toEqual(missing);
  });

  it("reject: soft-löscht die offene Meldung, ohne Settlement-Marker", async () => {
    const id = "aaaaaaaa-0000-4000-8000-0000000000f1";
    setupFake(withItem({ transactions: [{ ...pending, id }] }));
    const res = await rejectItemSelfPayment({ status: "idle" }, fd({ transaction_id: id }));
    expect(res.status).toBe("ok");
    expect(fake.rows("transactions")[0].deleted_at).toBeTruthy();
    expect(fake.rpcCalls.some((c) => c.name === "mark_post_settlement_change")).toBe(false);
  });

  it("reject räumt den item_crew_3d-Log-Eintrag DIESER Person an DIESEM Posten (PR5) — sonst keine neue Erinnerung", async () => {
    const id = "aaaaaaaa-0000-4000-8000-0000000000f1";
    const OTHER_ITEM = "aaaaaaaa-0000-4000-8000-0000000000d2";
    setupFake(withItem({
      transactions: [{ ...pending, id }],
      prepayment_item_reminder_log: [
        { trip_id: TRIP, item_id: ITEM, person_id: ANNA, reminder_type: "item_crew_3d" },
        { trip_id: TRIP, item_id: ITEM, person_id: BEN, reminder_type: "item_crew_3d" },
        { trip_id: TRIP, item_id: ITEM, person_id: SKIPPER, reminder_type: "item_payee_3d" },
        { trip_id: TRIP, item_id: OTHER_ITEM, person_id: ANNA, reminder_type: "item_crew_3d" },
      ],
    }));
    const res = await rejectItemSelfPayment({ status: "idle" }, fd({ transaction_id: id }));
    expect(res.status).toBe("ok");
    const left = fake.rows("prepayment_item_reminder_log").map((r) => `${r.item_id}:${r.person_id}:${r.reminder_type}`).sort();
    expect(left).toEqual([
      `${ITEM}:${BEN}:item_crew_3d`,
      `${ITEM}:${SKIPPER}:item_payee_3d`,
      `${OTHER_ITEM}:${ANNA}:item_crew_3d`,
    ].sort());
  });

  it("reject: scheitert das Log-Aufräumen (Tabelle fehlt), wird trotzdem abgelehnt", async () => {
    const id = "aaaaaaaa-0000-4000-8000-0000000000f1";
    setupFake(withItem({ transactions: [{ ...pending, id }] }));
    fake.failOn({ table: "prepayment_item_reminder_log", action: "delete", error: { code: "42P01", message: "missing" } });
    const res = await rejectItemSelfPayment({ status: "idle" }, fd({ transaction_id: id }));
    expect(res.status).toBe("ok");
    expect(fake.rows("transactions")[0].deleted_at).toBeTruthy();
  });

  it("confirm räumt den Log NICHT (Person hat gezahlt, keine neue Erinnerung nötig)", async () => {
    const id = "aaaaaaaa-0000-4000-8000-0000000000f1";
    setupFake(withItem({
      transactions: [{ ...pending, id }],
      prepayment_item_reminder_log: [{ trip_id: TRIP, item_id: ITEM, person_id: ANNA, reminder_type: "item_crew_3d" }],
    }));
    await confirmItemSelfPayment({ status: "idle" }, fd({ transaction_id: id }));
    expect(fake.rows("prepayment_item_reminder_log")).toHaveLength(1);
  });

  it("reject: eine bereits bestätigte Zahlung kann nicht abgelehnt werden", async () => {
    const id = "aaaaaaaa-0000-4000-8000-0000000000f1";
    setupFake(withItem({ transactions: [{ ...pending, id, confirmed_at: "x" }] }));
    const res = await rejectItemSelfPayment({ status: "idle" }, fd({ transaction_id: id }));
    expect(res.status).toBe("error");
    expect(fake.rows("transactions")[0].deleted_at).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────
describe("recordItemProviderPayment — Empfänger → Anbieter", () => {
  const pay = (amount: string, key = KEY1, extra: Record<string, string> = {}) =>
    recordItemProviderPayment({ status: "idle" }, fd({
      trip_id: TRIP, item_id: ITEM, amount, date: "2027-02-01", idempotency_key: key, ...extra,
    }));

  it("schreibt per_person mit den Soll-Beträgen, paid_by = Empfänger, Clara (kein Soll) ohne Anteil", async () => {
    setupFake(withItem());
    // Handelnde Person ≠ Empfänger (z. B. Admin bucht für den Empfänger):
    // paid_by muss trotzdem der Empfänger sein.
    mockedPerson.mockResolvedValue({ id: ANNA, display_name: "Anna" } as never);
    const res = await pay("300,00", KEY1, { paid_by: BEN });
    expect(res.status).toBe("ok");
    const tx = fake.rows("transactions")[0];
    expect(tx).toMatchObject({ type: "expense", split_type: "per_person", paid_by: SKIPPER, item_id: ITEM, category_id: CAT, amount: 300 });
    const parts = fake.rows("transaction_participants").filter((p) => p.transaction_id === tx.id);
    expect(parts.map((p) => `${p.person_id}:${p.amount}`).sort()).toEqual(
      [`${SKIPPER}:50`, `${ANNA}:100`, `${BEN}:150`].sort(),
    );
    expect(parts.some((p) => p.person_id === CLARA)).toBe(false);
  });

  it("Gesamtbilanz je Person ist 0, sobald alle ihr (ungleiches) Soll gezahlt haben", async () => {
    setupFake(withItem());
    await pay("300");
    await recordItemPayment({ status: "idle" }, fd({ trip_id: TRIP, item_id: ITEM, person_id: SKIPPER, amount: "50", date: "2027-02-02", idempotency_key: KEY2 }));
    await recordItemPayment({ status: "idle" }, fd({ trip_id: TRIP, item_id: ITEM, person_id: ANNA, amount: "100", date: "2027-02-02", idempotency_key: "aaaaaaaa-0000-4000-8000-0000000000e3" }));
    await recordItemPayment({ status: "idle" }, fd({ trip_id: TRIP, item_id: ITEM, person_id: BEN, amount: "150", date: "2027-02-02", idempotency_key: "aaaaaaaa-0000-4000-8000-0000000000e4" }));
    for (const p of [SKIPPER, ANNA, BEN, CLARA]) expect(totalBalance(fake.tables, p)).toBe(0);
  });

  it("Teilzahlungen: kumulative Verteilung, am Ende trägt jede Person exakt ihr Soll", async () => {
    setupFake(withItem());
    expect((await pay("100,01", KEY1)).status).toBe("ok");
    expect((await pay("199,99", KEY2)).status).toBe("ok");
    const byPerson = new Map<string, number>();
    for (const p of fake.rows("transaction_participants")) {
      byPerson.set(p.person_id as string, Math.round(((byPerson.get(p.person_id as string) ?? 0) + Number(p.amount)) * 100) / 100);
    }
    expect(byPerson.get(SKIPPER)).toBe(50);
    expect(byPerson.get(ANNA)).toBe(100);
    expect(byPerson.get(BEN)).toBe(150);
    // je Ausgabe: Σ Anteile = Betrag
    for (const tx of fake.rows("transactions")) {
      const sum = fake.rows("transaction_participants").filter((p) => p.transaction_id === tx.id).reduce((s, p) => s + Number(p.amount), 0);
      expect(Math.round(sum * 100)).toBe(Math.round(Number(tx.amount) * 100));
    }
  });

  it("Teilzahlungen bei gleichem Soll: die Rundungs-Cents wandern nicht jedes Mal zur selben Person", async () => {
    setupFake(withItem({
      prepayment_item_obligations: [
        { item_id: ITEM, trip_id: TRIP, person_id: SKIPPER, amount: 100 },
        { item_id: ITEM, trip_id: TRIP, person_id: ANNA, amount: 100 },
        { item_id: ITEM, trip_id: TRIP, person_id: BEN, amount: 100 },
      ],
    }));
    for (const key of [KEY1, KEY2, "aaaaaaaa-0000-4000-8000-0000000000e3"]) {
      expect((await pay("100", key)).status).toBe("ok");
    }
    const byPerson = new Map<string, number>();
    for (const p of fake.rows("transaction_participants")) {
      byPerson.set(p.person_id as string, Math.round(((byPerson.get(p.person_id as string) ?? 0) + Number(p.amount)) * 100) / 100);
    }
    // Ohne kumulative Verteilung: 100,02 / 99,99 / 99,99.
    expect([...byPerson.values()]).toEqual([100, 100, 100]);
  });

  it("über die Posten-Summe hinaus → abgewiesen", async () => {
    setupFake(withItem());
    await pay("250", KEY1);
    const res = await pay("60", KEY2);
    expect(res.status).toBe("error");
    expect(fake.rows("transactions")).toHaveLength(1);
  });

  it("Race: zwei parallele Anbieter-Zahlungen übersteigen zusammen den Posten → diese wird zurückgerollt", async () => {
    setupFake(withItem());
    // Nach dem Anteils-Insert (Nachkontrolle) taucht eine parallele Zahlung auf.
    fake.onFrom("transaction_participants", 1, () =>
      fake.rows("transactions").push({ id: "parallel", trip_id: TRIP, type: "expense", item_id: ITEM, amount: 200, deleted_at: null }),
    );
    const res = await pay("200");
    expect(res.status).toBe("error");
    expect(fake.rows("transactions").map((t) => t.id)).toEqual(["parallel"]);
    expect(fake.rows("transaction_participants")).toHaveLength(0);
  });

  it("Race: ändert sich das Soll gleichzeitig, wird die Zahlung zurückgerollt", async () => {
    setupFake(withItem());
    fake.onFrom("transaction_participants", 1, () => {
      const anna = fake.rows("prepayment_item_obligations").find((o) => o.person_id === ANNA)!;
      anna.amount = 120;
    });
    const res = await pay("300");
    expect(res.status).toBe("error");
    expect(fake.rows("transactions")).toHaveLength(0);
  });

  it("Rollback: scheitern die Anteile, verschwindet die Ausgabe wieder", async () => {
    setupFake(withItem());
    fake.failOn({ table: "transaction_participants", action: "insert" });
    const res = await pay("300");
    expect(res.status).toBe("error");
    expect(fake.rows("transactions")).toHaveLength(0);
  });

  it("Retry mit gleichem idempotency_key bucht nicht doppelt", async () => {
    setupFake(withItem());
    await pay("100", KEY1);
    const res = await pay("100", KEY1);
    expect(res).toMatchObject({ status: "ok", duplicate: true });
    expect(fake.rows("transactions")).toHaveLength(1);
    expect(fake.rows("transaction_participants")).toHaveLength(3);
  });

  it("ohne Empfänger-/Skipper-Recht → keine Ausgabe", async () => {
    setupFake(withItem());
    mockedPayee.mockResolvedValue({ ok: false, message: "nope" });
    expect((await pay("100")).status).toBe("error");
    expect(fake.rows("transactions")).toHaveLength(0);
  });

  it("Posten ohne Soll → abgewiesen", async () => {
    setupFake(withItem({ prepayment_item_obligations: [] }));
    expect((await pay("100")).status).toBe("error");
    expect(fake.rows("transactions")).toHaveLength(0);
  });
});

describe("Wer ist dabei? (z. B. eine Person bucht den Flug selbst)", () => {
  const soll = (f: ReturnType<typeof setupFake>, itemId: string) =>
    Object.fromEntries(
      f.tables.prepayment_item_obligations.filter((o) => o.item_id === itemId).map((o) => [o.person_id, o.amount]),
    );
  const item = (extra: Record<string, unknown>) =>
    payloadFd({ trip_id: TRIP, id: ITEM, category_id: CAT, label: "Flüge", total_amount: "300", split_type: "gleichmaessig", ...extra });

  it("verteilt nur auf die Ausgewählten", async () => {
    const f = setupFake(baseTables());
    const res = await saveItem({ status: "idle" }, item({ participant_ids: [ANNA, BEN, SKIPPER] }));
    expect(res.status).toBe("ok");
    expect(soll(f, ITEM)).toEqual({ [ANNA]: 100, [BEN]: 100, [SKIPPER]: 100 });
  });

  const gleichverteilt = () =>
    withItem({
      prepayment_items: [{ id: ITEM, trip_id: TRIP, category_id: CAT, label: "Flüge", total_amount: 300, due_date: null, payee_person_id: SKIPPER, split_type: "gleichmaessig", sort_order: 0 }],
      prepayment_item_obligations: [ANNA, BEN, SKIPPER].map((p) => ({ item_id: ITEM, trip_id: TRIP, person_id: p, amount: 100 })),
    });

  it("später Dazugekommene bleiben draußen, auch bei „neu verteilen“", async () => {
    const f = setupFake(gleichverteilt());
    const res = await saveItem({ status: "idle" }, item({ participant_ids: [ANNA, BEN, SKIPPER], redistribute: true }));
    expect(res.status).toBe("ok");
    expect(soll(f, ITEM)[CLARA]).toBeUndefined();
  });

  it("eine geänderte Auswahl verteilt neu; wer schon gezahlt hat, behält eine 0-€-Zeile", async () => {
    const f = setupFake(gleichverteilt());
    f.tables.transactions.push({ id: KEY2, trip_id: TRIP, item_id: ITEM, type: "credit", credit_from: BEN, credit_to: SKIPPER, amount: 100, confirmed_at: "2027-01-01", deleted_at: null });
    const res = await saveItem({ status: "idle" }, item({ participant_ids: [ANNA, SKIPPER] }));
    expect(res.status).toBe("ok");
    expect(soll(f, ITEM)).toEqual({ [ANNA]: 150, [SKIPPER]: 150, [BEN]: 0 });
  });

  it("Fremde und leere Auswahl werden abgelehnt", async () => {
    setupFake(baseTables());
    expect((await saveItem({ status: "idle" }, item({ participant_ids: [STRANGER] }))).status).toBe("error");
    expect((await saveItem({ status: "idle" }, item({ participant_ids: [] }))).status).toBe("error");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Bugfix Doppelzahlung: „Einzahlung erfassen" bei offener Selbstmeldung
// erledigt die angezeigte Meldung; erfasste Einzahlungen sind entfernbar.
describe("recordItemPayment — offene Selbstmeldung erledigen", () => {
  const PEND = "aaaaaaaa-0000-4000-8000-0000000000f1";
  const PEND_LATE = "aaaaaaaa-0000-4000-8000-0000000000f2";
  const pendingRow = (id: string, person = ANNA, extra: Row = {}) => ({
    id, trip_id: TRIP, type: "credit", item_id: ITEM, credit_from: person, credit_to: SKIPPER,
    amount: 100, date: "2027-01-30", confirmed_at: null, deleted_at: null, idempotency_key: null, ...extra,
  });
  const rec = (resolveIds: string[], extra: Record<string, string> = {}) => {
    const f = fd({ trip_id: TRIP, item_id: ITEM, person_id: ANNA, amount: "100,00", date: "2027-02-01", idempotency_key: KEY1, ...extra });
    for (const id of resolveIds) f.append("resolve_pending_ids", id);
    return recordItemPayment({ status: "idle" }, f);
  };
  const live = () => fake.rows("transactions").filter((t) => !t.deleted_at);

  it("mit Haken: Meldung verschwindet, nur die Erfassung zählt — kein Doppel nach späterem Bestätigen", async () => {
    setupFake(withItem({ transactions: [pendingRow(PEND)] }));
    expect((await rec([PEND])).status).toBe("ok");
    expect(fake.rows("transactions").find((t) => t.id === PEND)!.deleted_at).toBeTruthy();
    expect(live()).toHaveLength(1);
    // Ein veralteter Banner-Klick „Bestätigen" findet nichts mehr.
    const conf = await confirmItemSelfPayment({ status: "idle" }, fd({ transaction_id: PEND }));
    expect(conf.status).toBe("error");
    expect(totalBalance({ transactions: fake.rows("transactions") }, ANNA)).toBe(100);
  });

  it("ohne Haken: Meldung bleibt offen (zusätzliche, andere Zahlung)", async () => {
    setupFake(withItem({ transactions: [pendingRow(PEND)] }));
    expect((await rec([])).status).toBe("ok");
    expect(fake.rows("transactions").find((t) => t.id === PEND)!.deleted_at).toBeFalsy();
  });

  it("erledigt nur die angezeigten IDs — eine später eingegangene Meldung bleibt", async () => {
    setupFake(withItem({ transactions: [pendingRow(PEND), pendingRow(PEND_LATE)] }));
    await rec([PEND]);
    expect(fake.rows("transactions").find((t) => t.id === PEND_LATE)!.deleted_at).toBeFalsy();
  });

  it("eine untergeschobene ID einer BESTÄTIGTEN Zahlung oder einer anderen Person wird nicht gelöscht", async () => {
    const CONFIRMED = "aaaaaaaa-0000-4000-8000-0000000000f3";
    setupFake(withItem({
      transactions: [
        pendingRow(CONFIRMED, ANNA, { confirmed_at: "2027-01-31T00:00:00Z" }),
        pendingRow(PEND, BEN),
      ],
    }));
    expect((await rec([CONFIRMED, PEND])).status).toBe("ok");
    expect(fake.rows("transactions").find((t) => t.id === CONFIRMED)!.deleted_at).toBeFalsy();
    expect(fake.rows("transactions").find((t) => t.id === PEND)!.deleted_at).toBeFalsy();
  });

  it("scheitert das Erledigen, meldet die Action einen Fehler; der Retry holt es ohne Doppelbuchung nach", async () => {
    setupFake(withItem({ transactions: [pendingRow(PEND)] }));
    fake.failOn({ table: "transactions", action: "update" });
    const first = await rec([PEND]);
    expect(first.status).toBe("error");
    expect(fake.rows("transactions").find((t) => t.id === PEND)!.deleted_at).toBeFalsy();
    const retry = await rec([PEND]);
    expect(retry).toMatchObject({ status: "ok", duplicate: true });
    expect(fake.rows("transactions").find((t) => t.id === PEND)!.deleted_at).toBeTruthy();
    expect(live()).toHaveLength(1);
  });
});

describe("deleteItemPayment — erfasste Einzahlung entfernen", () => {
  const PAY = "aaaaaaaa-0000-4000-8000-0000000000f4";
  const payRow = (extra: Row = {}) => ({
    id: PAY, trip_id: TRIP, type: "credit", item_id: ITEM, credit_from: ANNA, credit_to: SKIPPER,
    amount: 100, date: "2027-02-01", confirmed_at: "2027-02-01T00:00:00Z", deleted_at: null, ...extra,
  });
  const del = (extra: Record<string, string> = {}) =>
    deleteItemPayment({ status: "idle" }, fd({ trip_id: TRIP, item_id: ITEM, transaction_id: PAY, ...extra }));

  it("soft-löscht die bestätigte Einzahlung, räumt den Erinnerungs-Log und markiert die Abrechnung", async () => {
    setupFake(withItem({
      transactions: [payRow()],
      prepayment_item_reminder_log: [{ trip_id: TRIP, item_id: ITEM, person_id: ANNA, reminder_type: "item_crew_3d" }],
    }));
    expect((await del()).status).toBe("ok");
    expect(fake.rows("transactions")[0].deleted_at).toBeTruthy();
    expect(fake.rows("prepayment_item_reminder_log")).toHaveLength(0);
    expect(fake.rpcCalls.some((c) => c.name === "mark_post_settlement_change")).toBe(true);
  });

  it("verweigert ohne Rolle", async () => {
    setupFake(withItem({ transactions: [payRow()] }));
    mockedPayee.mockResolvedValue({ ok: false, message: "Keine Berechtigung." } as never);
    expect((await del()).status).toBe("error");
    expect(fake.rows("transactions")[0].deleted_at).toBeFalsy();
  });

  it("entfernt keine offene Selbstmeldung (dafür gibt es „Ablehnen“) und keine Anbieter-Zahlung", async () => {
    setupFake(withItem({ transactions: [payRow({ confirmed_at: null })] }));
    expect((await del()).status).toBe("error");
    expect(fake.rows("transactions")[0].deleted_at).toBeFalsy();
    setupFake(withItem({ transactions: [payRow({ type: "expense" })] }));
    expect((await del()).status).toBe("error");
    expect(fake.rows("transactions")[0].deleted_at).toBeFalsy();
  });

  it("IDOR: Buchung eines anderen Postens/Törns bleibt unangetastet", async () => {
    setupFake(withItem({ transactions: [payRow({ item_id: FOREIGN_ITEM, trip_id: OTHER_TRIP })] }));
    expect((await del()).status).toBe("error");
    expect(fake.rows("transactions")[0].deleted_at).toBeFalsy();
  });

  it("archivierter Törn → kein Entfernen", async () => {
    const t = withItem({ transactions: [payRow()] });
    t.trips = t.trips.map((r) => (r.id === TRIP ? { ...r, archived: true } : r));
    setupFake(t);
    expect((await del()).status).toBe("error");
    expect(fake.rows("transactions")[0].deleted_at).toBeFalsy();
  });
});
