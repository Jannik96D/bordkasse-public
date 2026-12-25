// @vitest-environment happy-dom
/**
 * „Aktualisieren" darf nie wirkungslos sein: Der Reload kommt auch dann, wenn
 * der Browser den Worker-Wechsel nicht meldet oder die Seite beim Laden noch
 * keinen Controller hatte. Ohne Klick wird beim Erst-Install nie neu geladen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ServiceWorkerRegister, UPDATE_RELOAD_MS } from "@/components/service-worker-register";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
let sw: EventTarget & { controller: unknown; register: () => Promise<unknown> };
let registration: EventTarget & { waiting: unknown; installing: unknown };
const postMessage = vi.fn();
const reload = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  vi.stubEnv("NODE_ENV", "production");
  postMessage.mockClear();
  reload.mockClear();
  registration = Object.assign(new EventTarget(), { waiting: null as unknown, installing: null as unknown });
  sw = Object.assign(new EventTarget(), { controller: null as unknown, register: async () => registration });
  Object.defineProperty(navigator, "serviceWorker", { value: sw, configurable: true });
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const render = () => act(async () => root.render(h(ServiceWorkerRegister)));
const button = () => host.querySelector("button");
const changeController = () => act(async () => void sw.dispatchEvent(new Event("controllerchange")));

/** Neuer Worker wird bei offener Seite installiert. */
async function installUpdate() {
  const worker = Object.assign(new EventTarget(), { state: "installing", postMessage });
  registration.installing = worker;
  await act(async () => void registration.dispatchEvent(new Event("updatefound")));
  worker.state = "installed";
  await act(async () => void worker.dispatchEvent(new Event("statechange")));
}

describe("ServiceWorkerRegister", () => {
  it("lädt nach dem Klick auch ohne controllerchange neu und zeigt das an", async () => {
    sw.controller = {};
    registration.waiting = { postMessage };
    await render();
    await act(async () => button()!.click());

    expect(postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    expect(host.textContent).toContain("Wird aktualisiert");
    expect(button()!.disabled).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(UPDATE_RELOAD_MS));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("lädt nach dem Klick sofort neu, auch wenn die Seite ohne Controller geladen wurde", async () => {
    await render();
    await changeController(); // Erst-Install übernimmt per clients.claim()
    expect(reload).not.toHaveBeenCalled();
    sw.controller = {};
    await installUpdate();
    await act(async () => button()!.click());
    await changeController();
    expect(reload).toHaveBeenCalledTimes(1);
    // Langsames Netz: Das alte Dokument lebt weiter, der Timer darf den
    // laufenden Reload nicht abbrechen.
    await act(async () => void vi.advanceTimersByTime(UPDATE_RELOAD_MS));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("lädt nach einem Reload ohne Wechsel beim späten Wechsel nicht noch einmal ungefragt", async () => {
    sw.controller = {};
    registration.waiting = { postMessage };
    await render();
    await act(async () => button()!.click());
    await act(async () => void vi.advanceTimersByTime(UPDATE_RELOAD_MS));
    await changeController();
    expect(reload).toHaveBeenCalledTimes(1);

    // Neu geladene Seite: Der alte Worker ist noch aktiv und wechselt erst jetzt.
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    await changeController();
    expect(reload).toHaveBeenCalledTimes(1);

    // Beim nächsten Laden gilt wieder das normale Verhalten (Update in anderem Tab).
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    await changeController();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("lädt ohne Klick nicht von selbst neu, solange nur der Hinweis steht", async () => {
    sw.controller = {};
    registration.waiting = { postMessage };
    await render();
    await act(async () => void vi.advanceTimersByTime(UPDATE_RELOAD_MS * 10));
    expect(button()).not.toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });
});
