const KEY = "marginalia:offline-downloads-v1";

export function offlineDownloadsOn() {
  try {
    return window.localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

export function saveOfflineDownloads(on: boolean) {
  if (on) window.localStorage.removeItem(KEY);
  else window.localStorage.setItem(KEY, "off");
}

export function onOfflineDownloadsChange(changed: (on: boolean) => void) {
  const listen = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) changed(offlineDownloadsOn());
  };
  window.addEventListener("storage", listen);
  return () => window.removeEventListener("storage", listen);
}
