import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/authz", () => ({ requireSkipperOrAdmin: vi.fn() }));

import { renameCategory } from "@/lib/actions/categories";
import { requireSkipperOrAdmin } from "@/lib/auth/authz";
import { createAdminClient } from "@/lib/supabase/admin";
import { createFakeSupabase } from "./helpers/fake-supabase";

const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [TRIP, OTHER, CAT, FOREIGN] = [1, 2, 3, 4].map(id);
const setup = (archived = false) => {
  const f = createFakeSupabase({
    trips: [{ id: TRIP, archived }],
    trip_categories: [{ id: CAT, trip_id: TRIP, name: "Sprti", icon: "Fuel" }, { id: FOREIGN, trip_id: OTHER, name: "Yacht" }],
    audit_log: [],
  });
  vi.mocked(createAdminClient).mockReturnValue(f.client as never);
  return f;
};
const nameOf = (f: ReturnType<typeof setup>, cat: string) => f.rows("trip_categories").find((r) => r.id === cat)?.name;

describe("renameCategory", () => {
  beforeEach(() => {
    vi.mocked(requireSkipperOrAdmin).mockResolvedValue({ ok: true, personId: id(9) });
  });
  it("ändert nur den Namen", async () => {
    const f = setup();
    expect(await renameCategory(CAT, "  Sprit ", TRIP)).toEqual({ ok: true });
    expect(f.rows("trip_categories")[0]).toMatchObject({ name: "Sprit", icon: "Fuel" });
  });
  it("lässt Kategorien anderer Törns in Ruhe", async () => {
    const f = setup();
    expect((await renameCategory(FOREIGN, "X", TRIP)).ok).toBe(false);
    expect(nameOf(f, FOREIGN)).toBe("Yacht");
  });
  it.each(["", "   ", "x".repeat(41)])("lehnt %j ab", async (name) => {
    const f = setup();
    expect((await renameCategory(CAT, name, TRIP)).ok).toBe(false);
    expect(nameOf(f, CAT)).toBe("Sprti");
  });
  it("doppelter Name: verständliche Meldung", async () => {
    setup().failOn({ table: "trip_categories", action: "update", error: { code: "23505", message: "dup" } });
    expect(await renameCategory(CAT, "Yacht", TRIP)).toEqual({ ok: false, message: "Eine Kategorie mit diesem Namen gibt es schon." });
  });
  it("nur Skipper/Admin, nicht im Archiv", async () => {
    const a = setup(true);
    expect((await renameCategory(CAT, "Sprit", TRIP)).ok).toBe(false);
    expect(nameOf(a, CAT)).toBe("Sprti");
    vi.mocked(requireSkipperOrAdmin).mockResolvedValue({ ok: false, message: "nein" });
    const b = setup();
    expect((await renameCategory(CAT, "Sprit", TRIP)).ok).toBe(false);
    expect(nameOf(b, CAT)).toBe("Sprti");
  });
});
