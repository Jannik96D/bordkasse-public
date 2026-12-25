// @vitest-environment happy-dom
// Törn löschen in den Einstellungen: abgerechnete Törns nur nach Eintippen
// des Namens, Co-Skipper sehen den Knopf gar nicht.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { deleteTrip, push } = vi.hoisted(() => ({
  deleteTrip: vi.fn(async (..._a: unknown[]) => ({ ok: true })),
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/actions/trips", () => ({ deleteTrip, toggleArchive: vi.fn() }));

import { ArchiveBlock } from "@/app/trips/[id]/settings/archive-block";
import { TripVocabProvider } from "@/components/trip-vocab-provider";
import { ToastProvider } from "@/components/toast-provider";

beforeEach(() => {
  deleteTrip.mockClear();
  push.mockClear();
  document.body.innerHTML = "";
});

function mount(props: { canDelete: boolean; confirmName?: string }) {
  const host = document.body.appendChild(document.createElement("div"));
  const block = h(ArchiveBlock, { tripId: "t1", archived: false, ...props });
  const vocab = h(TripVocabProvider, { tripType: "sailing", children: block });
  act(() => createRoot(host).render(h(ToastProvider, null, vocab)));
}
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const click = async (text: string) => act(async () => button(text)!.click());
const type = async (value: string) =>
  act(async () => {
    const input = document.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("ArchiveBlock – Törn löschen", () => {
  it("abgerechnet: erst nach passendem Namen", async () => {
    mount({ canDelete: true, confirmName: "Testtörn" });
    await click("Törn löschen");
    expect(button("Endgültig löschen")!.disabled).toBe(true);
    await type("Test");
    expect(button("Endgültig löschen")!.disabled).toBe(true);
    await type("testtörn ");
    expect(button("Endgültig löschen")!.disabled).toBe(false);
    await click("Endgültig löschen");
    expect(deleteTrip).toHaveBeenCalledWith("t1", "Testtörn");
    expect(push).toHaveBeenCalledWith("/");
  });

  it("nicht abgerechnet: ohne Namensfeld wie bisher", async () => {
    mount({ canDelete: true });
    await click("Törn löschen");
    expect(document.querySelector("input")).toBeNull();
    expect(button("Endgültig löschen")!.disabled).toBe(false);
  });

  it("Co-Skipper sieht den Knopf nicht", () => {
    mount({ canDelete: false });
    expect(button("Törn löschen")).toBeUndefined();
  });
});
