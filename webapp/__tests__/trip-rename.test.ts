/** Törnname nachträglich ändern. */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/authz", () => ({ requireSkipperOrAdmin: vi.fn() }));

import { updateTripName } from "@/lib/actions/trips";
import { requireSkipperOrAdmin } from "@/lib/auth/authz";
import { createAdminClient } from "@/lib/supabase/admin";
import { createFakeSupabase, type Row } from "./helpers/fake-supabase";

const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [TRIP, OTHER, ME] = [1, 2, 3].map(id);

function setup(trip: Row = {}) {
  const f = createFakeSupabase({
    trips: [{ id: TRIP, name: "Alt", archived: false, ...trip }, { id: OTHER, name: "Fremd", archived: false }],
  });
  vi.mocked(createAdminClient).mockReturnValue(f.client as never);
  return f;
}
const rename = (name: string) => {
  const fd = new FormData();
  fd.append("trip_id", TRIP);
  fd.append("name", name);
  return updateTripName({ status: "idle" }, fd);
};
const names = (f: ReturnType<typeof setup>) => f.rows("trips").map((t) => t.name);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(requireSkipperOrAdmin).mockResolvedValue({ ok: true, personId: ME });
});

describe("updateTripName", () => {
  it("ändert nur diesen Törn, ohne Leerraum, und prüft die Rolle dafür", async () => {
    const f = setup();
    expect(await rename("  Ostsee 2027 ")).toEqual({ status: "ok" });
    expect(names(f)).toEqual(["Ostsee 2027", "Fremd"]);
    expect(requireSkipperOrAdmin).toHaveBeenCalledWith(TRIP);
    expect(JSON.stringify(f.rows("audit_log"))).not.toContain("Ostsee");
  });
  it.each(["", " a ", "x".repeat(81)])("lehnt %j ab", async (name) => {
    const f = setup();
    expect((await rename(name)).status).toBe("error");
    expect(names(f)).toEqual(["Alt", "Fremd"]);
  });
  it("Crew ohne Rolle darf nicht", async () => {
    const f = setup();
    vi.mocked(requireSkipperOrAdmin).mockResolvedValue({ ok: false, message: "Nein." });
    expect(await rename("Neu")).toEqual({ status: "error", message: "Nein." });
    expect(names(f)).toEqual(["Alt", "Fremd"]);
  });
  it("archivierte Törns sind schreibgeschützt", async () => {
    const f = setup({ archived: true });
    expect((await rename("Neu")).status).toBe("error");
    expect(names(f)).toEqual(["Alt", "Fremd"]);
  });
});
