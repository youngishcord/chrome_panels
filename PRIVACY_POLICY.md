# Privacy Policy — Start Menu

**Effective date:** 2026-01-01 (last updated: 2026-12)

Start Menu — extension for the Chrome browser ("the Extension") that creates a customizable
start page with site panels. The Extension is distributed as source code and is intended
for personal use.

## 1. Data we collect

We collect **no** personal data. The Extension has no servers, no analytics, no telemetry,
no advertising, and no third-party trackers.

## 2. Data the Extension stores

- **Locally on your device:** your start-page configuration (sites, panels, themes,
  background settings) is stored in the browser's local storage (chrome.storage.local)
  and IndexedDB (background images you add from disk). This data never leaves your device
  except as described below.
- **Google Drive (only if you enable sync):** when you sign in with your Google account,
  the Extension stores your configuration as a single JSON file (`start-menu.json`) in the
  app-specific folder of your Google Drive (`drive.appdata` scope). This folder is
  accessible only to this Extension: the file is invisible in your Drive UI, not visible
  to other applications or websites, and does not count toward your Drive storage quota.
- **Optional history permission:** only if you explicitly press "Collect from frequent
  sites", the Extension reads your browsing history to suggest frequently visited sites.
  The history is processed locally and is never stored or transmitted anywhere.

## 3. Data sharing

No data is shared with third parties. There is no data to sell, and none is collected.

## 4. Data retention and deletion

- Local data: deleted when you uninstall the Extension or clear browser data.
- Drive data: delete the file `start-menu.json` from the Extension's app data folder,
  or revoke the Extension's access at myaccount.google.com/permissions, or uninstall
  the Extension — then the file is no longer accessible.

## 5. Children

The Extension is not directed to children under 13 and collects no data from anyone.

## 6. Changes

Updates to this policy will be published at this page with a revised "Last updated" date.
