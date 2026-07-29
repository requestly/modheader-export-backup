/**
 * Locates and reads `chrome.storage.local` / `chrome.storage.sync` LevelDB stores
 * belonging to ModHeader, without needing the extension to be runnable.
 *
 * Chromium keeps extension storage at
 *   <user data dir>/<profile>/Local Extension Settings/<extension id>/
 * as a LevelDB whose values are JSON-encoded. ModHeader keeps its data under the
 * `profiles` key (plus `selectedProfileIndex`, `isPaused`, ...).
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ClassicLevel } from "classic-level";

import { looksLikeModHeaderProfiles } from "./modheader-format.mjs";

/** The id ModHeader ships under in each browser's store. */
const CHROME_WEB_STORE_ID = "idgpnmonknjnojddfkpgkljpfnnfcklj";
const EDGE_ADDONS_ID = "opgbiafapkbbnbnjcdomjaghbckfkglc";

/**
 * Default extension id per browser. Chromium forks all install from the Chrome
 * Web Store, so they share its id; only Edge has its own.
 */
export const DEFAULT_EXTENSION_IDS = {
  chrome: CHROME_WEB_STORE_ID,
  "chrome-beta": CHROME_WEB_STORE_ID,
  "chrome-dev": CHROME_WEB_STORE_ID,
  "chrome-canary": CHROME_WEB_STORE_ID,
  chromium: CHROME_WEB_STORE_ID,
  brave: CHROME_WEB_STORE_ID,
  vivaldi: CHROME_WEB_STORE_ID,
  opera: CHROME_WEB_STORE_ID,
  arc: CHROME_WEB_STORE_ID,
  dia: CHROME_WEB_STORE_ID,
  edge: EDGE_ADDONS_ID,
};

/** Any id we recognise outright. Unknown ids still get content-sniffed. */
const KNOWN_MODHEADER_IDS = new Set(Object.values(DEFAULT_EXTENSION_IDS));

const STORAGE_AREAS = [
  { dir: "Local Extension Settings", area: "local" },
  { dir: "Sync Extension Settings", area: "sync" },
];

const SKIPPED_PROFILE_DIRS = new Set(["System Profile", "Guest Profile"]);

/** Cheap content marker used before paying for a full LevelDB open. */
const SNIFF_MARKERS = ["respHeaders", "shortTitle"];
const SNIFF_MAX_BYTES = 32 * 1024 * 1024;

/** Chromium-family user data directories, per platform. */
export function browserRoots() {
  const home = os.homedir();
  const roots = [];
  const add = (browser, dir) => roots.push({ browser, dir });

  if (process.platform === "darwin") {
    const app = path.join(home, "Library", "Application Support");
    add("chrome", path.join(app, "Google", "Chrome"));
    add("chrome-beta", path.join(app, "Google", "Chrome Beta"));
    add("chrome-dev", path.join(app, "Google", "Chrome Dev"));
    add("chrome-canary", path.join(app, "Google", "Chrome Canary"));
    add("chromium", path.join(app, "Chromium"));
    add("edge", path.join(app, "Microsoft Edge"));
    add("brave", path.join(app, "BraveSoftware", "Brave-Browser"));
    add("vivaldi", path.join(app, "Vivaldi"));
    add("opera", path.join(app, "com.operasoftware.Opera"));
    add("arc", path.join(app, "Arc", "User Data"));
    add("dia", path.join(app, "Dia", "User Data"));
  } else if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    const roaming = process.env.APPDATA ?? path.join(home, "AppData", "Roaming");
    add("chrome", path.join(local, "Google", "Chrome", "User Data"));
    add("chrome-beta", path.join(local, "Google", "Chrome Beta", "User Data"));
    add("chrome-canary", path.join(local, "Google", "Chrome SxS", "User Data"));
    add("chromium", path.join(local, "Chromium", "User Data"));
    add("edge", path.join(local, "Microsoft", "Edge", "User Data"));
    add("brave", path.join(local, "BraveSoftware", "Brave-Browser", "User Data"));
    add("vivaldi", path.join(local, "Vivaldi", "User Data"));
    add("opera", path.join(roaming, "Opera Software", "Opera Stable"));
    add("arc", path.join(local, "Packages", "TheBrowserCompany.Arc_ttt1ap7aakyb4", "LocalCache", "Local", "Arc", "User Data"));
  } else {
    const config = process.env.XDG_CONFIG_HOME ?? path.join(home, ".config");
    add("chrome", path.join(config, "google-chrome"));
    add("chrome-beta", path.join(config, "google-chrome-beta"));
    add("chromium", path.join(config, "chromium"));
    add("edge", path.join(config, "microsoft-edge"));
    add("brave", path.join(config, "BraveSoftware", "Brave-Browser"));
    add("vivaldi", path.join(config, "vivaldi"));
    add("opera", path.join(config, "opera"));
  }

  return roots;
}

function isDir(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/** Profile directories inside a user data dir (`Default`, `Profile 1`, ...). */
function profileDirs(root) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && !SKIPPED_PROFILE_DIRS.has(entry.name))
    .filter((entry) => isDir(path.join(root, entry.name, "Local Extension Settings")) ||
      isDir(path.join(root, entry.name, "Sync Extension Settings")))
    .map((entry) => entry.name);
}

/**
 * The display names Chrome shows in its profile switcher, keyed by directory name.
 * Nobody knows their profile as "Profile 11", so this is what makes --profile
 * usable without first going digging in the filesystem.
 */
function profileNames(root) {
  const names = new Map();
  try {
    const state = JSON.parse(fs.readFileSync(path.join(root, "Local State"), "utf8"));
    for (const [dir, info] of Object.entries(state.profile?.info_cache ?? {})) {
      names.set(dir, { name: info.name || "", email: info.user_name || "" });
    }
  } catch {
    // No Local State, or unreadable - directory names still work.
  }
  return names;
}

/** Does this profile match what the user asked for, by directory, name, or email? */
function profileMatches(wanted, profile, info) {
  const candidates = [profile, info?.name, info?.email].filter(Boolean).map((s) => s.toLowerCase());
  return wanted.some((want) => candidates.includes(want.toLowerCase()));
}

/** Look for ModHeader's marker strings in the raw LevelDB files. */
function sniffModHeader(storeDir) {
  let files;
  try {
    files = fs.readdirSync(storeDir);
  } catch {
    return false;
  }
  let budget = SNIFF_MAX_BYTES;
  for (const file of files) {
    const full = path.join(storeDir, file);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size === 0) continue;
    budget -= stat.size;
    if (budget < 0) return false;
    let text;
    try {
      text = fs.readFileSync(full, "latin1");
    } catch {
      continue;
    }
    if (SNIFF_MARKERS.every((marker) => text.includes(marker))) return true;
  }
  return false;
}

/**
 * Every plausible ModHeader store on this machine.
 *
 * `browsers`, `profiles` and `extensionIds` narrow the scan; each is a list, and
 * omitting one means "any". An explicit `extensionIds` is trusted outright rather
 * than being content-sniffed, so a sideloaded or unpacked copy can be named
 * directly. `userDataDirs` adds extra Chromium user data directories, for people
 * running a browser with a custom --user-data-dir.
 */
export function findModHeaderStores({ browsers, profiles, extensionIds, userDataDirs = [] } = {}) {
  const stores = [];
  const roots = [
    ...browserRoots(),
    ...userDataDirs.map((dir) => ({ browser: path.basename(dir), dir: path.resolve(dir) })),
  ];

  for (const { browser, dir: root } of roots) {
    if (browsers && !browsers.includes(browser)) continue;
    if (!isDir(root)) continue;

    const names = profileNames(root);

    for (const profile of profileDirs(root)) {
      const info = names.get(profile);
      if (profiles && !profileMatches(profiles, profile, info)) continue;

      for (const { dir: areaDir, area } of STORAGE_AREAS) {
        const areaPath = path.join(root, profile, areaDir);
        if (!isDir(areaPath)) continue;

        for (const extensionId of fs.readdirSync(areaPath)) {
          const storeDir = path.join(areaPath, extensionId);
          if (!isDir(storeDir)) continue;

          if (extensionIds && !extensionIds.includes(extensionId)) continue;

          // An id the caller named explicitly is taken at face value; anything we
          // stumbled across has to look like ModHeader before we claim it.
          const known = KNOWN_MODHEADER_IDS.has(extensionId);
          if (!extensionIds && !known && !sniffModHeader(storeDir)) continue;

          stores.push({
            browser,
            profile,
            profileName: info?.name ?? "",
            profileEmail: info?.email ?? "",
            area,
            extensionId,
            path: storeDir,
            known,
          });
        }
      }
    }
  }

  return stores;
}

/**
 * Read a store's key/value pairs. The directory is copied first so this works
 * while the browser is running and never touches the live data.
 */
export async function readStore(storeDir) {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "modheader-export-"));
  const copy = path.join(tempRoot, "db");

  try {
    await fsp.cp(storeDir, copy, { recursive: true });
    // The live LOCK is meaningless in the copy, and its presence upsets nothing,
    // but removing it avoids any chance of inheriting a stale lock.
    await fsp.rm(path.join(copy, "LOCK"), { force: true });

    const db = new ClassicLevel(copy, { createIfMissing: false });
    await db.open();
    try {
      const data = {};
      for await (const [key, value] of db.iterator()) {
        try {
          data[key] = JSON.parse(value);
        } catch {
          data[key] = value;
        }
      }
      return data;
    } finally {
      await db.close();
    }
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  }
}

/**
 * Read a store and pull out ModHeader's profile list, or null if there isn't one.
 *
 * A sync store holds timestamp-keyed snapshots rather than a live `profiles` key.
 * ModHeader falls back to the newest of those when local storage has nothing
 * (`if (!result.profiles) { ...take the highest timestamp key... }`), so we do the
 * same - it is the difference between recovering a backup and reporting nothing.
 */
export async function readModHeaderProfiles(storeDir) {
  const data = await readStore(storeDir);

  if (looksLikeModHeaderProfiles(data.profiles)) {
    return {
      profiles: data.profiles,
      selectedProfileIndex: data.selectedProfileIndex ?? data.selectedProfile ?? 0,
      source: "profiles",
    };
  }

  const snapshotKeys = Object.keys(data)
    .filter((key) => /^\d+$/.test(key) && looksLikeModHeaderProfiles(data[key]))
    .sort((a, b) => Number(a) - Number(b));
  if (snapshotKeys.length > 0) {
    const newest = snapshotKeys[snapshotKeys.length - 1];
    return {
      profiles: data[newest],
      selectedProfileIndex: 0,
      source: `snapshot ${new Date(Number(newest)).toISOString()}`,
      snapshotCount: snapshotKeys.length,
    };
  }

  return null;
}
