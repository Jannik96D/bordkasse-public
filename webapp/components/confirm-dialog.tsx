"use client";

import { useCallback, useId, useRef, useState } from "react";
import { Modal } from "@/components/modal";
import { cn } from "@/lib/utils";
import { matchesTripName } from "@/lib/trip-name";

/**
 * Bestätigungs-Dialog statt nativem `window.confirm()` — markenkonform,
 * barrierefrei (role="alertdialog", Fokus-Trap via Modal) und mit klarem
 * Konsequenz-Text. Initialer Fokus liegt bewusst auf „Abbrechen" (erstes
 * fokussierbares Element), nicht auf dem destruktiven Button. Mit `requireName`
 * liegt er auf dem Eingabefeld, der Bestätigen-Button bleibt bis zur passenden
 * Eingabe gesperrt.
 *
 * Benutzung über den `useConfirm()`-Hook (promise-basiert):
 *
 *   const { confirm, confirmDialog } = useConfirm();
 *   // im Handler:
 *   if (!(await confirm({ title: "…", body: "…", danger: true }))) return;
 *   // im JSX:
 *   {confirmDialog}
 */

export type ConfirmOptions = {
  title: string;
  /** Konsequenz-Text — was passiert beim Bestätigen. */
  body: string;
  /** Beschriftung des Bestätigen-Buttons. Default „Bestätigen". */
  confirmLabel?: string;
  /** Beschriftung des Abbrechen-Buttons. Default „Abbrechen". */
  cancelLabel?: string;
  /** Rot eingefärbter Bestätigen-Button für destruktive Aktionen. */
  danger?: boolean;
  /** Dieser Name muss zur Bestätigung eingetippt werden (endgültiges Löschen). */
  requireName?: string;
};

type PendingConfirm = ConfirmOptions & { resolve: (ok: boolean) => void };

export function useConfirm() {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  // Ref auf den aktuellen resolve, damit Schließen ohne Entscheidung als
  // „abgebrochen" (false) auflöst und keine hängende Promise zurücklässt.
  const resolveRef = useRef<((ok: boolean) => void) | null>(null);

  const confirm = useCallback((opts: ConfirmOptions): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      resolveRef.current = resolve;
      setPending({ ...opts, resolve });
    });
  }, []);

  const settle = useCallback((ok: boolean) => {
    resolveRef.current?.(ok);
    resolveRef.current = null;
    setPending(null);
  }, []);

  // Stabil halten: Modal setzt bei neuem onClose den Fokus zurück, das würde
  // beim Tippen des Namens stören (z. B. bei einem Realtime-Refresh).
  const cancel = useCallback(() => settle(false), [settle]);

  const confirmDialog = pending ? (
    <ConfirmDialog
      options={pending}
      onConfirm={() => settle(true)}
      onCancel={cancel}
    />
  ) : null;

  return { confirm, confirmDialog };
}

function ConfirmDialog({
  options,
  onConfirm,
  onCancel,
}: {
  options: ConfirmOptions;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const bodyId = useId();
  const { title, body, confirmLabel = "Bestätigen", cancelLabel = "Abbrechen", danger, requireName } = options;
  const inputId = useId();
  const [typed, setTyped] = useState("");
  const blocked = requireName !== undefined && !matchesTripName(typed, requireName);

  return (
    <Modal
      role="alertdialog"
      labelledBy={titleId}
      describedBy={bodyId}
      onClose={onCancel}
      className="flex max-h-[90dvh] w-full max-w-sm flex-col overflow-y-auto gap-4 rounded-lg border border-rule bg-paper p-5 shadow-xl outline-none"
    >
      <div>
        <h2 id={titleId} className="text-lg font-bold text-primary">
          {title}
        </h2>
        <p id={bodyId} className="mt-2 text-sm text-ink-soft">
          {body}
        </p>
      </div>
      {requireName !== undefined && (
        <div>
          <label htmlFor={inputId} className="block text-sm text-ink">
            Zum Bestätigen <strong className="select-text break-words">{requireName}</strong> eingeben
          </label>
          <input
            id={inputId}
            type="text"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            className="mt-2 min-h-touch w-full rounded-md border border-rule bg-paper px-3 py-2 text-base text-ink focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
        </div>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        {/* Abbrechen zuerst im DOM → erhält den initialen Fokus (Modal fokussiert
            das erste fokussierbare Element). Auf Desktop steht der Bestätigen-
            Button rechts (sm:justify-end), auf Mobile gestapelt darunter. */}
        <button
          type="button"
          onClick={onCancel}
          className="min-h-touch rounded-md border border-rule bg-paper px-4 py-2 text-sm font-medium text-ink hover:bg-paper-soft"
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={blocked}
          className={cn(
            "min-h-touch rounded-md px-4 py-2 text-sm font-medium text-paper disabled:opacity-50",
            danger ? "bg-danger hover:bg-danger/90" : "bg-primary hover:bg-navy-dark",
          )}
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
