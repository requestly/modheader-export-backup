/** Shared discovery/read pipeline used by both the flag-driven and interactive CLIs. */

/**
 * Where these files are meant to go. ModHeader cannot be reinstalled from the
 * stores, so an export on its own leaves people stuck - the import page is the
 * point of the exercise, not an afterthought.
 */
export const IMPORT_URL = "https://app.requestly.io/import-from-modheader";

export function nextSteps(files) {
  const what = files.length === 1 ? "this file" : "these files";
  return [
    `ModHeader has been removed from the Chrome and Edge stores. Requestly is a`,
    `free alternative that imports ${what} directly - each ModHeader profile`,
    `becomes a Requestly group, with its headers, redirects and filters:`,
    ``,
    `  ${IMPORT_URL}`,
  ].join("\n");
}

import fs from "node:fs";
import path from "node:path";

import { findModHeaderStores, readModHeaderProfiles } from "./chromium-storage.mjs";
import { exportProfiles } from "./modheader-format.mjs";

/** e.g. `chrome / Profile 11 (Testing) / local` - the name is what the user recognises. */
export function describe(store) {
  const label = [store.profileName, store.profileEmail].filter(Boolean).join(", ");
  const profile = label ? `${store.profile} (${label})` : store.profile;
  return `${store.browser} / ${profile} / ${store.area}`;
}

/**
 * Read every matching store, one result per browser profile.
 *
 * `local` holds the live profiles; the `sync` area only holds timestamped backups,
 * so it is a fallback for a profile rather than a second export of it.
 */
export async function collect(selection = {}, { onError } = {}) {
  const stores = findModHeaderStores(selection);

  const byProfile = new Map();
  for (const store of stores) {
    const key = `${store.browser} ${store.profile} ${store.extensionId}`;
    if (!byProfile.has(key)) byProfile.set(key, []);
    byProfile.get(key).push(store);
  }

  const results = [];
  for (const group of byProfile.values()) {
    group.sort((a, b) => (a.area === "local" ? -1 : 1));
    for (const store of group) {
      let data;
      try {
        data = await readModHeaderProfiles(store.path);
      } catch (error) {
        onError?.(store, error);
        continue;
      }
      if (!data) continue;
      results.push({ store, ...data });
      break;
    }
  }

  return { stores, results };
}

const slug = (text) =>
  String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "unknown";

/**
 * Name the file after where it came from, e.g. `modheader-chrome-testing.json`.
 *
 * ModHeader names its own downloads after the profile titles inside, which is no
 * use here: those titles default to "Profile 1", so exporting two browsers in a row
 * produces two files with the same name and nothing to tell them apart.
 */
export function exportFileName(result) {
  const { store } = result;
  const profile = slug(store.profileName || store.profile);
  const backup = result.source === "profiles" ? "" : "-backup";
  return `modheader-${slug(store.browser)}-${profile}${backup}.json`;
}

/** Never silently overwrite someone's earlier export. */
export function uniquePath(target) {
  if (!fs.existsSync(target)) return target;
  const dir = path.dirname(target);
  const ext = path.extname(target);
  const base = path.basename(target, ext);
  for (let n = 2; ; n++) {
    const candidate = path.join(dir, `${base} (${n})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
}

/**
 * Write one result out. `destination` is either an explicit `.json` file or a
 * directory to drop a ModHeader-named file into.
 */
export function writeExport(result, destination, { keepStyles = false, overwrite = false } = {}) {
  const exported = exportProfiles(result.profiles, { keepStyles });

  const asFile = destination.toLowerCase().endsWith(".json");
  const target = asFile
    ? path.resolve(destination)
    : path.join(path.resolve(destination), exportFileName(result));

  fs.mkdirSync(path.dirname(target), { recursive: true });
  const finalTarget = overwrite ? target : uniquePath(target);
  fs.writeFileSync(finalTarget, JSON.stringify(exported));
  return finalTarget;
}
