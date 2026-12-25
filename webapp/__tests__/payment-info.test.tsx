// @vitest-environment happy-dom
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
vi.mock("@/lib/actions/payment-details", () => ({
  loadPaymentInfo: vi.fn(async () => ({
    ok: true,
    data: { weroId: "+4915112345678", accountHolder: null, iban: null, ibanFormatted: null, amount: "5,00", reference: "T, Ben", paypalUrl: null, qr: null },
  })),
}));

import { PaymentInfo } from "@/app/trips/[id]/debts/payment-info";
import { loadPaymentInfo } from "@/lib/actions/payment-details";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const el = <PaymentInfo tripId="t" toPersonId="p" toName="Anna" />;

function mount(open: boolean) {
  const box = document.createElement("div");
  box.innerHTML = renderToString(el);
  document.body.append(box);
  box.querySelector("details")!.open = open;
  return box;
}

it("vor der Hydration aufgeklappt: lädt trotzdem", async () => {
  const box = mount(true);
  await act(async () => { hydrateRoot(box, el); });
  expect(box.textContent).toContain("+4915112345678");
});

it("zugeklappt wird nichts geladen", async () => {
  vi.mocked(loadPaymentInfo).mockClear();
  const box = mount(false);
  await act(async () => { hydrateRoot(box, el); });
  expect(loadPaymentInfo).not.toHaveBeenCalled();
});

it("Wero steht zuerst, PayPal zuletzt (auch nach dem QR-Code)", async () => {
  vi.mocked(loadPaymentInfo).mockResolvedValueOnce({
    ok: true,
    data: {
      weroId: "+4915112345678", accountHolder: "Anna", iban: "DE89370400440532013000", ibanFormatted: "DE89 3704",
      amount: "5,00", reference: "T, Ben", paypalUrl: "https://paypal.me/anna/5.00EUR", qr: "data:image/png;base64,AA==",
    },
  });
  const box = mount(true);
  await act(async () => { hydrateRoot(box, el); });
  const html = box.innerHTML;
  const order = [">Wero<", ">IBAN<", "data:image/png", "paypal.me"].map((x) => html.indexOf(x));
  expect(order.every((i) => i > 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
});
