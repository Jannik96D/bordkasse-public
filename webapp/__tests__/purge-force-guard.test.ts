// Sicherheitsrunde 2026-11, Slice 6: purgeTripNow(force=true) ist
// unwiderruflich — nur Eigentümer/Admin, und nur bei ausgeglichenem
// Anzahlungs-Pool und ausgeglichenen weiteren Zahlungen.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/authz", () => ({
  requireSkipperOrAdmin: vi.fn(),
  requireTripOwnerOrAdmin: vi.fn(),
  requireAdmin: vi.fn(),
  requireAdminOrTripCreator: vi.fn(),
  isAdmin: vi.fn(),
}));
vi.mock("@/lib/queries/prepayments", () => ({ getPrepaymentPoolBalances: vi.fn(), countPendingPayments: vi.fn() }));
vi.mock("@/lib/queries/prepayment-items", () => ({ getItemPotBalances: vi.fn(), getItems: vi.fn() }));
vi.mock("@/lib/queries/surplus", () => ({ getSurpluses: vi.fn() }));
vi.mock("@/lib/db/audit", () => ({ logAudit: vi.fn() }));

import { purgeTripNow } from "@/lib/actions/trips";
import { requireSkipperOrAdmin, requireTripOwnerOrAdmin } from "@/lib/auth/authz";
import { createAdminClient } from "@/lib/supabase/admin";
import { countPendingPayments, getPrepaymentPoolBalances } from "@/lib/queries/prepayments";
import { getItemPotBalances, getItems } from "@/lib/queries/prepayment-items";
import { getSurpluses } from "@/lib/queries/surplus";

const TRIP = "aaaaaaaa-0000-4000-8000-000000000001";
const P1 = "aaaaaaaa-0000-4000-8000-000000000002";
const rpc = vi.fn();

beforeEach(() => {
  vi.mocked(requireSkipperOrAdmin).mockReset().mockResolvedValue({ ok: true, personId: P1 });
  vi.mocked(requireTripOwnerOrAdmin).mockReset().mockResolvedValue({ ok: true, personId: P1 });
  rpc.mockReset().mockResolvedValue({ data: "ok", error: null });
  vi.mocked(createAdminClient).mockReturnValue({ rpc } as never);
  vi.mocked(getPrepaymentPoolBalances)
    .mockReset()
    .mockResolvedValue([{ person_id: P1, soll: 100, paid: 100, balance: 0 }]);
  vi.mocked(getItemPotBalances).mockReset().mockResolvedValue(new Map([[P1, 0]]));
  vi.mocked(getSurpluses).mockReset().mockResolvedValue([]);
  vi.mocked(countPendingPayments).mockReset().mockResolvedValue(0);
  vi.mocked(getItems).mockReset().mockResolvedValue([]);
});

describe("purgeTripNow force", () => {
  it("Co-Skipper + force → abgelehnt, RPC nicht aufgerufen", async () => {
    vi.mocked(requireTripOwnerOrAdmin).mockResolvedValue({ ok: false, message: "nein" });
    const r = await purgeTripNow(TRIP, true);
    expect(r.ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("Eigentümer + offener Pool → abgelehnt", async () => {
    vi.mocked(getPrepaymentPoolBalances).mockResolvedValue([{ person_id: P1, soll: 100, paid: 40, balance: -60 }]);
    const r = await purgeTripNow(TRIP, true);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("Anzahlung");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("Eigentümer + offener Posten → abgelehnt", async () => {
    vi.mocked(getItemPotBalances).mockResolvedValue(new Map([[P1, 12.5]]));
    const r = await purgeTripNow(TRIP, true);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("weiteren Zahlungen");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("in die Bordkasse übernommener Überschuss gilt nicht als offen", async () => {
    vi.mocked(getPrepaymentPoolBalances).mockResolvedValue([{ person_id: P1, soll: 100, paid: 140, balance: 40 }]);
    vi.mocked(getItemPotBalances).mockResolvedValue(new Map([[P1, 20], ["payee", -20]]));
    vi.mocked(getSurpluses).mockResolvedValue([
      { person_id: P1, advancer_id: "adv", amount: 40, item_id: null },
      { person_id: P1, advancer_id: "payee", amount: 20, item_id: "item" },
    ]);
    expect((await purgeTripNow(TRIP, true)).ok).toBe(true);
  });

  it("Eigentümer, alles ausgeglichen → erlaubt", async () => {
    const r = await purgeTripNow(TRIP, true);
    expect(r.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith("purge_trip_data", { p_trip_id: TRIP, p_force: true });
  });

  it("Lesefehler Pool → abgelehnt (fail-closed)", async () => {
    vi.mocked(getPrepaymentPoolBalances).mockRejectedValue(new Error("db down"));
    const r = await purgeTripNow(TRIP, true);
    expect(r.ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("Lesefehler Posten → abgelehnt (fail-closed)", async () => {
    vi.mocked(getItemPotBalances).mockRejectedValue(new Error("db down"));
    const r = await purgeTripNow(TRIP, true);
    expect(r.ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("ohne force: Co-Skipper darf wie bisher, keine Saldenprüfung", async () => {
    vi.mocked(getPrepaymentPoolBalances).mockResolvedValue([{ person_id: P1, soll: 100, paid: 0, balance: -100 }]);
    const r = await purgeTripNow(TRIP, false);
    expect(r.ok).toBe(true);
    expect(requireTripOwnerOrAdmin).not.toHaveBeenCalled();
    expect(getPrepaymentPoolBalances).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith("purge_trip_data", { p_trip_id: TRIP, p_force: false });
  });
});

describe("purgeTripNow ohne force: Hinweis auf vorzeitiges Löschen nur für Berechtigte", () => {
  for (const code of ["too_young", "no_settlement"]) {
    it(`${code}: Co-Skipper bekommt KEINEN Hinweis auf „Trotzdem jetzt löschen“`, async () => {
      rpc.mockResolvedValue({ data: code, error: null });
      vi.mocked(requireTripOwnerOrAdmin).mockResolvedValue({ ok: false, message: "nein" });
      const r = await purgeTripNow(TRIP, false);
      expect(r.ok).toBe(false);
      expect(r.message).not.toContain("Trotzdem jetzt löschen");
      expect(r.message).toContain("nur der ursprüngliche Skipper oder ein Admin");
    });

    it(`${code}: Eigentümer/Admin bekommt den Hinweis`, async () => {
      rpc.mockResolvedValue({ data: code, error: null });
      const r = await purgeTripNow(TRIP, false);
      expect(r.ok).toBe(false);
      expect(r.message).toContain("Trotzdem jetzt löschen");
    });

    it(`${code}: Rechteprüfung wirft → kein Hinweis (fail-safe)`, async () => {
      rpc.mockResolvedValue({ data: code, error: null });
      vi.mocked(requireTripOwnerOrAdmin).mockRejectedValue(new Error("db down"));
      const r = await purgeTripNow(TRIP, false);
      expect(r.message).not.toContain("Trotzdem jetzt löschen");
    });
  }
});

describe("purgeTripNow Nicht-Boolean-Umgehung", () => {
  for (const bad of [null, undefined, "true", 1, 0, "false"]) {
    it(`force=${JSON.stringify(bad)} → abgelehnt, kein RPC, nie p_force=null`, async () => {
      const r = await purgeTripNow(TRIP, bad as never);
      expect(r.ok).toBe(false);
      expect(rpc).not.toHaveBeenCalled();
      expect(requireSkipperOrAdmin).not.toHaveBeenCalled();
    });
  }

  it("RPC bekommt immer ein echtes Boolean", async () => {
    await purgeTripNow(TRIP, false);
    await purgeTripNow(TRIP, true);
    for (const call of rpc.mock.calls) expect(typeof call[1].p_force).toBe("boolean");
  });
});

describe("purgeTripNow Schwellwert", () => {
  it("Saldo 0,01 blockt", async () => {
    vi.mocked(getItemPotBalances).mockResolvedValue(new Map([[P1, 0.01]]));
    expect((await purgeTripNow(TRIP, true)).ok).toBe(false);
    vi.mocked(getItemPotBalances).mockResolvedValue(new Map([[P1, 0]]));
    vi.mocked(getPrepaymentPoolBalances).mockResolvedValue([{ person_id: P1, soll: 1, paid: 0.99, balance: -0.01 }]);
    expect((await purgeTripNow(TRIP, true)).ok).toBe(false);
  });

  it("Saldo 0,004 (Rundungsrauschen) lässt durch", async () => {
    vi.mocked(getItemPotBalances).mockResolvedValue(new Map([[P1, -0.004]]));
    vi.mocked(getPrepaymentPoolBalances).mockResolvedValue([{ person_id: P1, soll: 1, paid: 1.004, balance: 0.004 }]);
    expect((await purgeTripNow(TRIP, true)).ok).toBe(true);
  });
});
