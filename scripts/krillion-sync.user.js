// ==UserScript==
// @name         Krillion → nesashamdasani.com sync
// @match        https://krillion.io/*
// @grant        GM_xmlhttpRequest
// @connect      nesashamdasani.com
// @run-at       document-idle
// ==/UserScript==

const SYNC_URL = "https://nesashamdasani.com/api/krillion";
const SYNC_KEY = "PASTE_YOUR_KRILLION_SYNC_KEY_HERE";
const STATS_KEY = "krillion:stats:v1";
const LAST_SYNC_KEY = "krillion-site-sync:last";
const PLACEHOLDER_KEY = "PASTE_YOUR_KRILLION_SYNC_KEY_HERE";
const POLL_MS = 15000;

function readStats() {
  try {
    const raw = localStorage.getItem(STATS_KEY);
    if (!raw) {
      return null;
    }
    return { raw, parsed: JSON.parse(raw) };
  } catch {
    console.log("[krillion-sync] could not read local stats");
    return null;
  }
}

function signatureFor(stats) {
  return `${stats.gamesPlayed ?? ""}:${stats.lastPlayedDate ?? ""}:${stats.totalScore ?? ""}`;
}

function syncIfNeeded() {
  if (SYNC_KEY === PLACEHOLDER_KEY) {
    return;
  }

  const stats = readStats();
  if (!stats) {
    return;
  }

  const signature = signatureFor(stats.parsed);
  if (localStorage.getItem(LAST_SYNC_KEY) === signature) {
    return;
  }

  GM_xmlhttpRequest({
    method: "POST",
    url: SYNC_URL,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${SYNC_KEY}`,
    },
    data: stats.raw,
    onload(response) {
      if (response.status >= 200 && response.status < 300) {
        localStorage.setItem(LAST_SYNC_KEY, signature);
        console.log("[krillion-sync] synced");
        return;
      }
      console.log("[krillion-sync] sync failed", response.status);
    },
    onerror() {
      console.log("[krillion-sync] sync failed");
    },
  });
}

syncIfNeeded();
setInterval(syncIfNeeded, POLL_MS);
window.addEventListener("storage", syncIfNeeded);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    syncIfNeeded();
  }
});
