/**
 * Verrechnung von Überzahlungen an den Aufrufstellen.
 * Ausgangslage überall: Anteil sank von 750 € auf 500 € (Raten 30/70), Anna hat
 * 225 € auf Rate 1 gezahlt → Rate 1 ist gedeckt, Rate 2 hat 275 € offen.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createFakeSupabase, type Row } from "./helpers/fake-supabase";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Map()) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/read-client", () => ({ readClient: vi.fn() }));
vi.mock("@/lib/auth/authz", () => ({
  requireSkipperOrAdmin: vi.fn(),
  requireMember: vi.fn(),
  requireSkipperAdminOrAdvancer: vi.fn(),
}));
vi.mock("@/lib/auth/get-current-person", () => ({ getCurrentPerson: vi.fn() }));
vi.mock("@/lib/auth/cron-auth", () => ({ verifyCronAuth: vi.fn(() => ({ ok: true })) }));
vi.mock("@/lib/notify/web-push", () => ({ sendPushToPersons: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/email/send", () => ({
  sendMail: vi.fn().mockResolvedValue({ ok: true }),
  sendMails: vi.fn().mockResolvedValue([]),
}));

import { PrepaymentMatrix } from "@/app/trips/[id]/prepayments/matrix";
import { CrewSelfView } from "@/app/trips/[id]/prepayments/crew-self-view";
import { TripVocabProvider } from "@/components/trip-vocab-provider";
import { useSubmitKey } from "@/lib/prepayments/submit-key";
import { recordPayment, submitSelfPayment } from "@/lib/actions/prepayments";
import { sendPrepaymentReminderMail } from "@/lib/email/send-prepayment-reminder";
import { sendMail } from "@/lib/email/send";
import { GET } from "@/app/api/cron/prepayment-reminders/route";
import { buildRateRow } from "@/lib/prepayments/person-rows";
import { netPersonRates } from "@/lib/prepayments/net-rates";
import { requireSkipperAdminOrAdvancer, requireMember } from "@/lib/auth/authz";
import { getCurrentPerson } from "@/lib/auth/get-current-person";
import { createAdminClient } from "@/lib/supabase/admin";
import { readClient } from "@/lib/supabase/read-client";
import { getPrepaymentNavState } from "@/lib/queries/prepayments";

const TRIP = "aaaaaaaa-0000-4000-8000-000000000001";
const ANNA = "aaaaaaaa-0000-4000-8000-000000000002";
const JAN = "aaaaaaaa-0000-4000-8000-000000000003";
const R1 = "aaaaaaaa-0000-4000-8000-000000000011";
const R2 = "aaaaaaaa-0000-4000-8000-000000000012";

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const tranche = (id: string, percent: number, due: string, i: number) => ({
  id, trip_id: TRIP, percent, due_date: due, label: i ? "Endzahlung" : "1. Anzahlung", sort_order: i, wero_request_link: null,
});
const tranches = () => [tranche(R1, 30, inDays(2), 0), tranche(R2, 70, inDays(5), 1)];
const plan = { trip_id: TRIP, split_method: "gleichmaessig", total_amount: 3000, advancer_person_id: JAN, wero_id: null, whatsapp_template: null };
const obligation = { trip_id: TRIP, person_id: ANNA, cabin_type_id: null, total_amount: 500 };

function fake(extra: Record<string, Row[]> = {}) {
  return createFakeSupabase({
    trips: [{ id: TRIP, name: "Ostsee", trip_type: "sailing", skipper_id: JAN, end_date: inDays(30), archived: false }],
    trip_members: [{ trip_id: TRIP, person_id: JAN }, { trip_id: TRIP, person_id: ANNA }],
    persons: [{ id: JAN, display_name: "Jannik" }, { id: ANNA, display_name: "Anna" }],
    persons_private: [{ person_id: ANNA, email: "a@x.test" }],
    prepayment_plan: [plan],
    prepayment_tranches: tranches(),
    prepayment_obligations: [obligation],
    v_prepayment_payments: [{ trip_id: TRIP, tranche_id: R1, person_id: ANNA, paid_amount: 225 }],
    v_prepayment_pending: [],
    transactions: [{
      id: "p1", trip_id: TRIP, type: "credit", tranche_id: R1, credit_from: ANNA, amount: 225,
      confirmed_at: "2026-01-01", deleted_at: null,
    }],
    prepayment_reminder_log: [],
    prepayment_items: [],
    ...extra,
  });
}
const use = (f: ReturnType<typeof fake>) => vi.mocked(createAdminClient).mockReturnValue(f.client as never);

beforeEach(() => {
  vi.mocked(sendMail).mockClear();
  vi.mocked(getCurrentPerson).mockResolvedValue({ id: JAN, display_name: "Jannik" } as never);
  vi.mocked(requireSkipperAdminOrAdvancer).mockResolvedValue({ ok: true, personId: JAN });
});

const view = (el: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(h(TripVocabProvider, { tripType: "sailing", children: el }));
const payments = [{ trip_id: TRIP, tranche_id: R1, person_id: ANNA, paid_amount: 225 }];

describe("Anzeige", () => {
  it("Skipper-Liste: offen ist der verrechnete Betrag", () => {
    const html = view(h(PrepaymentMatrix, {
      tripId: TRIP, tripName: "Ostsee", tripType: "sailing", plan, tranches: tranches(), cabins: [],
      members: [{ id: ANNA, display_name: "Anna", email: "a@x.test" }], obligations: [obligation],
      payments, pending: [], charterPaidByTranche: {}, canEditPlan: true, readOnly: false, lastNotifiedLabel: null,
    } as never));
    expect(html).toContain("offen 275,00");
  });

  it("Crew-Ansicht: Vermerk an beiden Raten, Rest 275 €", () => {
    const html = view(h(CrewSelfView, {
      tripId: TRIP, plan, tranches: tranches(), obligation, payments, pendingByTranche: {},
    } as never));
    expect(html).toContain("inkl. 75,00");
    expect(html).toMatch(/75,00\s€ verrechnet/);
    expect(html).toContain("offen 275,00");
  });

  it("alte Meldung auf Rate 1 sperrt Rate 2 nicht, solange dort etwas ungemeldet ist", () => {
    const rates = netPersonRates(500, tranches(), () => 0, (id) => (id === R1 ? 225 : 0));
    const r2 = rates.get(R2)!;
    expect(r2.pending).toBe(75);
    expect(r2.unreported).toBe(275);
    const row = buildRateRow({ key: R2, label: "", detail: "", overdue: false, ...r2 }, false);
    expect(row.actionable).toBe(true);
    expect(row.status).toBe("open");
  });

  it("die letzte Rate ist der Rest: die geforderten Raten ergeben den Anteil", () => {
    const half = [tranche(R1, 50, inDays(2), 0), tranche(R2, 50, inDays(5), 1)];
    const rates = netPersonRates(428.57, half, (id) => (id === R1 ? 428.57 : 0));
    expect([rates.get(R1)!.open, rates.get(R2)!.open]).toEqual([0, 0]);
    expect(netPersonRates(428.57, half, () => 0).get(R2)!.open).toBe(214.28); // letzte Rate = Rest, Σ = Anteil
  });
});

describe("recordPayment", () => {
  it("350 € auf Rate 2 → 275 € dorthin, 75 € auf die Überlauf-Rate", async () => {
    const f = fake();
    use(f);
    const fd = new FormData();
    for (const [k, v] of Object.entries({ trip_id: TRIP, tranche_id: R2, person_id: ANNA, amount: "350", date: inDays(0), overflow_tranche_id: R1, idempotency_key: "aaaaaaaa-0000-4000-8000-0000000000fe" })) fd.set(k, v);
    vi.mocked(getCurrentPerson).mockResolvedValue({ id: ANNA, display_name: "Anna" } as never);
    await recordPayment({ status: "idle" }, fd);
    expect(f.rows("transactions").slice(1).map((r) => [r.tranche_id, r.amount])).toEqual([[R2, 275], [R1, 75]]);
  });
});

describe("Abrechnung veraltet", () => {
  it("eine erfasste Zahlung setzt den Marker", async () => {
    const f = fake();
    f.onRpc("mark_post_settlement_change", () => ({}));
    use(f);
    const fd = new FormData();
    for (const [k, v] of Object.entries({ trip_id: TRIP, tranche_id: R2, person_id: ANNA, amount: "10", date: inDays(0), idempotency_key: "aaaaaaaa-0000-4000-8000-0000000000fb" })) fd.set(k, v);
    await recordPayment({ status: "idle" }, fd);
    expect(f.rpcCalls.map((c) => c.name)).toContain("mark_post_settlement_change");
  });
});

describe("zweiter Versuch nach abgerissener Antwort", () => {
  const KEY = "aaaaaaaa-0000-4000-8000-0000000000fd";
  const form = (over: Record<string, string> = {}) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries({
      trip_id: TRIP, tranche_id: R2, person_id: ANNA, amount: "350", date: inDays(0),
      overflow_tranche_id: R1, idempotency_key: KEY, ...over,
    })) fd.set(k, v);
    return fd;
  };
  const booked = (f: ReturnType<typeof fake>) => f.rows("transactions").slice(1);

  it("Überlauf-Zahlung wird nicht noch einmal gebucht", async () => {
    const f = fake();
    use(f);
    expect((await recordPayment({ status: "idle" }, form())).status).toBe("ok");
    vi.mocked(sendMail).mockClear();
    expect(await recordPayment({ status: "idle" }, form())).toEqual({ status: "ok", duplicate: true });
    expect(booked(f).map((r) => r.amount)).toEqual([275, 75]);
    // Die Spalte ist UUID — auch der abgeleitete Schlüssel muss eine sein.
    for (const r of booked(f)) expect(String(r.idempotency_key)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("geänderter Betrag wird nicht stillschweigend verschluckt", async () => {
    const f = fake();
    use(f);
    await recordPayment({ status: "idle" }, form());
    const res = await recordPayment({ status: "idle" }, form({ amount: "100" }));
    expect(res.status).toBe("error");
    expect(booked(f)).toHaveLength(2);
  });

  it("scheitert der Insert, bleibt nichts Halbes zurück und der Retry bucht", async () => {
    const f = fake();
    f.failOn({ table: "transactions", action: "insert" });
    use(f);
    expect((await recordPayment({ status: "idle" }, form())).status).toBe("error");
    expect(booked(f)).toHaveLength(0);
    await recordPayment({ status: "idle" }, form());
    expect(booked(f)).toHaveLength(2);
  });

  it("ohne Schlüssel wird nicht gebucht", async () => {
    const f = fake();
    use(f);
    expect((await recordPayment({ status: "idle" }, form({ idempotency_key: "" }))).status).toBe("error");
    expect(booked(f)).toHaveLength(0);
  });

  it("nach Löschen gilt nichts als schon erfasst", async () => {
    const f = fake();
    use(f);
    await recordPayment({ status: "idle" }, form());
    for (const r of booked(f)) r.deleted_at = "2026-01-02";
    const res = await recordPayment({ status: "idle" }, form());
    expect(res).toMatchObject({ status: "error", keyUsed: true });
    expect(res).not.toMatchObject({ duplicate: true });
  });

  it("der Schlüssel überlebt das erneute Öffnen, bis eine Antwort kam oder sich der Stand ändert", () => {
    const probe = (scope: string) => {
      let api!: ReturnType<typeof useSubmitKey>;
      renderToStaticMarkup(h(() => ((api = useSubmitKey(scope)), null)));
      return api;
    };
    const first = probe("plan:a:0");
    expect(probe("plan:a:0").key).toBe(first.key);
    expect(probe("plan:b:0").key).not.toBe(first.key);
    expect(probe("plan:a:100").key).not.toBe(first.key);
    first.done();
    expect(probe("plan:a:0").key).not.toBe(first.key);
  });

  it("Selbstmeldung wird nur einmal angelegt", async () => {
    const f = fake();
    use(f);
    vi.mocked(requireMember).mockResolvedValue({ ok: true, personId: ANNA } as never);
    const fd = () => form({ amount: "275" });
    expect((await submitSelfPayment({ status: "idle" }, fd())).status).toBe("ok");
    expect(await submitSelfPayment({ status: "idle" }, fd())).toEqual({ status: "ok", duplicate: true });
    expect(booked(f)).toHaveLength(1);
  });
});

describe("Erinnerungen", () => {
  it("Mail fordert 275 €, abzüglich bereits Gemeldetem", async () => {
    use(fake());
    await sendPrepaymentReminderMail({ tripId: TRIP, personId: ANNA, isAutomated: false });
    expect(vi.mocked(sendMail).mock.calls[0][0].text).toContain("275,00");

    vi.mocked(sendMail).mockClear();
    use(fake({ v_prepayment_pending: [{ trip_id: TRIP, tranche_id: R1, person_id: ANNA, amount: 100 }] }));
    await sendPrepaymentReminderMail({ tripId: TRIP, personId: ANNA, isAutomated: false });
    expect(vi.mocked(sendMail).mock.calls[0][0].text).toContain("175,00");
  });

  const run = async () => (await GET(new Request("http://x.test") as never)).json();
  const crewJobs = (f: ReturnType<typeof fake>) =>
    f.rows("prepayment_reminder_log").filter((r) => r.reminder_type === "crew_3d").map((r) => r.tranche_id);

  it("Cron: die verrechnet gedeckte Rate 1 wird nicht angemahnt, Rate 2 schon", async () => {
    // Auf Rate 2 gezahlt, was Rate 1 mitdeckt: 500 € = alles.
    const f = fake({
      v_prepayment_payments: [{ trip_id: TRIP, tranche_id: R2, person_id: ANNA, paid_amount: 500 }],
      // Außerhalb des 3-Tage-Fensters, sonst käme der Job an die vorstreckende Person dazu.
      prepayment_tranches: [tranche(R1, 30, inDays(4), 0), tranche(R2, 70, inDays(5), 1)],
    });
    use(f);
    // tranches.processed = gar kein Job (die Mail selbst würde sonst still überspringen).
    expect((await run()).tranches.processed).toBe(0);
    const g = fake();
    use(g);
    await run();
    expect(crewJobs(g)).toEqual([R2]);
  });

  it("Cron: durch eine Meldung auf anderer Rate gedeckt → keine Mail", async () => {
    const f = fake({
      v_prepayment_payments: [],
      v_prepayment_pending: [{ trip_id: TRIP, tranche_id: R1, person_id: ANNA, amount: 500 }],
    });
    use(f);
    await run();
    expect(crewJobs(f)).toEqual([]);
  });

  it("Cron: Lesefehler → keine Mail", async () => {
    const f = fake();
    f.failOn({ table: "v_prepayment_payments", action: "select" });
    use(f);
    await run();
    expect(vi.mocked(sendMail)).not.toHaveBeenCalled();
    expect(crewJobs(f)).toEqual([]);
  });
});

describe("Anzahlungen-Tab", () => {
  it("bleibt aus, wenn die Überzahlung alle Raten deckt", async () => {
    const f = fake({ v_prepayment_payments: [{ trip_id: TRIP, tranche_id: R1, person_id: ANNA, paid_amount: 500 }] });
    vi.mocked(readClient).mockResolvedValue(f.client as never);
    const viewer = { personId: ANNA, isAdmin: false, isTripSkipper: false, tripSkipperId: JAN };
    expect(await getPrepaymentNavState(TRIP, viewer)).toEqual({ show: false });
  });
});
