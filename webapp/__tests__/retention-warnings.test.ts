import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/read-client", () => ({ readClient: vi.fn(async () => { throw new Error("keine Session im Cron"); }) }));
vi.mock("@/lib/email/send", () => ({ sendMails: vi.fn() }));

import { sendMails } from "@/lib/email/send";
import { renderRetentionWarningMail } from "@/lib/email/retention-warning-template";
import { sendRetentionWarnings } from "@/lib/retention-warnings";
import { createFakeSupabase, type Row } from "./helpers/fake-supabase";

function setup(emails: Row[] = [
  { person_id: "Anna", email: "anna@example.test" },
  { person_id: "Ben", email: "ben@example.test" },
  { person_id: "Carl", email: "carl@example.test" },
]) {
  const f = createFakeSupabase({
    trips: [
      { id: "t1", name: "Ostsee", start_date: "2026-09-01", end_date: "2026-09-10", trip_type: "sailing", skipper_id: "Anna", settlement_announced_at: null, retention_delete_on: null },
      { id: "t2", name: "Fremd", retention_delete_on: null },
    ],
    trip_members: [
      { trip_id: "t1", person_id: "Anna", is_skipper: true, person: { display_name: "Anna" } },
      { trip_id: "t1", person_id: "Ben", is_skipper: true, person: { display_name: "Ben" } },
      { trip_id: "t1", person_id: "Carl", is_skipper: false, person: { display_name: "Carl" } },
    ],
    prepayment_obligations: [{ trip_id: "t1", person_id: "Carl", total_amount: "300" }, { trip_id: "t1", person_id: "Ben", total_amount: "0" }, { trip_id: "t1", person_id: "Anna", total_amount: "300" }],
    v_pool_credits: [{ trip_id: "t1", credit_from: "Carl", credit_to: "Anna", amount: "200", is_refund: false }],
    prepayment_item_obligations: [
      { trip_id: "t1", item_id: "i1", person_id: "Carl", amount: "80" },
      { trip_id: "t1", item_id: "i2", person_id: "Carl", amount: "40" },
      { trip_id: "t1", item_id: "i1", person_id: "Ben", amount: "80" },
    ],
    prepayment_plan: [{ trip_id: "t1", advancer_person_id: "Anna" }],
    prepayment_items: [{ trip_id: "t1", id: "i1", payee_person_id: "Ben" }, { trip_id: "t1", id: "i2", payee_person_id: "Ben" }],
    v_prepayment_item_payments: [
      { trip_id: "t1", item_id: "i1", person_id: "Carl", paid_amount: "30" },
      { trip_id: "t1", item_id: "i2", person_id: "Carl", paid_amount: "60" },
    ],
    transactions: [
      { trip_id: "t1", type: "credit", credit_from: "Carl", amount: "25", item_id: null, confirmed_at: null, deleted_at: null },
      { trip_id: "t1", type: "credit", credit_from: "Carl", amount: "60", item_id: "i2", confirmed_at: null, deleted_at: null },
      { trip_id: "t1", type: "credit", credit_from: "Ben", amount: "77", confirmed_at: "2026-09-01", deleted_at: null },
    ],
    persons_private: emails,
  });
  f.onRpc("retention_warnings_due", () => ({ data: [{ trip_id: "t1", delete_on: "2027-01-08" }] }));
  f.onRpc("simplify_debts", () => ({ data: [{ from_name: "Carl", to_name: "Anna", amount: "50" }] }));
  return f;
}
const run = (f: ReturnType<typeof setup>) => sendRetentionWarnings(f.client as never);
const mails = () => vi.mocked(sendMails).mock.calls.flatMap(([m]) => m);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("ADMIN_EMAILS", "admin@example.test");
  vi.mocked(sendMails).mockImplementation(async (m) => m.map(() => ({ ok: true as const, id: "x" })));
});

describe("sendRetentionWarnings", () => {
  it("schickt nicht abgehakte Zahlungen nur an Skipper und Co-Skipper und merkt den Löschtag vor", async () => {
    const f = setup();
    expect(await run(f)).toEqual({ warned: 1, failed: 0 });
    expect(mails().map((m) => m.to)).toEqual(["anna@example.test", "ben@example.test"]);
    const text = mails()[0].text!.replace(/\u00a0/g, " ");
    expect(text).toContain("Carl an Anna: 50,00 €");
    // 100 Anzahlung + 50 aus i1, die Überzahlung bei i2 zählt nicht gegen
    expect(text).toContain("Carl: 150,00 € (davon gemeldet: 25,00 €)");
    // Meldung zu den schon bezahlten i2 zählt nicht als Meldung zur Anzahlung
    expect(text).toContain("Carl: 60,00 € zusätzlich gemeldet");
    // Anna und Ben strecken selbst vor: ihr eigener Anteil ist keine Zahlung
    expect(text).toContain("unklar, weil sie noch nicht abgehakt oder bestätigt sind");
    expect(text).not.toMatch(/ausgeglichen|bekommt noch|eingezahlt|Anna: [^5]|Ben:/);
    expect(text).not.toContain("77,00");
    expect(text).toContain("gilt eine neue Frist");
    expect(text).toContain("8. Jan. 2027");
    expect(text).toContain("Die Abrechnung wurde noch nicht verschickt");
    expect(f.rows("trips").map((t) => t.retention_delete_on)).toEqual(["2027-01-08", null]);
  });
  it("ohne Skipper-Adresse an die Admins, nicht an die Crew", async () => {
    await run(setup([{ person_id: "Carl", email: "carl@example.test" }]));
    expect(mails().map((m) => m.to)).toEqual(["admin@example.test"]);
  });
  it("Skipper-Postfach lehnt ab: Mail an die Admins, sonst bliebe der Törn liegen", async () => {
    vi.mocked(sendMails).mockImplementationOnce(async (m) => m.map(() => ({ ok: false as const, error: "550" })));
    const f = setup();
    expect(await run(f)).toEqual({ warned: 1, failed: 0 });
    expect(mails().at(-1)!.to).toBe("admin@example.test");
    expect(f.rows("trips")[0].retention_delete_on).toBe("2027-01-08");
  });
  it("keine Mail zugestellt: kein Löschtag, also keine Löschung", async () => {
    vi.mocked(sendMails).mockResolvedValue([{ ok: false, error: "550" }, { ok: false, error: "550" }]);
    const f = setup();
    expect(await run(f)).toEqual({ warned: 0, failed: 1 });
    expect(f.rows("trips")[0].retention_delete_on).toBeNull();
  });
  it("gar kein Empfänger: kein Löschtag", async () => {
    vi.stubEnv("ADMIN_EMAILS", "");
    const f = setup([]);
    expect(await run(f)).toEqual({ warned: 0, failed: 1 });
    expect(sendMails).not.toHaveBeenCalled();
    expect(f.rows("trips")[0].retention_delete_on).toBeNull();
  });
  it("Stand nicht lesbar: keine Mail, kein Löschtag", async () => {
    const f = setup();
    f.onRpc("simplify_debts", () => ({ error: { message: "kaputt" } }));
    expect(await run(f)).toEqual({ warned: 0, failed: 1 });
    expect(sendMails).not.toHaveBeenCalled();
    expect(f.rows("trips")[0].retention_delete_on).toBeNull();
  });
  it("Liste nicht lesbar: gezählt, wirft nicht", async () => {
    const f = setup();
    f.onRpc("retention_warnings_due", () => ({ error: { message: "kaputt" } }));
    expect(await run(f)).toEqual({ warned: 0, failed: 1 });
  });
});

it("Template maskiert Namen und kommt ohne unklare Zahlungen aus", () => {
  const m = renderRetentionWarningMail({
    recipientName: "<b>A</b>", tripName: "T", tripDates: "", tripType: "other", deleteOn: "1. Jan. 2027",
    settlementAnnounced: true, debts: [], openPrepayments: [], appUrl: "https://x.test",
  });
  expect(m.html).not.toMatch(/<b>A/);
  expect(m.text).not.toContain("noch nicht alle Zahlungen abgehakt");
  expect(m.text).toContain("Unklare Zahlungen gibt es keine");
});

it("Template maskiert auch Namen in Zahlungen, bei Reisen heißt es Urlaubskasse", () => {
  const m = renderRetentionWarningMail({
    recipientName: "A", tripName: "T", tripDates: "", tripType: "other", deleteOn: "1. Jan. 2027", settlementAnnounced: true,
    debts: [{ from: "<i>B</i>", to: "C", amount: 1 }], openPrepayments: [{ name: "<i>D</i>", amount: 5, pending: 0, extra: 0 }], appUrl: "https://x.test",
  });
  expect(m.html).not.toContain("<i>");
  expect(m.text).toContain("Urlaubskasse: noch nicht abgehakt");
  expect(m.text).not.toContain("gemeldet");
});
