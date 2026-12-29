// Regression zu Fund 4 + Fund 6 (Code-Review 2026-08):
// removeMember/setSkipperRole lasen und schrieben ihre trip_members-Zeile
// bisher NUR über `.eq("id", memberId)`, ohne `.eq("trip_id", tripId)` —
// ein Skipper von Törn A konnte damit über eine per RLS lesbare fremde
// trip_members.id (Törn B) dort Mitgliedschaften löschen bzw. is_skipper
// setzen. Da createAdminClient() den Service-Role-Client liefert (RLS
// umgangen), ist die einzige Sicherung, dass der App-Code selbst
// `.eq("trip_id", tripId)` an JEDER Stelle mitführt — genau das prüfen
// diese Tests, indem sie die tatsächlichen Query-Builder-Aufrufe erfassen.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/authz", () => ({
  requireSkipperOrAdmin: vi.fn(),
  isAdmin: vi.fn(),
}));

import { removeMember, setSkipperRole, updateMember } from "@/lib/actions/trip-members";
import { requireSkipperOrAdmin } from "@/lib/auth/authz";
import { createAdminClient } from "@/lib/supabase/admin";

const mockedRequireSkipperOrAdmin = vi.mocked(requireSkipperOrAdmin);
const mockedAdminClient = vi.mocked(createAdminClient);

const TRIP_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const OWNER_ID = "aaaaaaaa-0000-4000-8000-000000000002";
const PERSON_ID = "aaaaaaaa-0000-4000-8000-000000000003";
const MEMBER_ID = "aaaaaaaa-0000-4000-8000-000000000004";

type Call = { table: string; method: string; args: unknown[] };

/**
 * Generischer Supabase-Mock, der jeden Query-Builder-Aufruf (Tabelle,
 * Methode, Argumente) protokolliert — so lässt sich direkt prüfen, ob der
 * Code tatsächlich `.eq("trip_id", tripId)` mitführt, statt nur ein
 * plausibles Endergebnis zu simulieren.
 */
function makeTripMemberSupabase(opts: {
  tripRow?: { skipper_id: string } | null;
  memberRow?: { person_id: string } | null;
  txCount?: number;
  participantCount?: number;
  obligationAmount?: number | null;
  advancerId?: string | null;
  planError?: boolean;
}) {
  const { tripRow = null, memberRow = null, txCount = 0, participantCount = 0, obligationAmount = null, advancerId = null, planError = false } = opts;
  const calls: Call[] = [];
  const make = (table: string) => {
    let counting = false;
    const b: Record<string, unknown> = {};
    const record =
      (method: string) =>
      (...args: unknown[]) => {
        calls.push({ table, method, args });
        return b;
      };
    b.select = (...args: unknown[]) => {
      calls.push({ table, method: "select", args });
      const options = args[1] as { count?: string } | undefined;
      if (options?.count) counting = true;
      return b;
    };
    b.eq = record("eq");
    b.is = record("is");
    b.or = record("or");
    b.update = record("update");
    b.delete = record("delete");
    b.insert = () => Promise.resolve({ error: null }); // logAudit
    b.maybeSingle = () => {
      if (table === "trips") return Promise.resolve({ data: tripRow });
      if (table === "trip_members") return Promise.resolve({ data: memberRow });
      if (table === "prepayment_obligations") {
        return Promise.resolve({
          data: obligationAmount == null ? null : { total_amount: obligationAmount },
        });
      }
      if (table === "prepayment_plan") {
        if (planError) return Promise.resolve({ data: null, error: { message: "boom" } });
        return Promise.resolve({ data: advancerId ? { advancer_person_id: advancerId } : null });
      }
      return Promise.resolve({ data: null });
    };
    b.then = (onFulfilled: (v: unknown) => unknown) => {
      let value: unknown = { error: null };
      if (table === "transactions" && counting) value = { count: txCount };
      if (table === "transaction_participants" && counting) value = { count: participantCount };
      return Promise.resolve(value).then(onFulfilled);
    };
    return b;
  };
  return { supabase: { from: (table: string) => make(table), rpc: () => Promise.resolve({ data: null, error: null }) }, calls };
}

function hasEqCall(calls: Call[], table: string, col: string, val: unknown): boolean {
  return calls.some((c) => c.table === table && c.method === "eq" && c.args[0] === col && c.args[1] === val);
}

describe("removeMember — trip_id-Filter + transaction_participants-Check (Fund 4 + 6)", () => {
  beforeEach(() => {
    mockedRequireSkipperOrAdmin.mockReset();
    mockedAdminClient.mockReset();
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: true, personId: OWNER_ID });
  });

  it("scoped Member-Lookup UND Delete auf trip_id (Fund 4)", async () => {
    const { supabase, calls } = makeTripMemberSupabase({
      tripRow: { skipper_id: OWNER_ID },
      memberRow: { person_id: PERSON_ID },
      txCount: 0,
      participantCount: 0,
    });
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await removeMember(MEMBER_ID, TRIP_ID);

    expect(res.ok).toBe(true);
    // Vor dem Fix gab es KEINEN .eq("trip_id", …)-Aufruf auf trip_members —
    // memberId allein war der (fremde Törns nicht ausschließende) Schlüssel.
    expect(hasEqCall(calls, "trip_members", "trip_id", TRIP_ID)).toBe(true);
    expect(calls.some((c) => c.table === "trip_members" && c.method === "delete")).toBe(true);
  });

  it("lehnt das Entfernen ab, wenn die Person nur über transaction_participants beteiligt ist (Fund 6)", async () => {
    // paid_by/credit_from/credit_to sind alle leer (txCount=0) — die Person
    // ist NUR als individual/per_person-Teilnehmerin an einer Buchung
    // beteiligt. Vor dem Fix griff dieser Blocker nicht, die Person konnte
    // entfernt werden und der Anteil blieb als unallokierter Rest stehen.
    const { supabase } = makeTripMemberSupabase({
      tripRow: { skipper_id: OWNER_ID },
      memberRow: { person_id: PERSON_ID },
      txCount: 0,
      participantCount: 1,
    });
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await removeMember(MEMBER_ID, TRIP_ID);

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toContain("noch Buchungen");
  });

  it("entfernt die Person weiterhin, wenn sie an keiner Buchung mehr beteiligt ist", async () => {
    const { supabase } = makeTripMemberSupabase({
      tripRow: { skipper_id: OWNER_ID },
      memberRow: { person_id: PERSON_ID },
      txCount: 0,
      participantCount: 0,
    });
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await removeMember(MEMBER_ID, TRIP_ID);
    expect(res.ok).toBe(true);
  });

  it("räumt verwaiste prepayment_obligations der entfernten Person auf, aber keine abgehakten Zahlungen (Fund E, PR 9b)", async () => {
    // personHasBookingTrace deckt nur transactions/transaction_participants
    // ab — ein Anzahlungs-Soll (prepayment_obligations) oder ein altes
    // Schulden-Häkchen (settled_debts, referenziert die Person direkt ohne
    // FK auf trip_members) blieb bisher als Leiche stehen, sobald die Person
    // aus trip_members entfernt wurde.
    const { supabase, calls } = makeTripMemberSupabase({
      tripRow: { skipper_id: OWNER_ID },
      memberRow: { person_id: PERSON_ID },
      txCount: 0,
      participantCount: 0,
    });
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await removeMember(MEMBER_ID, TRIP_ID);

    expect(res.ok).toBe(true);
    expect(
      calls.some((c) => c.table === "prepayment_obligations" && c.method === "delete"),
    ).toBe(true);
    expect(hasEqCall(calls, "prepayment_obligations", "trip_id", TRIP_ID)).toBe(true);
    expect(hasEqCall(calls, "prepayment_obligations", "person_id", PERSON_ID)).toBe(true);
    // 0068: abgehakte Zahlungen sind Geld und werden nie mitgelöscht.
    expect(calls.some((c) => c.table === "settled_debts" && c.method === "delete")).toBe(false);
  });

  it("blockt das Entfernen, solange die Person ein offenes Anzahlungs-Soll hat (Grill-Review-Fix, PR 9b)", async () => {
    // Ein stilles Löschen der Obligation-Zeile ließe Σ obligations <
    // prepayment_plan.total_amount zurück, ohne dass der Vorstrecker gewarnt
    // wird — bei gleichmaessig/zeitanteilig sammelt er dauerhaft zu wenig ein.
    const { supabase, calls } = makeTripMemberSupabase({
      tripRow: { skipper_id: OWNER_ID },
      memberRow: { person_id: PERSON_ID },
      txCount: 0,
      participantCount: 0,
      obligationAmount: 240,
    });
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await removeMember(MEMBER_ID, TRIP_ID);

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toContain("Anzahlungs-Soll");
    expect(calls.some((c) => c.table === "trip_members" && c.method === "delete")).toBe(false);
    expect(
      calls.some((c) => c.table === "prepayment_obligations" && c.method === "delete"),
    ).toBe(false);
  });

  it("entfernt die Person weiterhin, wenn das Anzahlungs-Soll bereits 0 ist", async () => {
    const { supabase } = makeTripMemberSupabase({
      tripRow: { skipper_id: OWNER_ID },
      memberRow: { person_id: PERSON_ID },
      txCount: 0,
      participantCount: 0,
      obligationAmount: 0,
    });
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await removeMember(MEMBER_ID, TRIP_ID);
    expect(res.ok).toBe(true);
  });
});

describe("removeMember — Vorstrecker der Anzahlung (Slice 7)", () => {
  beforeEach(() => {
    mockedRequireSkipperOrAdmin.mockReset();
    mockedAdminClient.mockReset();
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: true, personId: OWNER_ID });
  });

  it("lehnt das Entfernen des Vorstreckers ab", async () => {
    const { supabase, calls } = makeTripMemberSupabase({
      tripRow: { skipper_id: OWNER_ID },
      memberRow: { person_id: PERSON_ID },
      advancerId: PERSON_ID,
    });
    mockedAdminClient.mockReturnValue(supabase as never);
    const res = await removeMember(MEMBER_ID, TRIP_ID);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toContain("Vorstrecker");
    expect(calls.some((c) => c.table === "trip_members" && c.method === "delete")).toBe(false);
  });

  it("Lesefehler beim Plan-Check: fail-closed, Person bleibt, kein Delete", async () => {
    const { supabase, calls } = makeTripMemberSupabase({
      tripRow: { skipper_id: OWNER_ID },
      memberRow: { person_id: PERSON_ID },
      planError: true,
    });
    mockedAdminClient.mockReturnValue(supabase as never);
    const res = await removeMember(MEMBER_ID, TRIP_ID);
    expect(res.ok).toBe(false);
    expect(calls.some((c) => c.table === "trip_members" && c.method === "delete")).toBe(false);
  });

  it("entfernt ein normales Mitglied weiter, auch wenn ein anderer Vorstrecker eingetragen ist", async () => {
    const { supabase } = makeTripMemberSupabase({
      tripRow: { skipper_id: OWNER_ID },
      memberRow: { person_id: PERSON_ID },
      advancerId: OWNER_ID,
    });
    mockedAdminClient.mockReturnValue(supabase as never);
    expect((await removeMember(MEMBER_ID, TRIP_ID)).ok).toBe(true);
  });
});

describe("setSkipperRole — trip_id-Filter (Fund 4)", () => {
  beforeEach(() => {
    mockedRequireSkipperOrAdmin.mockReset();
    mockedAdminClient.mockReset();
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: true, personId: OWNER_ID });
  });

  it("scoped Member-Lookup UND Update auf trip_id", async () => {
    const { supabase, calls } = makeTripMemberSupabase({
      tripRow: { skipper_id: OWNER_ID },
      memberRow: { person_id: PERSON_ID },
    });
    mockedAdminClient.mockReturnValue(supabase as never);

    await setSkipperRole(MEMBER_ID, TRIP_ID, true);

    // Vor dem Fix konnte über eine fremde trip_members.id (anderer Törn) die
    // Skipper-Rolle dort gesetzt werden — memberId allein war der Schlüssel.
    expect(hasEqCall(calls, "trip_members", "trip_id", TRIP_ID)).toBe(true);
    expect(
      calls.some((c) => c.table === "trip_members" && c.method === "update" && (c.args[0] as { is_skipper?: boolean })?.is_skipper === true),
    ).toBe(true);
  });
});

describe("updateMember — Ghost-Merge lehnt Törn-übergreifende Mitgliedschaft ab (Fund 5)", () => {
  const GHOST_ID = "aaaaaaaa-0000-4000-8000-000000000005";
  const REAL_ID = "aaaaaaaa-0000-4000-8000-000000000006";
  const NEW_EMAIL = "real-person@example.de";

  /**
   * Streng positionelles Skript: jeder Aufruf von `.maybeSingle()` ODER
   * `.then()` (je nachdem, was der reale Code für diese Query nutzt)
   * konsumiert den NÄCHSTEN Eintrag — unabhängig davon, welche der beiden
   * Terminal-Methoden greift. `.insert()` (logAudit) ist immer erfolgreich
   * und verbraucht KEINEN Skript-Slot, da Audit-Schreiben nicht Teil des
   * getesteten Kontrollflusses ist.
   */
  function makeScriptedSupabase(script: Array<{ table: string; response: unknown }>) {
    let idx = 0;
    const consume = (table: string) => {
      const entry = script[idx];
      if (!entry) throw new Error(`Kein Script-Eintrag für Aufruf #${idx + 1} (table=${table})`);
      idx += 1;
      if (entry.table !== table) {
        throw new Error(`Erwartete Tabelle "${entry.table}" an Position ${idx}, bekam "${table}"`);
      }
      return entry.response;
    };
    const make = (table: string) => {
      const b: Record<string, unknown> = {};
      const self = () => b;
      b.select = self;
      b.eq = self;
      b.neq = self;
      b.is = self;
      b.in = self;
      b.ilike = self;
      b.update = self;
      b.upsert = self;
      b.delete = self;
      b.insert = () => Promise.resolve({ error: null });
      b.maybeSingle = () => Promise.resolve(consume(table));
      b.then = (onFulfilled: (v: unknown) => unknown) => Promise.resolve(consume(table)).then(onFulfilled);
      return b;
    };
    return { from: (table: string) => make(table), rpc: () => Promise.resolve({ data: null, error: null }) };
  }

  function updateMemberFormData(): FormData {
    const fd = new FormData();
    fd.set("member_id", MEMBER_ID);
    fd.set("trip_id", TRIP_ID);
    fd.set("email", NEW_EMAIL);
    return fd;
  }

  beforeEach(() => {
    mockedRequireSkipperOrAdmin.mockReset();
    mockedAdminClient.mockReset();
    mockedRequireSkipperOrAdmin.mockResolvedValue({ ok: true, personId: OWNER_ID });
  });

  it("lehnt den Merge ab, wenn der Ghost Mitglied eines anderen Törns ist", async () => {
    // Exakte Aufruf-Reihenfolge in updateMember → mergeGhostIntoExistingPerson
    // für den Zweig "Ghost bekommt eine E-Mail nachgetragen, die schon zu
    // einem ANDEREN Ghost gehört (auto-mergebar), der aber in einem fremden
    // Törn Crew ist":
    const supabase = makeScriptedSupabase([
      // 0. assertTripNotArchived (Sanierungsplan D3) — erster Supabase-
      //    Aufruf direkt nach dem Auth-Guard, vor dem Member-Lookup.
      { table: "trips", response: { data: { archived: false } } },
      // 1. Member-Lookup (Ghost, kein auth_user_id)
      { table: "trip_members", response: { data: { person_id: GHOST_ID, persons: { auth_user_id: null } } } },
      // 2. Slice 3: bisherige E-Mail des Ghosts, VOR dem ersten Write gelesen
      { table: "persons_private", response: { data: null } },
      // 2b. Slice 3: andere Törns des Ghosts (keine) → keine Zuständigkeitsprüfung nötig
      { table: "trip_members", response: { data: [] } },
      // 2c. Slice 3: Törns, deren Inhaber der Ghost ist (keine)
      { table: "trips", response: { data: [] } },
      // 3. trip_members-Felder-Update
      { table: "trip_members", response: { error: null } },
      // 4. persons_private: gehört NEW_EMAIL schon zu einer anderen Person?
      //    Ja — REAL_ID, ebenfalls ein Ghost (auth_user_id null, sonst
      //    würde der Consent-Schutz vorher schon abbrechen).
      {
        table: "persons_private",
        response: { data: { person_id: REAL_ID, persons: { display_name: "Real Person", auth_user_id: null } } },
      },
      // 5. NEUER Pre-Check (Fund 1, PR 3): ist REAL_ID (Zielperson) Crew
      //    eines ANDEREN Törns? Nein — sonst würde schon hier geblockt,
      //    bevor mergeGhostIntoExistingPerson überhaupt läuft.
      { table: "trip_members", response: { count: 0 } },
      // 6. mergeGhostIntoExistingPerson: ist REAL_ID schon Crew DIESES Törns? Nein.
      { table: "trip_members", response: { data: null } },
      // 7. mergeGhostIntoExistingPerson-eigener Pre-Check (Fund 5): ist der
      //    Ghost Crew eines ANDEREN Törns? Ja.
      { table: "trip_members", response: { count: 1 } },
    ]);
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await updateMember({ status: "idle" }, updateMemberFormData());

    expect(res.status).toBe("error");
    if (res.status === "error") {
      expect(res.message).toContain("anderen Törn");
    }
  });

  it("lehnt den Merge ab, wenn die per E-Mail gefundene Zielperson Crew eines anderen Törns ist (Fund 1)", async () => {
    // Anders als der Test oben: hier ist die ZIELPERSON (per E-Mail
    // gefunden, kein auth_user_id → Ghost) bereits Crew eines anderen
    // Törns. Der neue Pre-Check muss VOR mergeGhostIntoExistingPerson
    // greifen — der eigentliche Merge-Helper wird gar nicht mehr erreicht.
    const supabase = makeScriptedSupabase([
      // 0. assertTripNotArchived (Sanierungsplan D3) — erster Supabase-
      //    Aufruf direkt nach dem Auth-Guard, vor dem Member-Lookup.
      { table: "trips", response: { data: { archived: false } } },
      // 1. Member-Lookup (Ghost, kein auth_user_id)
      { table: "trip_members", response: { data: { person_id: GHOST_ID, persons: { auth_user_id: null } } } },
      // 2. Slice 3: bisherige E-Mail des Ghosts, VOR dem ersten Write gelesen
      { table: "persons_private", response: { data: null } },
      // 2b. Slice 3: andere Törns des Ghosts (keine) → keine Zuständigkeitsprüfung nötig
      { table: "trip_members", response: { data: [] } },
      // 2c. Slice 3: Törns, deren Inhaber der Ghost ist (keine)
      { table: "trips", response: { data: [] } },
      // 3. trip_members-Felder-Update
      { table: "trip_members", response: { error: null } },
      // 4. persons_private: NEW_EMAIL gehört REAL_ID, ebenfalls Ghost (kein auth_user_id)
      {
        table: "persons_private",
        response: { data: { person_id: REAL_ID, persons: { display_name: "Real Person", auth_user_id: null } } },
      },
      // 5. NEUER Pre-Check (Fund 1): ist REAL_ID Crew eines ANDEREN Törns? Ja.
      { table: "trip_members", response: { count: 1 } },
    ]);
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await updateMember({ status: "idle" }, updateMemberFormData());

    expect(res.status).toBe("error");
    if (res.status === "error") {
      expect(res.message).toContain("anderen Törn");
      // Kein Anzeigename der fremden Person in der Meldung.
      expect(res.message).not.toContain("Real Person");
    }
  });

  it("erlaubt den Merge weiterhin, wenn die Zielperson nur Crew dieses einen Törns ist", async () => {
    const supabase = makeScriptedSupabase([
      // 0. assertTripNotArchived (Sanierungsplan D3) — erster Supabase-
      //    Aufruf direkt nach dem Auth-Guard, vor dem Member-Lookup.
      { table: "trips", response: { data: { archived: false } } },
      // 1. Member-Lookup (Ghost, kein auth_user_id)
      { table: "trip_members", response: { data: { person_id: GHOST_ID, persons: { auth_user_id: null } } } },
      // 2. Slice 3: bisherige E-Mail des Ghosts, VOR dem ersten Write gelesen
      { table: "persons_private", response: { data: null } },
      // 2b. Slice 3: andere Törns des Ghosts (keine) → keine Zuständigkeitsprüfung nötig
      { table: "trip_members", response: { data: [] } },
      // 2c. Slice 3: Törns, deren Inhaber der Ghost ist (keine)
      { table: "trips", response: { data: [] } },
      // 3. trip_members-Felder-Update
      { table: "trip_members", response: { error: null } },
      // 4. persons_private: NEW_EMAIL gehört REAL_ID, ebenfalls Ghost
      {
        table: "persons_private",
        response: { data: { person_id: REAL_ID, persons: { display_name: "Real Person", auth_user_id: null } } },
      },
      // 5. Pre-Check (Fund 1): REAL_ID NICHT Crew eines anderen Törns.
      { table: "trip_members", response: { count: 0 } },
      // 6. mergeGhostIntoExistingPerson: ist REAL_ID schon Crew DIESES Törns? Nein.
      { table: "trip_members", response: { data: null } },
      // 7. mergeGhostIntoExistingPerson-eigener Pre-Check: Ghost NICHT Crew eines anderen Törns.
      { table: "trip_members", response: { count: 0 } },
      // 7b. PR4a: Ghost als Posten-Empfänger + Posten-Soll des Ghosts (beide leer).
      { table: "prepayment_items", response: { data: [] } },
      { table: "prepayment_item_obligations", response: { data: [] } },
      // 7c. Slice 9: Trinker-Flag-Vorabprüfung (Törnstart, dann beide Personen;
      //     maybeSingle wird beim Aufbau, .in() erst im Promise.all konsumiert).
      //     Gleiche Flags → kein Festschreiben, keine Buchungszählung.
      { table: "trips", response: { data: { start_date: "2026-01-01" } } },
      { table: "persons", response: { data: [] } },
      // 8. transactions.update (paid_by) — vier Aufrufe im Merge-Helper
      { table: "transactions", response: { error: null } },
      { table: "transactions", response: { error: null } },
      { table: "transactions", response: { error: null } },
      { table: "transactions", response: { error: null } },
      // 9. transaction_participants: Ghost-Teilnahmen (leer)
      { table: "transaction_participants", response: { data: [] } },
      // 10. prepayment_obligations: Ghost-Obligation + real-Obligation (beide leer)
      { table: "prepayment_obligations", response: { data: null } },
      { table: "prepayment_obligations", response: { data: null } },
      // 11. trip_members: Ghost-Membership auf real umhängen
      { table: "trip_members", response: { error: null } },
      // 12. trips: skipper_id-FK
      { table: "trips", response: { error: null } },
      // 13. audit_log: actor_person_id
      { table: "audit_log", response: { error: null } },
      // 14. settled_debts: from/to
      { table: "settled_debts", response: { error: null } },
      { table: "settled_debts", response: { error: null } },
      // 15. settled_debts: settled_by_person_id
      { table: "settled_debts", response: { error: null } },
      // 16. prepayment_plan: advancer_person_id
      { table: "prepayment_plan", response: { error: null } },
      // 16b. trip_payment_details: payer_ids umhängen (hier keine Zeilen)
      { table: "trip_payment_details", response: { data: [], error: null } },
      // 17. persons_private: Ghost löschen
      { table: "persons_private", response: { error: null } },
      // 18. persons: Ghost löschen
      { table: "persons", response: { error: null } },
    ]);
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await updateMember({ status: "idle" }, updateMemberFormData());

    expect(res.status).toBe("ok");
  });

  // Fund 3 (Sanierungsplan PR 9a): bisher verwarf mergeGhostIntoExistingPerson
  // den Rückgabewert JEDES Zwischenschritts (nur der abschließende
  // persons-DELETE prüfte {error}) — ein DB-Fehler mittendrin blieb
  // unbemerkt, die Funktion lief einfach weiter und meldete am Ende
  // fälschlich {ok:true}. Dieser Test lässt den zweiten transactions-Update
  // (credit_from) mit einem Fehler scheitern und erwartet, dass
  // updateMember das SOFORT als Fehler nach oben reicht, statt die
  // restlichen Schritte (deren Script-Einträge hier bewusst fehlen)
  // weiterzumachen.
  it("gibt einen Fehler zurück, wenn ein Zwischenschritt des Merges scheitert (Fund 3)", async () => {
    const supabase = makeScriptedSupabase([
      { table: "trips", response: { data: { archived: false } } },
      { table: "trip_members", response: { data: { person_id: GHOST_ID, persons: { auth_user_id: null } } } },
      // 2. Slice 3: bisherige E-Mail des Ghosts, VOR dem ersten Write gelesen
      { table: "persons_private", response: { data: null } },
      // 2b. Slice 3: andere Törns des Ghosts (keine) → keine Zuständigkeitsprüfung nötig
      { table: "trip_members", response: { data: [] } },
      // 2c. Slice 3: Törns, deren Inhaber der Ghost ist (keine)
      { table: "trips", response: { data: [] } },
      // 3. trip_members-Felder-Update
      { table: "trip_members", response: { error: null } },
      {
        table: "persons_private",
        response: { data: { person_id: REAL_ID, persons: { display_name: "Real Person", auth_user_id: null } } },
      },
      { table: "trip_members", response: { count: 0 } },
      { table: "trip_members", response: { data: null } },
      { table: "trip_members", response: { count: 0 } },
      // 7b. PR4a: Ghost als Posten-Empfänger + Posten-Soll des Ghosts (beide leer).
      { table: "prepayment_items", response: { data: [] } },
      { table: "prepayment_item_obligations", response: { data: [] } },
      // 7c. Slice 9: Trinker-Flag-Vorabprüfung (Törnstart, dann beide Personen;
      //     maybeSingle wird beim Aufbau, .in() erst im Promise.all konsumiert).
      //     Gleiche Flags → kein Festschreiben, keine Buchungszählung.
      { table: "trips", response: { data: { start_date: "2026-01-01" } } },
      { table: "persons", response: { data: [] } },
      // transactions.update(paid_by) — erfolgreich
      { table: "transactions", response: { error: null } },
      // transactions.update(credit_from) — schlägt fehl
      { table: "transactions", response: { error: { message: "connection reset" } } },
      // ABSICHTLICH KEINE weiteren Einträge — der alte Code würde hier
      // weitermachen und mit "Kein Script-Eintrag" abstürzen; der neue Code
      // muss VORHER mit {ok:false} zurückkehren.
    ]);
    mockedAdminClient.mockReturnValue(supabase as never);

    const res = await updateMember({ status: "idle" }, updateMemberFormData());

    expect(res.status).toBe("error");
    if (res.status === "error") {
      // Slice 11: kein Roh-Text der Datenbank im Rückgabewert (Schritt-Name genügt).
      expect(res.message).toContain("Verschmelzung mittendrin fehlgeschlagen");
      expect(res.message).not.toContain("credit_from");
      expect(res.message).not.toContain("connection reset");
    }
  });
});
