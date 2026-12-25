"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";

// So lange warten wir nach „Aktualisieren" auf den Wechsel, dann lädt die Seite
// selbst neu.
export const UPDATE_RELOAD_MS = 3000;

// Merkt sich über den Reload hinweg, dass der Wechsel noch aussteht (pro Tab).
const PENDING_KEY = "bordkasse:update-pending";

function setPending() {
  try {
    sessionStorage.setItem(PENDING_KEY, "1");
  } catch {
    // Ohne Speicher bleibt nur das bisherige Verhalten.
  }
}

function takePending(): boolean {
  try {
    const pending = sessionStorage.getItem(PENDING_KEY) !== null;
    sessionStorage.removeItem(PENDING_KEY);
    return pending;
  } catch {
    return false;
  }
}

/**
 * Registriert den Service Worker für Offline-Caching der App-Shell und
 * zeigt einen Update-Prompt, wenn eine neue SW-Version verfügbar ist.
 *
 * Im Dev-Modus wird der SW deregistriert, damit Hot-Reload und SSR
 * nicht durch Cache-Reste verfälscht werden.
 */
export function ServiceWorkerRegister() {
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);
  const [updating, setUpdating] = useState(false);
  const updateRequested = useRef(false);
  const reloading = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

    // Persistenten Speicher anfragen (best effort, läuft auch im Dev). Verringert
    // die Gefahr, dass der Browser Cache/IndexedDB räumt — greift v. a. auf
    // Chromium und der installierten iOS-PWA. Auf iOS-Safari-Tabs liefert WebKit
    // meist `false` (kein echter Schutz vor der 7-Tage-Eviction → echte Abhilfe
    // ist die Installation als App, siehe components/install-hint.tsx).
    const storage = navigator.storage;
    if (storage && typeof storage.persist === "function") {
      storage.persist().then(
        (granted) => {
          if (process.env.NODE_ENV !== "production") {
            console.debug("[storage] persist granted:", granted);
          }
        },
        () => {},
      );
    }

    if (process.env.NODE_ENV !== "production") {
      navigator.serviceWorker.getRegistrations().then((regs) => {
        regs.forEach((r) => r.unregister());
      });
      return;
    }

    let cancelled = false;
    // Gab es beim Laden schon einen Controller? Nur dann ist ein späterer
    // controllerchange ein echter Update-Wechsel (→ Reload). Beim ALLERERSTEN
    // Install übernimmt der Worker per clients.claim() die offene Seite und
    // löst ebenfalls controllerchange aus — dann wollen wir NICHT neu laden.
    const hadController = !!navigator.serviceWorker.controller;
    // Hat diese Seite schon für das Update neu geladen und der Worker wechselt
    // erst jetzt, wäre ein weiterer Reload unnötig und könnte Eingaben kosten.
    const alreadyReloaded = takePending();

    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then((registration) => {
        if (cancelled) return;

        // Bei initialem Load: gibt es bereits einen wartenden Worker?
        if (registration.waiting && navigator.serviceWorker.controller) {
          setWaitingWorker(registration.waiting);
        }

        // Neue Version wird gerade installiert.
        registration.addEventListener("updatefound", () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (installing.state === "installed" && navigator.serviceWorker.controller) {
              setWaitingWorker(installing);
            }
          });
        });
      })
      .catch((err) => {
        console.error("Service Worker Registration fehlgeschlagen:", err);
      });

    // Reload erst, wenn der NEUE Worker tatsächlich übernimmt (nach Klick auf
    // "Aktualisieren" → SKIP_WAITING). Der hadController-Guard verhindert den
    // störenden Reload beim Erst-Install; nach einem Klick gilt er nicht.
    const onControllerChange = () => {
      if (!updateRequested.current && (!hadController || alreadyReloaded)) return;
      if (reloading.current) return;
      reloading.current = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);

    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
    };
  }, []);

  // Der Browser meldet den Wechsel nicht immer: Solange der alte Worker noch
  // eine Anfrage bearbeitet, wartet der neue weiter, und ein schon ersetzter
  // Worker reagiert gar nicht. Der Knopf bliebe dann wirkungslos. Der Reload
  // beendet offene Anfragen der Seite, danach kann der neue Worker übernehmen.
  useEffect(() => {
    if (!updating) return;
    const timer = setTimeout(() => {
      // Läuft der Reload schon, würde ein zweiter ihn bei langsamem Netz abbrechen.
      if (reloading.current) return;
      reloading.current = true;
      setPending();
      window.location.reload();
    }, UPDATE_RELOAD_MS);
    return () => clearTimeout(timer);
  }, [updating]);

  function applyUpdate() {
    updateRequested.current = true;
    setUpdating(true);
    waitingWorker?.postMessage({ type: "SKIP_WAITING" });
  }

  if (!waitingWorker) return null;

  return (
    <div className="fixed inset-x-0 bottom-20 z-50 mx-auto flex max-w-sm items-center justify-between gap-3 rounded-md border border-primary bg-paper px-4 py-3 text-sm shadow-lg">
      <span role="status">{updating ? "Wird aktualisiert …" : "Neue Version verfügbar."}</span>
      <button
        type="button"
        onClick={applyUpdate}
        disabled={updating}
        className="flex min-h-touch items-center gap-1 rounded bg-primary px-3 py-1.5 text-xs font-medium text-paper hover:bg-navy-dark disabled:opacity-60"
      >
        <RefreshCw className={`h-3 w-3${updating ? " animate-spin" : ""}`} aria-hidden="true" />
        Aktualisieren
      </button>
    </div>
  );
}
