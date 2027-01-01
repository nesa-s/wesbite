# Krillion stats sync

This syncs your Krillion stats from the browser to the Growth page.

## Setup

1. In the Vercel project, add an environment variable named `KRILLION_SYNC_KEY`. Use a long random string. Enable it for Production, Preview, and Development.
2. Redeploy the site so the new env var is available to `/api/krillion`.
3. Install [Tampermonkey](https://www.tampermonkey.net/) or Violentmonkey in your browser.
4. Create a new userscript and paste the contents of `scripts/krillion-sync.user.js`.
5. Replace `PASTE_YOUR_KRILLION_SYNC_KEY_HERE` with the same `KRILLION_SYNC_KEY` value.
6. Open [https://krillion.io](https://krillion.io) and play or load the game. The script syncs on load, every 15 seconds, and when the tab becomes visible again.

The Growth page hides the Krillion section until a successful sync has stored stats.
