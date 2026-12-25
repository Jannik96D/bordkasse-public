import { expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PaymentFields } from "@/components/payment-fields";
import type { ReleaseState } from "@/lib/actions/payment-details";

it("Feldfehler wird angesagt und ist mit dem Feld verknüpft", () => {
  const html = renderToStaticMarkup(h(PaymentFields, {
    values: { wero: "", iban: "DE00", account_holder: "", paypal: "" },
    setValues: () => {},
    state: { status: "error", message: "IBAN prüfen.", field: "iban" } as ReleaseState,
  }));
  expect(html).toMatch(/<p id="pay-error"[^>]*role="alert"[^>]*>IBAN prüfen\.<\/p>/);
  expect(html).toMatch(/<input[^>]*aria-describedby="pay-error"/);
});
