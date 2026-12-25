import { useState } from "react";

/**
 * `idempotency_key` für „Einzahlung erfassen/melden". Er überlebt das Schließen
 * des Dialogs: Riss nach dem Speichern nur die Antwort ab und man öffnet erneut,
 * erkennt der Server den zweiten Versuch. Erst eine Antwort des Servers
 * (`done`) verbraucht den Schlüssel.
 */
const openKeys = new Map<string, string>();

export function useSubmitKey(scope: string) {
  const [key] = useState(() => {
    const k = openKeys.get(scope) ?? crypto.randomUUID();
    openKeys.set(scope, k);
    return k;
  });
  return { key, done: () => void openKeys.delete(scope) };
}
