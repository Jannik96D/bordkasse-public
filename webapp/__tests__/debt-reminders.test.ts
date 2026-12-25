import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/email/send", () => ({ sendMails: vi.fn() }));
vi.mock("@/lib/notify/web-push", () => ({ sendPushToPersons: vi.fn() }));

import { sendMails } from "@/lib/email/send";
import { sealPaymentDetails } from "@/lib/payments/seal";
import { sendPushToPersons } from "@/lib/notify/web-push";
import { debtReminderDue, runDebtReminders } from "@/lib/settlement-reminders";
import { createFakeSupabase, type Row } from "./helpers/fake-supabase";

process.env.SUPABASE_SERVICE_ROLE_KEY ??= "test-schluessel";
const NOW = Date.parse("2026-07-20T07:00:00Z");
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const debt = (from: string, to: string, amount: number) => ({
  from_person_id: from, from_name: from, to_person_id: to, to_name: to, amount,
});

function setup(trip: Row = {}, debts = [debt("Ben", "Anna", 50), debt("Carl", "Anna", 20)]) {
  const f = createFakeSupabase({
    trips: [{
      id: "t1", name: "Ostsee", start_date: "2026-06-01", end_date: "2026-06-10", trip_type: "sailing", skipper_id: "Anna",
      settlement_mail_sent_at: ago(8), last_settlement_resend_at: null, debt_reminded_at: null, retention_purged_at: null, changes_pending_since: null, ...trip,
    }],
    persons_private: [{ person_id: "Anna", email: "anna@example.test" }, { person_id: "Ben", email: "ben@example.test" }],
    person_payment_details: [{
      person_id: "Anna",
      sealed: sealPaymentDetails("Anna", { accountHolder: "Anna M", iban: "DE89370400440532013000", paypalHandle: null, weroId: null }),
    }],
    trip_members: [],
  });
  f.onRpc("simplify_debts", () => ({ data: debts }));
  return f;
}
const run = (f: ReturnType<typeof setup>) => runDebtReminders(f.client as never, NOW);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(sendMails).mockImplementation(async (m) => m.map(() => ({ ok: true as const, id: "x" })));
});

describe("debtReminderDue", () => {
  it.each([[6.9, false], [7, true], [30, true], [30.1, false]])("%s Tage nach der Abrechnung → %s", (d, due) =>
    expect(debtReminderDue({ settlement_mail_sent_at: ago(d), last_settlement_resend_at: null }, NOW)).toBe(due));
  it("eine Update-Mail startet die Woche neu", () =>
    expect(debtReminderDue({ settlement_mail_sent_at: ago(20), last_settlement_resend_at: ago(2) }, NOW)).toBe(false));
});

describe("runDebtReminders", () => {
  it("mailt nur zahlenden Personen mit Adresse, samt IBAN", async () => {
    const f = setup();
    expect(await run(f)).toMatchObject({ processed: 2, sent: 1, skipped: 1, failed: 0 });
    const [msgs] = vi.mocked(sendMails).mock.calls[0];
    expect(msgs.map((m) => m.to)).toEqual(["ben@example.test"]);
    expect(msgs[0].text).toContain("DE89 3704");
    expect(msgs[0].text).not.toContain("20,00");
    expect(msgs[0].subject).not.toMatch(/€|\d/);
    expect(vi.mocked(sendPushToPersons).mock.calls[0][1]).toEqual(["Ben"]);
  });
  it("erinnert je Törn nur einmal", async () => {
    const f = setup();
    await run(f);
    await run(f);
    expect(sendMails).toHaveBeenCalledTimes(1);
  });
  it.each<[string, Row]>([
    ["Abrechnung zu frisch", { settlement_mail_sent_at: ago(3) }],
    ["Abrechnung nie zugestellt", { settlement_mail_sent_at: null }],
    ["schon gelöscht", { retention_purged_at: ago(1) }],
    ["Update-Mail steht noch aus", { changes_pending_since: ago(1) }],
    ["schon erinnert", { debt_reminded_at: ago(1) }],
  ])("keine Mail: %s", async (_n, trip) => {
    await run(setup(trip));
    expect(sendMails).not.toHaveBeenCalled();
  });
  it("ein paralleler Lauf hat den Törn schon: keine zweite Mail", async () => {
    const f = setup();
    f.onFrom("persons_private", 1, () => { f.rows("trips")[0].debt_reminded_at = ago(0); });
    await run(f);
    expect(sendMails).not.toHaveBeenCalled();
  });
  it("nichts offen: nichts vormerken", async () => {
    const f = setup({}, []);
    await run(f);
    expect(f.rows("trips")[0].debt_reminded_at).toBeNull();
  });
  it("kommt keine Mail an, bleibt die Erinnerung offen; die Antwort nennt keine Adresse", async () => {
    vi.mocked(sendMails).mockResolvedValue([{ ok: false, error: "Mail-Zustellung fehlgeschlagen (550)" }]);
    const f = setup();
    const res = await run(f);
    expect(res).toMatchObject({ sent: 0, failed: 1 });
    expect(JSON.stringify(res)).not.toContain("@");
    expect(f.rows("trips")[0].debt_reminded_at).toBeNull();
    expect(sendPushToPersons).not.toHaveBeenCalled();
  });
  it("Lesefehler: gezählt, keine Mail, kein Rohtext", async () => {
    const f = setup();
    f.failOn({ table: "trips", action: "select", error: { message: "column debt_reminded_at does not exist" } });
    const res = await run(f);
    expect(res.failed).toBe(1);
    expect(JSON.stringify(res)).not.toContain("column");
    expect(sendMails).not.toHaveBeenCalled();
  });
});
