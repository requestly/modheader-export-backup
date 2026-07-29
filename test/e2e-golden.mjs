/**
 * End-to-end check: run the real ModHeader extension in a throwaway Chrome
 * profile, seed it with profiles, ask the extension itself to produce its export
 * JSON, then run our exporter against the same on-disk storage and compare.
 *
 * Usage: node test/e2e-golden.mjs <path-to-unpacked-extension>
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { findModHeaderStores, readModHeaderProfiles } from "../src/chromium-storage.mjs";
import { exportProfiles } from "../src/modheader-format.mjs";

/**
 * Chrome 137+ ignores --load-extension, so this needs a Chrome for Testing build:
 *   npx @puppeteer/browsers install chrome@stable --path .work/browsers
 */
function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const root = path.resolve(".work/browsers/chrome");
  if (!fs.existsSync(root)) throw new Error(`No Chrome for Testing under ${root}`);
  for (const build of fs.readdirSync(root)) {
    const candidates = [
      path.join(root, build, "chrome-mac-arm64", "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
      path.join(root, build, "chrome-mac-x64", "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
      path.join(root, build, "chrome-linux64", "chrome"),
      path.join(root, build, "chrome-win64", "chrome.exe"),
    ];
    const found = candidates.find((candidate) => fs.existsSync(candidate));
    if (found) return found;
  }
  throw new Error(`No Chrome for Testing binary under ${root}`);
}

const CHROME = findChrome();
const PORT = 9333;
const EXTENSION = path.resolve(process.argv[2] ?? ".work/ModHeader-Clean");

/** Profiles covering v2, legacy v1, and the fields export is supposed to strip. */
const SEED_PROFILES = [
  {
    version: 2,
    title: "Basic Auth",
    shortTitle: "B",
    hideComment: true,
    backgroundColor: "#123456",
    textColor: "#ffffff",
    headers: [
      { enabled: true, name: "Authorization", value: "Bearer abc123", comment: "staging token" },
      { enabled: false, name: "X-Debug", value: "1", comment: "" },
    ],
    respHeaders: [{ enabled: true, name: "Access-Control-Allow-Origin", value: "*", comment: "" }],
    cookieHeaders: [],
    setCookieHeaders: [],
    cspHeaders: [],
    urlReplacements: [
      { enabled: true, name: "https://prod.example.com", value: "https://staging.example.com", comment: "" },
    ],
    urlFilters: [{ enabled: true, urlRegex: ".*://.*\\.example\\.com/.*", comment: "" }],
    excludeUrlFilters: [],
    resourceFilters: [{ enabled: true, resourceType: ["xmlhttprequest", "main_frame"], comment: "" }],
    initiatorDomainFilters: [],
    tabFilters: [],
    tabGroupFilters: [],
    windowFilters: [],
    timeFilters: [],
  },
  {
    // Fields that only mean something to the installed copy - export must drop them.
    version: 2,
    title: "Shared Profile",
    shortTitle: "S",
    hideComment: false,
    profileId: "abc-123",
    liveProfileUrl: "https://modheader.com/profile/abc-123",
    liveProfileStatus: "active",
    liveProfileLastSyncTimestamp: 1700000000000,
    backgroundColor: "#654321",
    textColor: "#ffffff",
    headers: [{ enabled: true, name: "X-Shared", value: "yes", comment: "keep me" }],
    respHeaders: [],
    headersAutocomplete: { autocompleteName: [], autocompleteValue: [] },
    cookieHeaders: [],
    setCookieHeaders: [],
    cspHeaders: [],
    urlReplacements: [],
    urlFilters: [],
    excludeUrlFilters: [],
    resourceFilters: [],
    initiatorDomainFilters: [],
    tabFilters: [],
    tabGroupFilters: [],
    windowFilters: [],
    timeFilters: [],
  },
  {
    // Legacy v1 shape: no `version`, profile-wide appendMode, tagged `filters`.
    title: "Legacy Profile",
    shortTitle: "3",
    hideComment: true,
    appendMode: "comma",
    sendEmptyHeader: true,
    backgroundColor: "#0a0a0a",
    textColor: "#ffffff",
    headers: [{ enabled: true, name: "X-Legacy", value: "old", comment: "" }],
    respHeaders: [{ enabled: true, name: "X-Legacy-Resp", value: "old", comment: "" }],
    urlReplacements: [],
    filters: [
      { type: "urls", enabled: true, urlRegex: ".*://legacy\\.example\\.com/.*", resourceType: [] },
      { type: "excludeUrls", enabled: true, urlRegex: ".*/health.*", resourceType: [] },
      { type: "types", enabled: true, urlRegex: "ignored", resourceType: ["script"] },
    ],
  },
];

/** Chrome derives an unpacked extension's id from sha256(absolute path), hex mapped a-p. */
function unpackedExtensionId(extensionPath) {
  const digest = createHash("sha256").update(extensionPath, "utf8").digest("hex").slice(0, 32);
  return [...digest].map((c) => String.fromCharCode(parseInt(c, 16) + 97)).join("");
}

/* ---------- minimal CDP client ---------- */

async function cdpTargets() {
  const response = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return response.json();
}

function connect(wsUrl) {
  const socket = new WebSocket(wsUrl);
  const pending = new Map();
  let nextId = 1;

  const ready = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });

  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
    else waiter.resolve(message.result);
  });

  return {
    ready,
    send(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    close: () => socket.close(),
  };
}

async function evaluate(client, expression) {
  const result = await client.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? "evaluation failed");
  }
  return result.result.value;
}

async function waitFor(label, fn, { attempts = 60, delay = 500 } = {}) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(delay);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

/** JSON with object keys sorted, so two payloads compare regardless of key order. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

/* ---------- the test ---------- */

async function main() {
  if (!fs.existsSync(path.join(EXTENSION, "manifest.json"))) {
    throw new Error(`No unpacked extension at ${EXTENSION}`);
  }

  const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "modheader-e2e-"));
  console.log(`Chrome profile: ${userDataDir}`);

  const chrome = spawn(
    CHROME,
    [
      `--user-data-dir=${userDataDir}`,
      `--remote-debugging-port=${PORT}`,
      `--load-extension=${EXTENSION}`,
      `--disable-extensions-except=${EXTENSION}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-sync",
      "--headless=new",
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  let failure;
  try {
    // An unpacked extension's id is derived from its absolute path, so we can
    // compute it rather than guess which chrome-extension:// target is ours.
    const extensionId = unpackedExtensionId(EXTENSION);
    console.log(`Extension id: ${extensionId}`);
    await waitFor("the browser to accept connections", () => cdpTargets());

    // Open the options page: it owns the profile store and the export code path.
    const optionsUrl = `chrome-extension://${extensionId}/src/app_v1.html`;
    await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(optionsUrl)}`, {
      method: "PUT",
    });

    const optionsTarget = await waitFor("the options page", async () => {
      const targets = await cdpTargets();
      return targets.find((t) => t.url === optionsUrl && t.type === "page");
    });

    let client = connect(optionsTarget.webSocketDebuggerUrl);
    await client.ready;
    await client.send("Runtime.enable");

    // Seed storage, then reload so the extension loads and fixes the profiles the
    // same way it would for a real user.
    await evaluate(
      client,
      `chrome.storage.local.set(${JSON.stringify({
        profiles: SEED_PROFILES,
        selectedProfileIndex: 0,
        selectedProfile: 0,
      })})`
    );
    await evaluate(client, "location.reload()");
    client.close();
    await sleep(3000);

    const reloaded = await waitFor("the options page to come back", async () => {
      const targets = await cdpTargets();
      return targets.find((t) => t.url === optionsUrl && t.type === "page");
    });
    client = connect(reloaded.webSocketDebuggerUrl);
    await client.ready;
    await client.send("Runtime.enable");

    // The background worker upgrades pre-v2 profiles and writes them back
    // (`fixProfiles(profiles)` then save). Wait for that to land, otherwise we'd
    // be comparing against a half-loaded state a real user never sees.
    await waitFor("the extension to finish upgrading stored profiles", async () =>
      evaluate(
        client,
        `chrome.storage.local.get('profiles')
           .then(r => (r.profiles ?? []).every(p => p.version === 2))`
      )
    );

    // The page may still hold the copy it loaded before that upgrade landed, so
    // reload once more and re-attach before reading its profile store.
    await evaluate(client, "location.reload()");
    client.close();
    await sleep(3000);
    const settled = await waitFor("the options page to reload", async () => {
      const targets = await cdpTargets();
      return targets.find((t) => t.url === optionsUrl && t.type === "page");
    });
    client = connect(settled.webSocketDebuggerUrl);
    await client.ready;
    await client.send("Runtime.enable");

    // Ask the extension for its own export payload, through the exact call the
    // "Download JSON" dialog makes.
    const golden = await waitFor("the extension's export payload", async () => {
      return evaluate(
        client,
        `(async () => {
           // Walk the page's module graph to find the profile-hook chunk, whose
           // hashed filename changes between builds.
           const seen = new Set();
           const queue = [...document.querySelectorAll('script[type=module]')].map(s => s.src);
           let hookUrl = null;
           while (queue.length && !hookUrl) {
             const url = queue.shift();
             if (!url || seen.has(url)) continue;
             seen.add(url);
             if (/profile-hook.*\\.js$/.test(url)) { hookUrl = url; break; }
             const source = await (await fetch(url)).text();
             for (const match of source.matchAll(/["']([^"']*\\.js)["']/g)) {
               queue.push(new URL(match[1], url).href);
             }
           }
           if (!hookUrl) throw new Error('profile-hook chunk not found in the module graph');
           // Same module instance the page already loaded, so its hooks are wired up.
           const mod = await import(hookUrl);
           let profiles;
           mod.p.subscribe(v => { profiles = v; })();
           if (!profiles || !profiles.length) return null;
           return JSON.stringify(await Promise.all(profiles.map(p => mod.W(p, { keepStyles: false }))));
         })()`
      );
    });
    client.close();

    console.log(`Extension produced ${JSON.parse(golden).length} profile(s)`);

    // Flush LevelDB by shutting Chrome down cleanly before reading it.
    chrome.kill("SIGTERM");
    await sleep(3000);

    const stores = findModHeaderStores({ userDataDirs: [userDataDir] }).filter((store) =>
      store.path.startsWith(userDataDir)
    );
    if (stores.length === 0) throw new Error("exporter did not find the throwaway profile's store");
    const local = stores.find((store) => store.area === "local") ?? stores[0];
    console.log(`Exporter found: ${local.browser}/${local.profile}/${local.area} [${local.extensionId}]`);

    const data = await readModHeaderProfiles(local.path);
    if (!data) throw new Error("exporter read the store but found no profiles");
    const ours = JSON.stringify(exportProfiles(data.profiles, { keepStyles: false }));

    // Chrome's storage layer stores object keys sorted, so anything rebuilt from
    // disk loses ModHeader's in-memory key insertion order. Key order carries no
    // meaning in JSON, so the bar is semantic equality; byte equality is reported
    // when we happen to get it.
    if (canonical(JSON.parse(ours)) === canonical(JSON.parse(golden))) {
      const identical = ours === golden;
      console.log(
        `\nPASS - matches the extension's own export${identical ? " byte for byte" : " (key order differs only)"}`
      );
    } else {
      failure = true;
      console.log("\nFAIL - output differs from the extension's own export");
      const outDir = path.resolve("test/artifacts");
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, "golden.json"), JSON.stringify(JSON.parse(golden), null, 2));
      fs.writeFileSync(path.join(outDir, "ours.json"), JSON.stringify(JSON.parse(ours), null, 2));
      console.log(`Wrote ${outDir}/golden.json and ${outDir}/ours.json`);
    }
  } finally {
    chrome.kill("SIGKILL");
    await fsp.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }

  if (failure) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
