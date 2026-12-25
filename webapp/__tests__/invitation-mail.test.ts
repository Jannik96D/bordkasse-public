import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/email/send", () => ({ sendMail: vi.fn() }));
vi.mock("@/lib/auth/origin", () => ({ appOrigin: () => "https://app.test" }));

import { sendInvitationMail } from "@/lib/auth/invite";
import { sendMail } from "@/lib/email/send";
import { createFakeSupabase, type Row } from "./helpers/fake-supabase";

const args = { tripId: "t1", personId: "p2", email: "ben@example.test", actorPersonId: "p1" };
const setup = (trip: Row = {}) =>
  createFakeSupabase({
    trips: [{ id: "t1", name: "Ostsee <b>26</b>", start_date: "2026-06-01", end_date: "2026-06-10", trip_type: "sailing", skipper_id: "p1", ...trip }],
    persons: [{ id: "p1", display_name: "Anna\r\nBcc: x@evil.test" }, { id: "p2", display_name: "Ben" }],
    persons_private: [{ person_id: "p1", email: "anna@example.test" }],
    trip_members: [],
  });

describe("sendInvitationMail", () => {
  beforeEach(() => {
    vi.mocked(sendMail).mockReset().mockResolvedValue({ ok: true, id: "x" });
  });

  it("nennt Törn und einladende Person und führt ohne Token zur Anmeldung", async () => {
    const f = setup();
    expect(await sendInvitationMail(f.client as never, args)).toEqual({ ok: true });
    const m = vi.mocked(sendMail).mock.calls[0][0];
    expect(m).toMatchObject({ to: "ben@example.test", replyTo: "anna@example.test" });
    expect(m.text).toContain("Anna");
    expect(m.text).toContain("Ostsee");
    expect(m.html).toContain('href="https://app.test/login"');
    expect(m.html + m.text).not.toMatch(/token/i);
    expect(m.html + m.text).not.toContain("login?email");
    expect(f.writes).toEqual([]); // legt kein Konto und keine Daten an
  });
  it("escaped Namen und lässt keinen Zeilenumbruch in den Betreff", async () => {
    await sendInvitationMail(setup().client as never, args);
    const m = vi.mocked(sendMail).mock.calls[0][0];
    expect(m.html).not.toContain("<b>26</b>");
    expect(m.subject).not.toMatch(/[\r\n]/);
  });
  it("spricht bei „Andere Reise“ nicht vom Törn", async () => {
    await sendInvitationMail(setup({ trip_type: "other", name: "Malle" }).client as never, args);
    const m = vi.mocked(sendMail).mock.calls[0][0];
    expect(m.text).toContain("Reise");
    expect(m.text).not.toContain("Törn");
  });
  it("wirft nie", async () => {
    vi.mocked(sendMail).mockRejectedValue(new Error("ben@example.test"));
    expect((await sendInvitationMail(setup().client as never, args)).ok).toBe(false);
  });
});
