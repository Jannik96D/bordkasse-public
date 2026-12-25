// Server-Action-Guards (Auth + Eingabe-Validierung) ohne DB/Request-Kontext.
//
// Etabliert das Mock-Muster für Server-Actions: "server-only" + die Supabase-/
// Next-/Auth-Abhängigkeiten werden gemockt, sodass die früh greifenden Guards
// (nicht angemeldet, ungültige Eingabe) ohne echte DB getestet werden können.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/authz", () => ({
  requireMember: vi.fn(),
  requireSkipperOrAdmin: vi.fn(),
  requireSkipperAdminOrAdvancer: vi.fn(),
  isAdmin: vi.fn(),
}));
vi.mock("@/lib/auth/get-current-person", () => ({ getCurrentPerson: vi.fn() }));

import {
  createExpense,
  createCredit,
  updateCredit,
  deleteTransaction,
  replayPendingTransaction,
} from "@/lib/actions/transactions";
import { getCurrentPerson } from "@/lib/auth/get-current-person";
import {
  requireMember,
  requireSkipperOrAdmin,
  requireSkipperAdminOrAdvancer,
  isAdmin,
} from "@/lib/auth/authz";
import { createAdminClient } from "@/lib/supabase/admin";

const mockedPerson = vi.mocked(getCurrentPerson);
const mockedRequireMember = vi.mocked(requireMember);
const mockedRequireSkipperOrAdmin = vi.mocked(requireSkipperOrAdmin);
const mockedIsAdmin = vi.mocked(isAdmin);
const mockedAdvancer = vi.mocked(requireSkipperAdminOrAdvancer);
const mockedAdminClient = vi.mocked(createAdminClient);

// RFC-4122-valide Seed-UUIDs (Zod v4 .uuid() ist strikt: Version-Nibble 4,
// Variant-Bits 8) — sonst scheitert die Schema-Validierung vor dem Guard.
const TRIP_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const PERSON_ID = "aaaaaaaa-0000-4000-8000-000000000002";
const TRANCHE_ID = "aaaaaaaa-0000-4000-8000-000000000003";

/**
 * Minimaler, chainbarer Supabase-Mock für den createExpense-Pfad bis zum
 * Tranche-Guard. `trip_members` antwortet im Count-Modus (checkMinShare) bzw.
 * Data-Modus (personsBelongToTrip), `prepayment_tranches` über maybeSingle
 * (trancheBelongsToTrip). Mehr braucht der Guard-Test nicht — er returnt
 * vor dem Insert.
 */
function makeSupabase(
  opts: {
    trancheBelongs?: boolean;
    foundPersonIds?: string[];
    memberWindows?: Array<{ person_id: string; on_board_from: string | null; on_board_to: string | null; in_prepayment?: boolean }>;
    tripDates?: { start_date: string; end_date: string; trip_type?: string };
  } = {},
) {
  const {
    trancheBelongs = true,
    foundPersonIds = [],
    memberWindows,
    tripDates = { start_date: "2026-06-06", end_date: "2026-06-13" },
  } = opts;
  const make = (table: string) => {
    let counting = false;
    const b: Record<string, unknown> = {};
    const self = () => b;
    b.select = (_cols?: unknown, options?: { count?: string }) => {
      if (options?.count) counting = true;
      return b;
    };
    b.eq = self;
    b.in = self;
    b.is = self;
    b.not = self;
    b.insert = self;
    b.maybeSingle = () =>
      Promise.resolve(
        table === "prepayment_tranches"
          ? { data: trancheBelongs ? { id: TRANCHE_ID } : null }
          : { data: null },
      );
    // checkOnBoardDate liest die Törn-Grenzen via .single() von `trips`.
    b.single = () =>
      Promise.resolve(table === "trips" ? { data: tripDates } : { data: null });
    // Thenable: erlaubt `await supabase.from(t).select().eq()` ohne Terminator.
    b.then = (onFulfilled: (v: unknown) => unknown) => {
      let value: unknown = { data: [], count: 0 };
      if (table === "trip_members") {
        value = counting
          ? { count: 5, data: null }
          : { data: memberWindows ?? foundPersonIds.map((person_id) => ({ person_id })) };
      }
      return Promise.resolve(value).then(onFulfilled);
    };
    return b;
  };
  return { from: (table: string) => make(table) };
}

/**
 * Vollständiger Erfolgs-Mock für den Replay-Pfad (PR 5, Funde 1 + 3): anders
 * als `makeSupabase` oben (das nur bis zu den frühen Guards reicht) liefert
 * dieser den kompletten Insert-Erfolg — `transactions` und
 * `transaction_participants` schreiben durch —, damit ein Test tatsächlich
 * bis `res.ok === true` bzw. bis zur echten Persistenz-Entscheidung kommt und
 * altes von neuem Verhalten unterscheiden kann.
 */
function makeReplaySuccessSupabase(opts: { personIds: string[]; memberCount?: number }) {
  const { personIds, memberCount = personIds.length } = opts;
  return {
    from: (table: string) => {
      let counting = false;
      const b: Record<string, unknown> = {};
      const self = () => b;
      b.select = (_cols?: unknown, options?: { count?: string }) => {
        if (options?.count) counting = true;
        return b;
      };
      b.eq = self;
      b.in = self;
      b.insert = self;
      b.single = () =>
        Promise.resolve(
          table === "transactions" ? { data: { id: "tx-replay-1" }, error: null } : { data: null },
        );
      b.maybeSingle = () => Promise.resolve({ data: null });
      // Thenable: erlaubt `await supabase.from(t).select().eq()` ohne Terminator
      // (personsBelongToTrip, crewCountAtLeastTwo, insertParticipants, logAudit).
      b.then = (onFulfilled: (v: unknown) => unknown) => {
        let value: unknown = { data: [], error: null };
        if (table === "trip_members") {
          value = counting
            ? { count: memberCount, data: null }
            : { data: personIds.map((person_id) => ({ person_id })) };
        }
        return Promise.resolve(value).then(onFulfilled);
      };
      return b;
    },
    rpc: () => Promise.resolve({ error: null }),
  };
}

function expenseFormData(extra: Record<string, string> = {}): FormData {
  const fd = new FormData();
  fd.set("trip_id", TRIP_ID);
  fd.set("date", "2026-06-07");
  fd.set("description", "1. Anzahlung");
  fd.set("paid_by", PERSON_ID);
  fd.set("amount", "360,00");
  fd.set("split_type", "equal");
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  return fd;
}

describe("createExpense — Auth- & Validierungs-Guards", () => {
  beforeEach(() => mockedPerson.mockReset());

  it("weist nicht angemeldete Nutzer ab (kein DB-Zugriff)", async () => {
    mockedPerson.mockResolvedValue(null);
    const res = await createExpense({ status: "idle" }, new FormData());
    expect(res).toEqual({ status: "error", message: "Nicht angemeldet." });
  });

  it("liefert Feldfehler bei ungültiger Eingabe, bevor die DB berührt wird", async () => {
    mockedPerson.mockResolvedValue({ id: "p1", display_name: "Test" } as never);
    const res = await createExpense({ status: "idle" }, new FormData());
    expect(res.status).toBe("error");
    if (res.status === "error") {
      // zodErrorState liefert Pro-Feld-Fehler → Formular kann sie anzeigen.
      expect(typeof res.fieldErrors).toBe("object");
    }
  });
});

describe("createCredit — Auth-Guard", () => {
  beforeEach(() => mockedPerson.mockReset());

  it("weist nicht angemeldete Nutzer ab", async () => {
    mockedPerson.mockResolvedValue(null);
    const res = await createCredit({ status: "idle" }, new FormData());
    expect(res).toEqual({ status: "error", message: "Nicht angemeldet." });
  });
});

describe("createExpense — Tranche-Zuordnung nur für Skipper/Admin/Vorstrecker", () => {
  beforeEach(() => {
    mockedPerson.mockReset();
    mockedRequireMember.mockReset();
    mockedAdvancer.mockReset();
    mockedAdminClient.mockReset();
    mockedPerson.mockResolvedValue({ id: PERSON_ID, display_name: "Crew", email: "c@x.de" } as never);
    mockedRequireMember.mockResolvedValue({ ok: true, personId: PERSON_ID });
  });

  it("weist eine tranche-zugeordnete Ausgabe ab, wenn der Nutzer nicht berechtigt ist", async () => {
    // Member (darf normale Buchungen), aber NICHT Skipper/Admin/Vorstrecker.
    mockedAdvancer.mockResolvedValue({ ok: false, message: "egal" });
    mockedAdminClient.mockReturnValue(makeSupabase({ trancheBelongs: true }) as never);

    const res = await createExpense({ status: "idle" }, expenseFormData({ tranche_id: TRANCHE_ID }));

    expect(res.status).toBe("error");
    if (res.status === "error") expect(res.message).toContain("Anzahlungstranche");
    // Der Rollen-Check muss tatsächlich für diesen Törn gelaufen sein.
    expect(mockedAdvancer).toHaveBeenCalledWith(TRIP_ID);
  });

  it("ruft den Tranche-Rollen-Check NICHT auf, wenn keine Tranche zugeordnet ist", async () => {
    // Normale Bordkasse-Buchung eines Crewmitglieds — der Advancer-Guard darf
    // sie nicht behindern. Wir lassen sie bewusst erst am Cross-Trip-Check
    // (leere Personenliste) enden, ohne den Insert-Pfad zu mocken.
    mockedAdvancer.mockResolvedValue({ ok: false, message: "egal" });
    mockedAdminClient.mockReturnValue(makeSupabase({ foundPersonIds: [] }) as never);

    const res = await createExpense({ status: "idle" }, expenseFormData());

    expect(res.status).toBe("error");
    if (res.status === "error") expect(res.message).not.toContain("Anzahlungstranche");
    expect(mockedAdvancer).not.toHaveBeenCalled();
  });
});

describe("createExpense — Datum außerhalb des Törns", () => {
  beforeEach(() => {
    mockedPerson.mockReset();
    mockedRequireMember.mockReset();
    mockedAdvancer.mockReset();
    mockedAdminClient.mockReset();
    mockedPerson.mockResolvedValue({ id: PERSON_ID, display_name: "Crew", email: "c@x.de" } as never);
    mockedRequireMember.mockResolvedValue({ ok: true, personId: PERSON_ID });
    mockedAdminClient.mockReturnValue(makeSupabase({ foundPersonIds: [] }) as never);
  });

  it("weist „An Bord“ mit Vor-Törn-Datum ab (sonst bliebe die Ausgabe unallokiert)", async () => {
    const res = await createExpense(
      { status: "idle" },
      expenseFormData({ split_type: "on_board", date: "2026-05-01" }),
    );
    expect(res.status).toBe("error");
    if (res.status === "error") {
      expect(res.field).toBe("date");
      expect(res.message).toContain("niemand an Bord");
    }
  });

  it('formuliert die Ablehnung bei „Andere Reise" segelneutral („Anwesend"/Reisezeitraum)', async () => {
    mockedAdminClient.mockReturnValue(
      makeSupabase({
        foundPersonIds: [],
        tripDates: { start_date: "2026-06-06", end_date: "2026-06-13", trip_type: "other" },
      }) as never,
    );
    const res = await createExpense(
      { status: "idle" },
      expenseFormData({ split_type: "on_board", date: "2026-05-01" }),
    );
    expect(res.status).toBe("error");
    if (res.status === "error") {
      expect(res.message).toContain("niemand anwesend");
      expect(res.message).toContain("Anwesend");
      expect(res.message).toContain("Reisezeitraum");
      expect(res.message).not.toContain("an Bord");
    }
  });

  it("weist „An Bord“ mit Nach-Törn-Datum ebenso ab", async () => {
    const res = await createExpense(
      { status: "idle" },
      expenseFormData({ split_type: "on_board", date: "2026-07-01" }),
    );
    expect(res.status).toBe("error");
    if (res.status === "error") expect(res.field).toBe("date");
  });

  it("mit Rate zählt nur, wer in der Anzahlung ist (0068)", async () => {
    mockedAdvancer.mockResolvedValue({ ok: false, message: "egal" });
    mockedAdminClient.mockReturnValue(
      makeSupabase({
        memberWindows: [
          { person_id: PERSON_ID, on_board_from: null, on_board_to: null, in_prepayment: false },
        ],
      }) as never,
    );
    const form = { split_type: "on_board", date: "2026-06-07" };
    const withRate = await createExpense({ status: "idle" }, expenseFormData({ ...form, tranche_id: TRANCHE_ID }));
    expect(withRate).toMatchObject({ status: "error", field: "date" });
    const without = await createExpense({ status: "idle" }, expenseFormData(form));
    expect((without as { field?: string } | undefined)?.field).not.toBe("date");
  });

  it("weist „An Bord“ mit In-Törn-Datum ab, wenn an dem Tag niemand an Bord ist (Fund C-1)", async () => {
    // Datum liegt im Törnzeitraum (06.–13.06.), aber die ganze Crew kommt erst
    // ab dem 09.06. an Bord → am 07.06. ist niemand da → Ausgabe bliebe
    // unallokiert (Bilanz-Summe ≠ 0). Muss abgelehnt werden.
    mockedAdminClient.mockReturnValue(
      makeSupabase({
        memberWindows: [{ person_id: PERSON_ID, on_board_from: "2026-06-09", on_board_to: "2026-06-13" }],
      }) as never,
    );
    const res = await createExpense(
      { status: "idle" },
      expenseFormData({ split_type: "on_board", date: "2026-06-07" }),
    );
    expect(res.status).toBe("error");
    if (res.status === "error") {
      expect(res.field).toBe("date");
      expect(res.message).toContain("niemand an Bord");
    }
  });

  it("lässt „An Bord“ mit Datum im Törnzeitraum und Anwesenden durch den Datums-Guard", async () => {
    // Endet bewusst erst am Cross-Trip-Check (leere Personenliste) —
    // der Datums-Guard selbst darf nicht anschlagen.
    const res = await createExpense(
      { status: "idle" },
      expenseFormData({ split_type: "on_board", date: "2026-06-07" }),
    );
    expect(res.status).toBe("error");
    if (res.status === "error") expect(res.field).not.toBe("date");
  });

  it("erlaubt datumsunabhängige Aufteilungen vor dem Törn (Anzahlung, Versicherung)", async () => {
    // Gleichmäßig mit Vor-Törn-Datum passiert den Datums-Guard und endet
    // erst am Cross-Trip-Check — kein Datums-Feldfehler.
    const res = await createExpense(
      { status: "idle" },
      expenseFormData({ split_type: "equal", date: "2026-05-01" }),
    );
    expect(res.status).toBe("error");
    if (res.status === "error") {
      expect(res.field).not.toBe("date");
      expect(res.message).toContain("gehört nicht zu diesem Törn");
    }
  });
});

describe("replayPendingTransaction — dieselben Guards wie createExpense (Fund S-1)", () => {
  beforeEach(() => {
    mockedPerson.mockReset();
    mockedRequireMember.mockReset();
    mockedAdminClient.mockReset();
    mockedPerson.mockResolvedValue({ id: PERSON_ID, display_name: "Crew", email: "c@x.de" } as never);
    mockedRequireMember.mockResolvedValue({ ok: true, personId: PERSON_ID });
  });

  it("weist eine Replay-Ausgabe mit trip-fremdem paid_by ab (Cross-Trip-Schutz)", async () => {
    // foundPersonIds leer → personsBelongToTrip schlägt fehl. Vor dem Fix lief
    // der Replay-Pfad ganz ohne diese Prüfung und hätte die fremde Person
    // in die Bilanz geschrieben.
    mockedAdminClient.mockReturnValue(makeSupabase({ foundPersonIds: [] }) as never);
    const res = await replayPendingTransaction("expense", {
      trip_id: TRIP_ID,
      date: "2026-06-07",
      description: "Offline-Ausgabe",
      paid_by: PERSON_ID,
      amount: "360,00",
      split_type: "equal",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toContain("gehört nicht zu diesem Törn");
  });

  it('weist eine Replay-„An Bord"-Ausgabe außerhalb des Törnzeitraums ab', async () => {
    mockedAdminClient.mockReturnValue(makeSupabase({ foundPersonIds: [PERSON_ID] }) as never);
    const res = await replayPendingTransaction("expense", {
      trip_id: TRIP_ID,
      date: "2026-05-01",
      description: "Offline vor Törn",
      paid_by: PERSON_ID,
      amount: "360,00",
      split_type: "on_board",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toContain("niemand an Bord");
  });
});

describe("replayPendingTransaction — participant_ids normalisieren (Fund 1, PR 5)", () => {
  beforeEach(() => {
    mockedPerson.mockReset();
    mockedRequireMember.mockReset();
    mockedAdminClient.mockReset();
    mockedPerson.mockResolvedValue({ id: PERSON_ID, display_name: "Crew", email: "c@x.de" } as never);
    mockedRequireMember.mockResolvedValue({ ok: true, personId: PERSON_ID });
  });

  it("akzeptiert einen einzelnen String statt eines Arrays (Outbox-Sonderfall)", async () => {
    // Ein direkt aus dem gespeicherten Outbox-Objekt gelesener Einzelwert kann
    // ein blanker String sein statt eines Arrays (anders als
    // `FormData.getAll`, das IMMER ein Array liefert). Vor dem Fix wurde
    // `participant_ids` roh gecastet — ein String scheitert an
    // `z.array(Uuid)` (kein Array) und der Replay bliebe für immer in der
    // Outbox hängen, obwohl die Eingabe eigentlich gültig ist.
    mockedAdminClient.mockReturnValue(makeReplaySuccessSupabase({ personIds: [PERSON_ID] }) as never);
    const res = await replayPendingTransaction("expense", {
      trip_id: TRIP_ID,
      date: "2026-06-07",
      description: "Offline Individuell",
      paid_by: PERSON_ID,
      amount: "12,00",
      split_type: "individual",
      participant_ids: PERSON_ID, // bewusst EIN String, kein Array
    });
    expect(res.ok).toBe(true);
  });
});

describe('replayPendingTransaction — leerer Empfänger bleibt leer (Fund 3, PR 5)', () => {
  beforeEach(() => {
    mockedPerson.mockReset();
    mockedRequireSkipperOrAdmin.mockReset();
    mockedAdminClient.mockReset();
    mockedPerson.mockResolvedValue({ id: PERSON_ID, display_name: "Skipper", email: "s@x.de" } as never);
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: true, personId: PERSON_ID });
  });

  it('macht aus einem NICHT ausgewählten Empfänger ("") NICHT "An Alle"', async () => {
    // NUR das explizite Literal "ALL" darf zu credit_to=null ("An Alle")
    // werden. Vor dem Fix wandelte der Replay-Pfad auch einen leeren String
    // (nichts ausgewählt) in null um — eine vergessene Empfänger-Auswahl hätte
    // dadurch stillschweigend eine "An Alle"-Gutschrift erzeugt, statt an der
    // Validierung abgewiesen zu werden (siehe createCredit/updateCredit, die
    // NUR "ALL" umwandeln).
    mockedAdminClient.mockReturnValue(makeReplaySuccessSupabase({ personIds: [PERSON_ID], memberCount: 2 }) as never);
    const res = await replayPendingTransaction("credit", {
      trip_id: TRIP_ID,
      date: "2026-06-07",
      description: "",
      amount: "10,00",
      credit_from: PERSON_ID,
      credit_to: "", // nichts ausgewählt
    });
    expect(res.ok).toBe(false);
  });
});

describe("updateCredit — Skipper/Admin-only, kein Ersteller-Recht (Fund 3)", () => {
  const CREDIT_FROM = "aaaaaaaa-0000-4000-8000-000000000004";
  const CREDIT_TO = "aaaaaaaa-0000-4000-8000-000000000005";
  const TX_ID = "aaaaaaaa-0000-4000-8000-00000000000e";
  const OTHER_TRANCHE_ID = "aaaaaaaa-0000-4000-8000-000000000006";

  /**
   * Supabase-Mock für updateCredit: `transactions` liefert beim ersten
   * .maybeSingle()-Aufruf `existing`, beim späteren .update() wird das
   * Payload eingefangen (`getCapturedUpdate`). `prepayment_tranches` und
   * `trip_members` bedienen trancheBelongsToTrip/personsBelongToTrip.
   */
  function makeUpdateCreditSupabase(opts: {
    existing: Record<string, unknown> | null;
    trancheBelongs?: boolean;
    memberIds?: string[];
  }) {
    const { existing, trancheBelongs = true, memberIds = [CREDIT_FROM, CREDIT_TO] } = opts;
    let capturedUpdate: Record<string, unknown> | null = null;
    const make = (table: string) => {
      const b: Record<string, unknown> = {};
      const self = () => b;
      // Nur die tatsächlich selektierten Spalten zurückgeben — sonst bliebe
      // ein Test grün, obwohl `.select(...)` eine benötigte Spalte (z. B.
      // item_id) gar nicht lädt (Grill-Fund).
      let selectedCols: string[] | null = null;
      b.select = (cols?: string) => {
        if (typeof cols === "string") selectedCols = cols.split(",").map((c) => c.trim());
        return b;
      };
      b.eq = self;
      b.in = self;
      b.insert = () => Promise.resolve({ error: null }); // logAudit
      b.update = (payload: Record<string, unknown>) => {
        capturedUpdate = payload;
        return b;
      };
      b.maybeSingle = () => {
        if (table === "transactions") {
          if (!existing || !selectedCols) return Promise.resolve({ data: existing });
          const cols = selectedCols;
          return Promise.resolve({
            data: Object.fromEntries(Object.entries(existing).filter(([k]) => cols.includes(k))),
          });
        }
        if (table === "prepayment_tranches") {
          return Promise.resolve({ data: trancheBelongs ? { id: OTHER_TRANCHE_ID } : null });
        }
        return Promise.resolve({ data: null });
      };
      b.then = (onFulfilled: (v: unknown) => unknown) => {
        let value: unknown = { error: null };
        if (table === "trip_members") {
          value = { data: memberIds.map((person_id) => ({ person_id })), count: memberIds.length };
        }
        return Promise.resolve(value).then(onFulfilled);
      };
      return b;
    };
    return {
      supabase: {
        from: (table: string) => make(table),
        rpc: () => Promise.resolve({ error: null }), // markPostSettlementChange
      },
      getCapturedUpdate: () => capturedUpdate,
    };
  }

  function creditFormData(extra: Record<string, string> = {}): FormData {
    const fd = new FormData();
    fd.set("transaction_id", TX_ID);
    fd.set("trip_id", TRIP_ID);
    fd.set("date", "2026-06-07");
    fd.set("description", "Anzahlung");
    fd.set("amount", "150,00");
    fd.set("credit_from", CREDIT_FROM);
    fd.set("credit_to", CREDIT_TO);
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    return fd;
  }

  beforeEach(() => {
    mockedPerson.mockReset();
    mockedRequireSkipperOrAdmin.mockReset();
    mockedAdvancer.mockReset();
    mockedAdminClient.mockReset();
    mockedPerson.mockResolvedValue({ id: CREDIT_FROM, display_name: "Crew" } as never);
  });

  it("weist den Ersteller einer Gutschrift ab, der nicht Skipper/Admin ist (submitSelfPayment-Missbrauch)", async () => {
    // Genau das Szenario aus Fund 3: die Person hat die Gutschrift selbst
    // erstellt (z. B. per submitSelfPayment) und versucht, sie nachträglich
    // per updateCredit zu ändern — ohne Skipper/Admin zu sein.
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: false, message: "nein" });
    const { supabase } = makeUpdateCreditSupabase({
      existing: {
        created_by: CREDIT_FROM,
        type: "credit",
        trip_id: TRIP_ID,
        deleted_at: null,
        amount: 100,
        credit_from: CREDIT_FROM,
        credit_to: CREDIT_TO,
        tranche_id: null,
      },
    });
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await updateCredit({ status: "idle" }, creditFormData());

    expect(res.status).toBe("error");
    if (res.status === "error") {
      expect(res.message).toContain("Nur Skipper oder Admin");
    }
    // requireSkipperOrAdmin ist der EINZIGE Guard — kein Ersteller-Vorrang mehr.
    expect(mockedRequireSkipperOrAdmin).toHaveBeenCalledWith(TRIP_ID);
  });

  it("lässt tranche_id unverändert, wenn tranche_field_present fehlt (Feld nicht gerendert)", async () => {
    // Existing ist bereits einer Tranche zugeordnet. Ohne den Marker darf
    // ein (ggf. leeres) tranche_id-Feld im Formular die Zuordnung NICHT
    // stillschweigend lösen — sonst rutscht die Anzahlung ungewollt aus dem
    // Pool in die Bordkasse (das Kern-Szenario aus Fund 3d).
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: true, personId: CREDIT_FROM });
    const { supabase, getCapturedUpdate } = makeUpdateCreditSupabase({
      existing: {
        created_by: CREDIT_FROM,
        type: "credit",
        trip_id: TRIP_ID,
        deleted_at: null,
        amount: 150,
        credit_from: CREDIT_FROM,
        credit_to: CREDIT_TO,
        tranche_id: OTHER_TRANCHE_ID,
      },
    });
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await updateCredit({ status: "idle" }, creditFormData());

    // redirect() ist im Test ein No-Op-Mock (wirft nicht wie in echtem
    // Next.js) — die Funktion läuft danach ohne Return durch, res ist also
    // undefined. Entscheidend ist: KEIN Fehler, und das Update-Payload zeigt
    // die unveränderte (nicht genullte) Tranche.
    expect((res as { status?: string } | undefined)?.status).not.toBe("error");
    expect(mockedAdvancer).not.toHaveBeenCalled();
    expect(getCapturedUpdate()?.tranche_id).toBe(OTHER_TRANCHE_ID);
  });

  it("lehnt „An Alle“ mit Rate ab (ließe sich keiner Person zuordnen)", async () => {
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: true, personId: CREDIT_FROM });
    const { supabase, getCapturedUpdate } = makeUpdateCreditSupabase({
      existing: {
        created_by: CREDIT_FROM, type: "credit", trip_id: TRIP_ID, deleted_at: null, amount: 150,
        credit_from: CREDIT_FROM, credit_to: CREDIT_TO, tranche_id: OTHER_TRANCHE_ID,
      },
    });
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await updateCredit({ status: "idle" }, creditFormData({ credit_to: "ALL" }));

    expect(res).toMatchObject({ status: "error", field: "credit_to" });
    expect((res as { message: string }).message).toContain("einzelne Person");
    expect(getCapturedUpdate()).toBeFalsy();
  });

  it("lehnt eine Tranchen-Änderung ab, wenn der Editor die Tranchen-Rolle nicht hat", async () => {
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: true, personId: CREDIT_FROM });
    mockedAdvancer.mockResolvedValue({ ok: false, message: "nein" });
    const { supabase } = makeUpdateCreditSupabase({
      existing: {
        created_by: CREDIT_FROM,
        type: "credit",
        trip_id: TRIP_ID,
        deleted_at: null,
        amount: 150,
        credit_from: CREDIT_FROM,
        credit_to: CREDIT_TO,
        tranche_id: null,
      },
    });
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await updateCredit(
      { status: "idle" },
      creditFormData({ tranche_field_present: "1", tranche_id: OTHER_TRANCHE_ID }),
    );

    expect(res.status).toBe("error");
    if (res.status === "error") {
      expect(res.message).toContain("Anzahlungstranche");
    }
    expect(mockedAdvancer).toHaveBeenCalledWith(TRIP_ID);
  });

  it("setzt confirmed_at zurück, wenn eine tranche-getaggte Gutschrift materiell geändert wird", async () => {
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: true, personId: CREDIT_FROM });
    const { supabase, getCapturedUpdate } = makeUpdateCreditSupabase({
      existing: {
        created_by: CREDIT_FROM,
        type: "credit",
        trip_id: TRIP_ID,
        deleted_at: null,
        amount: 100, // Formular schickt 150 → Betrag ändert sich materiell
        credit_from: CREDIT_FROM,
        credit_to: CREDIT_TO,
        tranche_id: OTHER_TRANCHE_ID,
      },
    });
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await updateCredit({ status: "idle" }, creditFormData({ amount: "150,00" }));

    expect((res as { status?: string } | undefined)?.status).not.toBe("error");
    expect(getCapturedUpdate()?.confirmed_at).toBeNull();
  });

  it("lässt confirmed_at unangetastet, wenn sich an einer tranche-getaggten Gutschrift nichts ändert", async () => {
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: true, personId: CREDIT_FROM });
    const { supabase, getCapturedUpdate } = makeUpdateCreditSupabase({
      existing: {
        created_by: CREDIT_FROM,
        type: "credit",
        trip_id: TRIP_ID,
        deleted_at: null,
        amount: 150, // identisch zum Formular → keine Bilanz-Änderung
        credit_from: CREDIT_FROM,
        credit_to: CREDIT_TO,
        tranche_id: OTHER_TRANCHE_ID,
      },
    });
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await updateCredit({ status: "idle" }, creditFormData({ description: "Umbenannt" }));

    expect((res as { status?: string } | undefined)?.status).not.toBe("error");
    expect(getCapturedUpdate()).not.toHaveProperty("confirmed_at");
  });

  // Reise-Posten (Migration 0058): eine Gutschrift mit item_id ist wie eine
  // Tranchen-Gutschrift eine vom Empfänger BESTÄTIGTE Zahlung — ändert sie
  // sich materiell, muss die Bestätigung fallen. Gleichzeitig darf das
  // Speichern die Posten-Zuordnung nicht anfassen (das Posten-Feld kommt
  // erst mit PR4; ein `item_id: null` im Update würde sie still lösen).
  it("setzt confirmed_at zurück, wenn eine posten-getaggte Gutschrift materiell geändert wird (0058)", async () => {
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: true, personId: CREDIT_FROM });
    const { supabase, getCapturedUpdate } = makeUpdateCreditSupabase({
      existing: {
        created_by: CREDIT_FROM,
        type: "credit",
        trip_id: TRIP_ID,
        deleted_at: null,
        amount: 100, // Formular schickt 150 → Betrag ändert sich materiell
        credit_from: CREDIT_FROM,
        credit_to: CREDIT_TO,
        tranche_id: null,
        item_id: "aaaaaaaa-0000-4000-8000-0000000000d1",
      },
    });
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await updateCredit({ status: "idle" }, creditFormData({ amount: "150,00" }));

    expect((res as { status?: string } | undefined)?.status).not.toBe("error");
    expect(getCapturedUpdate()?.confirmed_at).toBeNull();
    expect(getCapturedUpdate()).not.toHaveProperty("item_id");
  });
});

describe("deleteTransaction — nur Ersteller/Skipper/Admin (Fund S-2)", () => {
  const OTHER_CREATOR = "aaaaaaaa-0000-4000-8000-00000000000c";
  function makeDeleteSupabase(existing: Record<string, unknown> | null) {
    const make = () => {
      const b: Record<string, unknown> = {};
      const self = () => b;
      b.select = self;
      b.eq = self;
      b.update = self;
      b.maybeSingle = () => Promise.resolve({ data: existing });
      return b;
    };
    return { from: () => make() };
  }

  beforeEach(() => {
    mockedRequireMember.mockReset();
    mockedRequireSkipperOrAdmin.mockReset();
    mockedIsAdmin.mockReset();
    mockedAdminClient.mockReset();
    mockedRequireMember.mockResolvedValue({ ok: true, personId: PERSON_ID });
    mockedAdminClient.mockReturnValue(
      makeDeleteSupabase({ category_id: null, trip_id: TRIP_ID, created_by: OTHER_CREATOR }) as never,
    );
  });

  it("verweigert das Löschen für ein einfaches Mitglied, das weder Ersteller noch Skipper/Admin ist", async () => {
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: false, message: "nein" });
    mockedIsAdmin.mockResolvedValue(false);
    const res = await deleteTransaction("aaaaaaaa-0000-4000-8000-00000000000d", TRIP_ID);
    // Vor dem Fix reichte bloße Mitgliedschaft → Löschen fremder Buchungen möglich.
    expect(res.ok).toBe(false);
  });
});

describe("deleteTransaction — Gutschriften nur Skipper/Admin, OHNE Ersteller-Ausnahme (Fund D, PR 9b)", () => {
  // Analog zu updateCredit (siehe dortiger Fund-3-Kommentar): der bloße
  // Ersteller einer Gutschrift — z. B. ein Crewmitglied über
  // submitSelfPayment, created_by = es selbst — darf seine eigene, ggf.
  // schon vom Vorstrecker bestätigte Anzahlungsmeldung nicht selbst löschen.
  // Vor dem Fix griff hier ungefiltert `canEditTransaction`, dessen
  // Ersteller-Zweig für AUSGABEN gedacht ist.
  const CREDIT_CREATOR = "aaaaaaaa-0000-4000-8000-000000000016";
  function makeDeleteSupabase(existing: Record<string, unknown> | null) {
    const make = () => {
      const b: Record<string, unknown> = {};
      const self = () => b;
      b.select = self;
      b.eq = self;
      b.update = self;
      b.insert = () => Promise.resolve({ error: null }); // logAudit
      b.maybeSingle = () => Promise.resolve({ data: existing });
      b.then = (onFulfilled: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(onFulfilled);
      return b;
    };
    return { from: () => make(), rpc: () => Promise.resolve({ error: null }) };
  }

  beforeEach(() => {
    mockedRequireMember.mockReset();
    mockedRequireSkipperOrAdmin.mockReset();
    mockedIsAdmin.mockReset();
    mockedAdminClient.mockReset();
    // Der Löschende IST der Ersteller der Gutschrift (Mitglied, kein Skipper).
    mockedRequireMember.mockResolvedValue({ ok: true, personId: CREDIT_CREATOR });
  });

  it("verweigert dem bloßen Ersteller das Löschen einer eigenen Gutschrift", async () => {
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: false, message: "nein" });
    mockedIsAdmin.mockResolvedValue(false);
    mockedAdminClient.mockReturnValue(
      makeDeleteSupabase({
        category_id: null,
        trip_id: TRIP_ID,
        created_by: CREDIT_CREATOR,
        type: "credit",
      }) as never,
    );

    const res = await deleteTransaction("aaaaaaaa-0000-4000-8000-000000000017", TRIP_ID);

    // Vor dem Fix: canEditTransaction erkennt createdBy === currentPersonId
    // und erlaubt das Löschen — GENAU das soll bei Gutschriften nicht mehr gehen.
    expect(res.ok).toBe(false);
  });

  it("erlaubt Skipper/Admin weiterhin das Löschen einer Gutschrift", async () => {
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: true, personId: CREDIT_CREATOR });
    mockedAdminClient.mockReturnValue(
      makeDeleteSupabase({
        category_id: null,
        trip_id: TRIP_ID,
        created_by: CREDIT_CREATOR,
        type: "credit",
      }) as never,
    );

    const res = await deleteTransaction("aaaaaaaa-0000-4000-8000-000000000018", TRIP_ID);
    expect(res.ok).toBe(true);
  });

  it("lässt Ausgaben (type=expense) unverändert über den Ersteller-Pfad löschbar", async () => {
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: false, message: "nein" });
    mockedIsAdmin.mockResolvedValue(false);
    mockedAdminClient.mockReturnValue(
      makeDeleteSupabase({
        category_id: null,
        trip_id: TRIP_ID,
        created_by: CREDIT_CREATOR,
        type: "expense",
      }) as never,
    );

    const res = await deleteTransaction("aaaaaaaa-0000-4000-8000-000000000019", TRIP_ID);
    expect(res.ok).toBe(true);
  });

  it("PR5: gelöschte Posten-Gutschrift räumt den item_crew_3d-Log der Person für DIESEN Posten", async () => {
    const { createFakeSupabase } = await import("./helpers/fake-supabase");
    const TX = "aaaaaaaa-0000-4000-8000-00000000001a";
    const ITEM = "aaaaaaaa-0000-4000-8000-0000000000d1";
    const OTHER_ITEM = "aaaaaaaa-0000-4000-8000-0000000000d2";
    const PAYER = "aaaaaaaa-0000-4000-8000-00000000001b";
    const fake = createFakeSupabase({
      transactions: [
        { id: TX, trip_id: TRIP_ID, type: "credit", item_id: ITEM, credit_from: PAYER, credit_to: CREDIT_CREATOR, category_id: null, created_by: CREDIT_CREATOR, deleted_at: null },
      ],
      prepayment_item_reminder_log: [
        { trip_id: TRIP_ID, item_id: ITEM, person_id: PAYER, reminder_type: "item_crew_3d" },
        { trip_id: TRIP_ID, item_id: ITEM, person_id: CREDIT_CREATOR, reminder_type: "item_payee_3d" },
        { trip_id: TRIP_ID, item_id: OTHER_ITEM, person_id: PAYER, reminder_type: "item_crew_3d" },
      ],
      audit_log: [],
    });
    fake.onRpc("mark_post_settlement_change", () => ({ data: null }));
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: true, personId: CREDIT_CREATOR });
    mockedAdminClient.mockReturnValue(fake.client as never);

    const res = await deleteTransaction(TX, TRIP_ID);
    expect(res.ok).toBe(true);
    const left = fake.rows("prepayment_item_reminder_log").map((r) => `${r.item_id}:${r.person_id}:${r.reminder_type}`).sort();
    expect(left).toEqual([`${ITEM}:${CREDIT_CREATOR}:item_payee_3d`, `${OTHER_ITEM}:${PAYER}:item_crew_3d`].sort());
  });
});

describe("canEditTransaction — Ersteller-Recht erlischt bei Trip-Austritt (Fund 12)", () => {
  /**
   * Tabellensensitiver Mock: `transactions` liefert die Buchung, `trip_members`
   * bedient sowohl den `deleteTransaction`-eigenen `requireMember`-Ersatz
   * (hier bereits über `mockedRequireMember` erledigt) als auch die NEUE
   * Mitgliedschafts-Prüfung des Ersteller-Zweigs in `canEditTransaction`.
   * `rpc` bedient `markPostSettlementChange`.
   */
  function makeCanEditSupabase(opts: {
    existing: Record<string, unknown>;
    creatorIsMember: boolean;
  }) {
    const { existing, creatorIsMember } = opts;
    const make = (table: string) => {
      const b: Record<string, unknown> = {};
      const self = () => b;
      b.select = self;
      b.eq = self;
      b.in = self;
      b.update = self;
      b.insert = () => Promise.resolve({ error: null }); // logAudit
      b.maybeSingle = () => {
        if (table === "transactions") return Promise.resolve({ data: existing });
        if (table === "trip_members") return Promise.resolve({ data: creatorIsMember ? { person_id: existing.created_by } : null });
        return Promise.resolve({ data: null });
      };
      b.then = (onFulfilled: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(onFulfilled);
      return b;
    };
    return { from: (table: string) => make(table), rpc: () => Promise.resolve({ error: null }) };
  }

  const CREATOR_ID = "aaaaaaaa-0000-4000-8000-00000000000f";

  beforeEach(() => {
    mockedRequireMember.mockReset();
    mockedRequireSkipperOrAdmin.mockReset();
    mockedIsAdmin.mockReset();
    mockedAdminClient.mockReset();
    // Löschender ist der Ersteller selbst (requireMember bezieht sich auf ihn).
    mockedRequireMember.mockResolvedValue({ ok: true, personId: CREATOR_ID });
    // Weder Skipper/Admin noch globaler Admin — der Test prüft ausschließlich
    // den Ersteller-Zweig von canEditTransaction.
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: false, message: "nein" });
    mockedIsAdmin.mockResolvedValue(false);
  });

  it("erlaubt dem Ersteller weiterhin das Löschen, solange er noch Mitglied ist", async () => {
    mockedAdminClient.mockReturnValue(
      makeCanEditSupabase({
        existing: { category_id: null, trip_id: TRIP_ID, created_by: CREATOR_ID },
        creatorIsMember: true,
      }) as never,
    );
    const res = await deleteTransaction("aaaaaaaa-0000-4000-8000-000000000010", TRIP_ID);
    expect(res.ok).toBe(true);
  });

  it("verweigert dem Ersteller das Löschen, sobald er kein Mitglied des Törns mehr ist", async () => {
    // Vor dem Fix reichte `createdBy === currentPersonId` allein — ein
    // entferntes Ex-Mitglied hätte seine alten Buchungen weiterhin löschen
    // können.
    mockedAdminClient.mockReturnValue(
      makeCanEditSupabase({
        existing: { category_id: null, trip_id: TRIP_ID, created_by: CREATOR_ID },
        creatorIsMember: false,
      }) as never,
    );
    const res = await deleteTransaction("aaaaaaaa-0000-4000-8000-000000000011", TRIP_ID);
    expect(res.ok).toBe(false);
  });
});

describe("deleteTransaction — globaler Admin ohne Trip-Mitgliedschaft (Fund 43)", () => {
  function makeDeleteSupabaseForAdmin(existing: Record<string, unknown>) {
    const make = (table: string) => {
      const b: Record<string, unknown> = {};
      const self = () => b;
      b.select = self;
      b.eq = self;
      b.in = self;
      b.update = self;
      b.insert = () => Promise.resolve({ error: null });
      b.maybeSingle = () => {
        if (table === "transactions") return Promise.resolve({ data: existing });
        // Admin ist NICHT Crew — jede trip_members-Mitgliedschaftsabfrage
        // (auch die im Ersteller-Zweig von canEditTransaction) liefert nichts.
        return Promise.resolve({ data: null });
      };
      b.then = (onFulfilled: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(onFulfilled);
      return b;
    };
    return { from: (table: string) => make(table), rpc: () => Promise.resolve({ error: null }) };
  }

  const OTHER_CREATOR = "aaaaaaaa-0000-4000-8000-000000000012";
  const ADMIN_PERSON_ID = "aaaaaaaa-0000-4000-8000-000000000013";

  beforeEach(() => {
    mockedRequireMember.mockReset();
    mockedRequireSkipperOrAdmin.mockReset();
    mockedIsAdmin.mockReset();
    mockedPerson.mockReset();
    mockedAdminClient.mockReset();
    // requireMember schlägt fehl — der Admin ist nicht Crew dieses Törns.
    mockedRequireMember.mockResolvedValue({ ok: false, message: "Du bist nicht Mitglied dieses Törns." });
    mockedIsAdmin.mockResolvedValue(true);
    mockedPerson.mockResolvedValue({ id: ADMIN_PERSON_ID, display_name: "Admin" } as never);
    // canEditTransaction: Admin ist weder Ersteller noch Skipper — greift
    // über den isAdmin()-Fallback am Ende der Funktion.
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: false, message: "nein" });
    mockedAdminClient.mockReturnValue(
      makeDeleteSupabaseForAdmin({ category_id: null, trip_id: TRIP_ID, created_by: OTHER_CREATOR }) as never,
    );
  });

  it("erlaubt einem globalen Admin das Löschen, obwohl er kein Trip-Mitglied ist", async () => {
    // Vor dem Fix sperrte requireMember(tripId) den Admin komplett aus,
    // bevor canEditTransaction (das isAdmin() als Fallback kennt) überhaupt
    // erreicht wurde.
    const res = await deleteTransaction("aaaaaaaa-0000-4000-8000-000000000014", TRIP_ID);
    expect(res.ok).toBe(true);
  });

  it("verweigert das Löschen, wenn weder Mitgliedschaft noch Admin-Status vorliegen", async () => {
    mockedIsAdmin.mockResolvedValue(false);
    const res = await deleteTransaction("aaaaaaaa-0000-4000-8000-000000000015", TRIP_ID);
    expect(res.ok).toBe(false);
  });
});
