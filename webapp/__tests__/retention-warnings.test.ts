import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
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
    v_balances: [
      { trip_id: "t1", person_id: "Anna", balance: "150" },
      { trip_id: "t1", person_id: "Ben", balance: 0 },
      { trip_id: "t1", person_id: "Carl", balance: "-150" },
    ],
    v_balances_bordkasse_only: [
      { trip_id: "t1", person_id: "Anna", balance: 50 },
      { trip_id: "t1", person_id: "Carl", balance: -50 },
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
  it("schickt den Stand nur an Skipper und Co-Skipper und merkt den Löschtag vor", async () => {
    const f = setup();
    expect(await run(f)).toEqual({ warned: 1, failed: 0 });
    expect(mails().map((m) => m.to)).toEqual(["anna@example.test", "ben@example.test"]);
    const text = mails()[0].text!.replace(/\u00a0/g, " ");
    expect(text).toContain("Carl zahlt 50,00 € an Anna");
    expect(text).toContain("Anna: bekommt noch 50,00 €");
    expect(text).toContain("Anna: bekommt noch 100,00 €");
    expect(text).toContain("8. Jan. 2027");
    expect(text).toContain("Die Abrechnung wurde noch nicht verschickt");
    expect(f.rows("trips").map((t) => t.retention_delete_on)).toEqual(["2027-01-08", null]);
  });
  it("ohne Skipper-Adresse an die Admins, nicht an die Crew", async () => {
    await run(setup([{ person_id: "Carl", email: "carl@example.test" }]));
    expect(mails().map((m) => m.to)).toEqual(["admin@example.test"]);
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

it("Template maskiert Namen und spricht bei Reisen von der Urlaubskasse", () => {
  const m = renderRetentionWarningMail({
    recipientName: "<b>A</b>", tripName: "T", tripDates: "", tripType: "other", deleteOn: "1. Jan. 2027",
    settlementAnnounced: true, balances: [{ name: "<i>B</i>", kitty: 0, pool: 0 }], debts: [], appUrl: "https://x.test",
  });
  expect(m.html).not.toMatch(/<b>A|<i>B/);
  expect(m.text).toContain("Urlaubskasse");
  expect(m.text).toContain("noch nicht alle Zahlungen abgehakt");
  expect(m.text).not.toContain("Anzahlung und weitere");
});
