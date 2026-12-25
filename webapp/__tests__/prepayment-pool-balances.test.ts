// getPrepaymentPoolBalances: Grundlage für Bilanz-Seite, Fortschritt und die
// Sperre der Sofort-Löschung. Welche Gutschrift eine Rückzahlung ist, sagt die
// View v_pool_credits (0068; pgTAP pool_surplus_bordkasse_test.sql) — hier
// geht es darum, wie die App sie verrechnet.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/read-client", () => ({ readClient: vi.fn() }));

import { getPrepaymentPoolBalances } from "@/lib/queries/prepayments";
import { readClient } from "@/lib/supabase/read-client";
import { createFakeSupabase } from "./helpers/fake-supabase";

const TRIP = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER_TRIP = "aaaaaaaa-0000-4000-8000-0000000000aa";
const ANNA = "aaaaaaaa-0000-4000-8000-000000000002"; // streckt vor
const BEN = "aaaaaaaa-0000-4000-8000-000000000003";
const FORMER = "aaaaaaaa-0000-4000-8000-0000000000ff";

const credit = (from: string, to: string | null, amount: number, is_refund = false, trip_id = TRIP) => ({
  trip_id, credit_from: from, credit_to: to, amount, is_refund,
});

function setup(credits: Record<string, unknown>[], soll: Record<string, number> = {}) {
  const f = createFakeSupabase({
    v_pool_credits: credits,
    prepayment_obligations: Object.entries(soll).map(([person_id, total_amount]) => ({ trip_id: TRIP, person_id, total_amount })),
  });
  vi.mocked(readClient).mockResolvedValue(f.client as never);
  return f;
}
const run = async () => new Map((await getPrepaymentPoolBalances(TRIP)).map((r) => [r.person_id, r]));

describe("getPrepaymentPoolBalances", () => {
  beforeEach(() => vi.mocked(readClient).mockReset());

  it("zählt eine Einzahlung auch dann, wenn sie an eine frühere vorstreckende Person ging", async () => {
    setup([credit(BEN, FORMER, 200)]);
    expect((await run()).get(BEN)?.paid).toBe(200);
  });

  it("Rückzahlung mit Rate: beide Salden sind ausgeglichen", async () => {
    // Ben zahlt 1.000 € bei Soll 750 €, Anna erstattet 250 €.
    setup(
      [credit(ANNA, ANNA, 750), credit(BEN, ANNA, 1000), credit(ANNA, BEN, 250, true)],
      { [ANNA]: 750, [BEN]: 750 },
    );
    const r = await run();
    expect(r.get(BEN)).toMatchObject({ paid: 750, balance: 0 });
    expect(r.get(ANNA)).toMatchObject({ paid: 750, balance: 0 });
  });

  it("Fremde Törns zählen nicht mit", async () => {
    setup([credit(BEN, ANNA, 100), credit(BEN, ANNA, 900, false, OTHER_TRIP)]);
    expect((await run()).get(BEN)?.paid).toBe(100);
  });

  it("Lesefehler wirft, statt „nichts bezahlt“ zu melden", async () => {
    const f = setup([], { [BEN]: 100 });
    f.failOn({ table: "v_pool_credits", action: "select" });
    await expect(getPrepaymentPoolBalances(TRIP)).rejects.toThrow(/Anzahlungs-Buchungen/);
  });
});
