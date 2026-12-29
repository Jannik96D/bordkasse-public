// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
vi.mock("@/lib/actions/payment-details", () => ({
  releasePaymentDetails: vi.fn(), extendPaymentRelease: vi.fn(async () => ({ ok: true })), deletePaymentDetails: vi.fn(),
  loadOwnPaymentDetails: vi.fn(async () => ({ wero: "+4915112345678", iban: "", account_holder: "", paypal: "" })),
}));

import { PaymentRelease } from "@/components/payment-release";
import { extendPaymentRelease } from "@/lib/actions/payment-details";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ben = { id: "ben", name: "Ben", amount: 50, hasLogin: true };
const clara = { id: "clara", name: "Clara", amount: 1, hasLogin: true };
const opa = { id: "opa", name: "Opa", amount: 20, hasLogin: false };

async function render(props: Partial<Parameters<typeof PaymentRelease>[0]>) {
  const box = document.createElement("div");
  document.body.append(box);
  await act(async () => { createRoot(box).render(<PaymentRelease tripId="t" payers={[ben, clara, opa]} releasedTo={null} {...props} />); });
  const button = (text: string) => [...box.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
  return { box, button, click: (el?: Element) => act(async () => { (el as HTMLElement).click(); }) };
}

it("zeigt Beträge, lässt Einzelne abwählen und nennt Personen ohne Login", async () => {
  const { box, button, click } = await render({});
  expect(box.textContent).toContain("Opa hat sich noch nicht angemeldet");
  await click(button("Zahlungsdaten freigeben"));
  const boxes = [...box.querySelectorAll<HTMLInputElement>("input[name=payer_ids]")];
  expect(boxes.map((b) => b.value)).toEqual(["ben", "clara", "opa"]);
  expect(box.querySelector("fieldset")!.textContent).toMatch(/Ben50,00.*Clara1,00/);
  expect(box.querySelector<HTMLInputElement>("input[name=wero]")!.value).toBe("+4915112345678");
  await click(boxes[2]);
  await click(boxes[1]);
  expect(button("Für Ben freigeben")).toBeTruthy();
  await click(boxes[0]);
  expect(button("Bitte jemanden auswählen")!.disabled).toBe(true);
});

it("neu Dazugekommene werden einzeln freigegeben, auch Personen ohne Login", async () => {
  const { box, button, click } = await render({ releasedTo: ["ben"], changed: true });
  expect(box.textContent).toContain("wurde etwas geändert");
  expect(button("Für Opa freigeben")).toBeTruthy();
  await click(button("Für Clara freigeben"));
  expect(extendPaymentRelease).toHaveBeenCalledWith("t", ["clara"], "settlement");
});

it("wer kein Geld bekommt, sieht nichts", async () => {
  expect((await render({ payers: [] })).box.textContent).toBe("");
});
