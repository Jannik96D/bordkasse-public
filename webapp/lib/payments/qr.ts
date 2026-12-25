import "server-only";
import QRCode from "qrcode";
import { epcPayload, type PaymentDetails } from "./details";

/** GiroCode als PNG; null, wenn die Daten dafür nicht reichen. Wirft nie. */
export async function giroCodePng(
  details: PaymentDetails,
  amount: number,
  reference: string,
): Promise<Buffer | null> {
  const payload = epcPayload(details, amount, reference);
  if (!payload) return null;
  try {
    // Fehlerkorrektur M verlangt der EPC-Standard.
    return await QRCode.toBuffer(payload, { type: "png", errorCorrectionLevel: "M", margin: 4, width: 440 });
  } catch {
    console.error("[bordkasse:giro] QR-Code nicht erzeugbar");
    return null;
  }
}
