// Wer schon Einzahlungen erhalten hat, bleibt vorstreckende Person.
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/authz", () => ({
  requireSkipperOrAdmin: vi.fn(),
}));
vi.mock("@/lib/auth/get-current-person", () => ({ getCurrentPerson: vi.fn() }));

import { savePrepaymentPlan } from "@/lib/actions/prepayments";
import { getCurrentPerson } from "@/lib/auth/get-current-person";
import { requireSkipperOrAdmin } from "@/lib/auth/authz";
import { createAdminClient } from "@/lib/supabase/admin";

import { createFakeSupabase } from "./helpers/fake-supabase";

const T = "aaaaaaaa-0000-4000-8000-000000000001";
const OLD = "aaaaaaaa-0000-4000-8000-000000000002";
const NEW = "aaaaaaaa-0000-4000-8000-000000000003";

describe("savePrepaymentPlan: Wechsel der vorstreckenden Person", () => {
  it("wird abgelehnt, sobald an die bisherige Person eingezahlt wurde", async () => {
    vi.mocked(getCurrentPerson).mockResolvedValue({ id: OLD } as never);
    vi.mocked(requireSkipperOrAdmin).mockResolvedValue({ ok: true, personId: OLD } as never);
    const f = createFakeSupabase({
      trips: [{ id: T, archived: false, skipper_id: OLD, start_date: "2027-05-01", end_date: "2027-05-10" }],
      trip_members: [OLD, NEW].map((p) => ({ trip_id: T, person_id: p, on_board_from: null, on_board_to: null, in_prepayment: true })),
      prepayment_plan: [{ trip_id: T, advancer_person_id: null }],
      transactions: [{ id: "x", trip_id: T, type: "credit", tranche_id: "t", credit_from: NEW, credit_to: OLD, confirmed_at: "2027-01-01", deleted_at: null }],
      v_prepayment_payments: [],
    });
    vi.mocked(createAdminClient).mockReturnValue(f.client as never);
    const fd = new FormData();
    fd.set("payload", JSON.stringify({ trip_id: T, split_method: "gleichmaessig", total_amount: 900, advancer_person_id: NEW }));
    const res = await savePrepaymentPlan({ status: "idle" }, fd);
    expect(res.status).toBe("error");
    expect(res.status === "error" && res.message).toContain("eingezahlt");
    expect(f.tables.prepayment_plan[0].advancer_person_id).toBeNull();
  });
});

describe("savePrepaymentPlan: individuell pflegt in_prepayment", () => {
  it("wer ein Soll hat, ist dabei, auch wenn früher abgewählt", async () => {
    vi.mocked(getCurrentPerson).mockResolvedValue({ id: OLD } as never);
    vi.mocked(requireSkipperOrAdmin).mockResolvedValue({ ok: true, personId: OLD } as never);
    const f = createFakeSupabase({
      trips: [{ id: T, archived: false, skipper_id: OLD, start_date: "2027-05-01", end_date: "2027-05-10" }],
      trip_members: [OLD, NEW].map((p) => ({ trip_id: T, person_id: p, on_board_from: null, on_board_to: null, in_prepayment: p === OLD })),
      prepayment_plan: [],
      prepayment_obligations: [],
      cabin_types: [],
      transactions: [],
      v_prepayment_payments: [],
    });
    vi.mocked(createAdminClient).mockReturnValue(f.client as never);
    const fd = new FormData();
    fd.set("payload", JSON.stringify({
      trip_id: T, split_method: "individuell", total_amount: 300, advancer_person_id: OLD,
      obligations: [{ person_id: NEW, total_amount: 300 }],
    }));
    await savePrepaymentPlan({ status: "idle" }, fd);
    const flag = (p: string) => f.tables.trip_members.find((m) => m.person_id === p)!.in_prepayment;
    expect([flag(OLD), flag(NEW)]).toEqual([false, true]);
  });
});
