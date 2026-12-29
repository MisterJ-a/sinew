import { useSyncExternalStore } from "react";

/// Which browser opens links to a local dev server (localhost). Other links
/// always go to the default browser.
const KEY = "sinew.localLinksInHelium";
const EVENT = "sinew:local-links-changed";

export function localLinksInHelium(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setLocalLinksInHelium(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    // Without storage the choice simply does not stick.
  }
  window.dispatchEvent(new CustomEvent(EVENT));
}

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function useLocalLinksInHelium(): boolean {
  return useSyncExternalStore(subscribe, localLinksInHelium, () => false);
}
