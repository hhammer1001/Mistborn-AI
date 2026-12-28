import { useEffect, useState } from "react";
import { useRegisterSW } from "virtual:pwa-register/react";

const CHECK_EVERY_MS = 5 * 60_000;

/** Top-right banner that appears when a new service-worker bundle has been
 *  downloaded but not activated. Clicking the button calls updateSW(true)
 *  which swaps the SW in and reloads the page. We intentionally don't auto-
 *  apply so a mid-game reload never surprises the player.
 *
 *  Browsers only look for a new version on page load, so while the menu is
 *  up this also checks when it opens, every few minutes, and whenever the
 *  player comes back to the tab. */
export function PWAUpdatePrompt() {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration>();
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, reg) {
      setRegistration(reg);
    },
    onRegisterError(err) {
      console.error("SW registration failed:", err);
    },
  });

  useEffect(() => {
    if (!registration) return;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      // Fails while offline; the next check tries again.
      registration.update().catch(() => {});
    };
    check();
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [registration]);

  // A page open since the very first visit isn't run by the service worker, so
  // a new version there can activate without waiting and the plugin says
  // nothing. (No active worker yet means this is the first install itself.)
  useEffect(() => {
    if (!registration) return;
    const onUpdateFound = () => {
      const incoming = registration.installing;
      if (!incoming || !registration.active || navigator.serviceWorker.controller) return;
      incoming.addEventListener("statechange", () => {
        if (incoming.state === "activated") setNeedRefresh(true);
      });
    };
    onUpdateFound(); // a download may already be under way
    registration.addEventListener("updatefound", onUpdateFound);
    return () => registration.removeEventListener("updatefound", onUpdateFound);
  }, [registration, setNeedRefresh]);

  const reload = () => {
    // The plugin reloads when the new version takes over the page, which
    // never happens on a page the service worker isn't running.
    if (!navigator.serviceWorker.controller) {
      const waiting = registration?.waiting;
      if (!waiting) {
        window.location.reload();
        return;
      }
      waiting.addEventListener("statechange", () => {
        if (waiting.state === "activated") window.location.reload();
      });
    }
    void updateServiceWorker(true);
  };

  if (!needRefresh) return null;

  return (
    <div className="pwa-update-prompt" role="status" aria-live="polite">
      <span className="pwa-update-prompt-text">New version available</span>
      <button
        type="button"
        className="pwa-update-prompt-btn"
        onClick={reload}
      >
        Reload
      </button>
      <button
        type="button"
        className="pwa-update-prompt-dismiss"
        aria-label="Dismiss"
        onClick={() => setNeedRefresh(false)}
      >
        ×
      </button>
    </div>
  );
}
