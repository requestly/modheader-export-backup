# modheader-export-backup

Recover your ModHeader profiles from the browser profile on disk — no working
extension required — in the exact JSON format ModHeader's own **Export → Download
JSON** produces, ready to import at
<https://app.requestly.io/import-from-modheader>.

```bash
npx modheader-backup-to-requestly
```

## Why this exists

In mid-2026 researchers found a dormant browsing-history collector inside ModHeader
7.0.18. Microsoft pulled it from Edge Add-ons on 3 June 2026 and Google pulled it from
the Chrome Web Store on 10 July 2026, across roughly 1.6 million installs.

That leaves a specific, awkward problem. Requestly can already import ModHeader's
export files — but producing one normally means opening ModHeader and clicking
**Export**, and the extension is now disabled or gone. The usual advice ("export your
data before uninstalling") arrives too late when a store removes an extension for you.

The data itself is still there. Chromium does not wipe an extension's storage when it
disables it. This reads that storage directly and reconstructs the export file the
extension would have written.

## How it works

Chromium keeps extension storage at:

```
<user data dir>/<profile>/Local Extension Settings/<extension id>/
```

That is a LevelDB whose values are JSON. ModHeader keeps its profiles under the
`profiles` key. So the job is four steps:

1. **Find the stores.** Walk every Chromium-family browser and every user profile
   inside it. Stores are matched by ModHeader's known extension ids, and any other
   store whose contents look like ModHeader's is picked up too — that is what makes
   sideloaded and unpacked copies work.
2. **Read them safely.** Each store is copied to a temp directory before it is opened,
   so this works while the browser is running and never touches your live data.
3. **Apply the extension's own load-time migration.** ModHeader upgrades pre-v2
   profiles when it loads them. Skipping this would silently drop filters and append
   modes for anyone whose profiles were last written by an old version.
4. **Apply the export transform** and write a bare JSON array of profiles — exactly
   what Requestly's `parseRulesFromModheader` expects.

If a store has no live `profiles` key, the newest timestamp-keyed snapshot from
`Sync Extension Settings` is used instead. That is the same fallback ModHeader itself
performs on startup, and it is what makes recovery possible when the live key is
already gone.

## Use it

```bash
npx modheader-backup-to-requestly
```

It lists every browser profile on the machine that has ModHeader data. Pick one with
the arrow keys, type where you want it (default `~/Downloads`), and it writes
`modheader-<browser>-<profile>.json` — then returns to the list so you can do the next
one. `Done` or `esc` exits.

```
Found 2 ModHeader backups. Which one?

  BROWSER  BROWSER PROFILE  MODHEADER PROFILES IN IT
❯ chrome   Testing          2 profiles: Profile 1, Profile 2
  edge     Person 2         1 profile: Profile 1  ✓ exported
  Done

up/down move · enter select · esc cancel
```

One row per browser profile: which browser, which of that browser's profiles, and what
ModHeader has stored in it.

Then open <https://app.requestly.io/import-from-modheader> and upload the files.

From a checkout: `npm install && npm start`, or double-click
`export-modheader.command` on macOS.

## Scripting it

The `export` command does the same thing without prompting:

```bash
npx modheader-backup-to-requestly export --browser chrome --profile Testing --output modheader.json
```

With no selection it writes one file per browser profile into `./modheader-export/`.

```
Usage: modheader-export [command] [options]

Commands:
  list                       Interactive picker (default with no arguments)
  export                     Non-interactive export driven by the flags below

Selection (all optional; omitting one means "any"):
  -b, --browser <name>       chrome, chrome-beta, chrome-dev, chrome-canary,
                             chromium, edge, brave, vivaldi, opera, arc, dia.
                             Repeatable.
  -p, --profile <name>       Browser profile, by the name you see in the profile
                             switcher ("Testing"), its signed-in email, or its
                             directory ("Default", "Profile 11"). Repeatable.
  -e, --extension-id <id>    Extension id to read. Defaults to the store id for
                             the browser, plus anything else whose contents look
                             like ModHeader. Repeatable.
  -u, --user-data-dir <path> Also scan this Chromium user data directory. Repeatable.

Output:
  -o, --output <file>        Write a single JSON file. Requires the selection to
                             match exactly one browser profile.
  -d, --out-dir <dir>        One file per browser profile (default: ./modheader-export)
      --stdout               Print JSON to stdout instead of writing files

Other:
      --keep-styles          Keep each profile's colours, like ModHeader's
                             "Keep styles" checkbox
  -l, --list                 Print the ModHeader stores found and exit
```

`--list` shows everything on the machine, which is the quickest way to find the
browser and profile names to pass:

```
$ npx modheader-backup-to-requestly --list
chrome / Profile 11 (Testing) / local  [ggdlfbgnckiobledjbhoofdahnpaceip] (detected by content)
  /Users/you/Library/Application Support/Google/Chrome/Profile 11/Local Extension Settings/...
edge / Default (Person 2, you@gmail.com) / local  [opgbiafapkbbnbnjcdomjaghbckfkglc]
  /Users/you/Library/Application Support/Microsoft Edge/Default/Local Extension Settings/...
```

Profile display names and emails come from Chrome's `Local State`, and `--profile`
accepts any of them, so you never have to work out that the profile you call "Testing"
lives in a directory called `Profile 11`.

The default extension id per browser is built in — every Chromium fork installs from
the Chrome Web Store (`idgpnmonknjnojddfkpgkljpfnnfcklj`), Edge has its own
(`opgbiafapkbbnbnjcdomjaghbckfkglc`). `--extension-id` is only needed for a sideloaded
or unpacked copy, and when given it is trusted without content-sniffing.

## Browser support

Every Chromium-family browser is scanned: Chrome (stable/beta/dev/canary), Chromium,
Edge, Brave, Vivaldi, Opera, Arc, and Dia, across all their user profiles. They share
the same on-disk layout, so adding another is one line in `browserRoots()`.

**Firefox is not supported.** It keeps `browser.storage.local` in an IndexedDB
`data.sqlite` under `storage/default/moz-extension+++<uuid>/`, a completely different
format from the Chromium LevelDB path this reads. Supporting it means a separate
reader, not a new entry in a list.

## Matching ModHeader's format

`src/modheader-format.mjs` is a direct port of two functions from ModHeader 7.0.18,
read out of the extension's own bundle:

- **`fixProfile` / `upgradeProfile`** — what the extension applies to everything it
  loads from storage, including migrating pre-v2 profiles (a profile-wide `appendMode`
  and a single tagged `filters` array) to the v2 shape (per-header append modes and
  per-kind filter lists). Requestly's importer only understands v2, and real profiles
  in the wild are still v1 — the sample found while building this was last written in
  2022.
- **`exportProfileHook`** — the export transform: drop the fields that only mean
  something to the installed copy (`profileId`, `liveProfile*`), drop `hideComment` and
  the colours, drop empty list fields, drop empty comments.

The export file is a bare JSON array of profiles.

### Verifying the format

`test/e2e-golden.mjs` runs the real extension in a throwaway Chrome profile, seeds it
with profiles (v2, legacy v1, and profiles carrying fields export is meant to strip),
asks the extension itself for its export payload through the exact call its "Download
JSON" dialog makes, then runs this exporter against the same on-disk storage and
compares.

```bash
npx @puppeteer/browsers install chrome@stable --path .work/browsers
git clone https://github.com/T1sts/ModHeader-Clean.git .work/ModHeader-Clean
npm test
```

The comparison is semantic, not byte-for-byte: Chrome's storage layer stores object
keys sorted, so anything rebuilt from disk loses ModHeader's in-memory key insertion
order. Key order carries no meaning in JSON and the importer does not care, but it
means "identical bytes" is not an achievable bar. The test reports which one it got.

Two caveats worth knowing:

- Chrome 137+ ignores `--load-extension`, hence the Chrome for Testing build.
- The store version of ModHeader is gone, so the test uses a third-party fork with the
  tracking SDK removed. **26 of its 31 files fail Google's signed-hash check**, so it
  is genuinely modified and only ever runs in a throwaway profile. If you have the
  original package, pass its path: `node test/e2e-golden.mjs /path/to/modheader`.

The independent corroboration that the format is right is on the Requestly side:
`parseRulesFromModheader` and its test fixture expect exactly this shape.

## Building test configs by hand

```bash
./testbed.command            # opens an isolated Chrome with ModHeader loaded
./testbed.command --export   # exports whatever you built in it
```

The first run downloads Chrome for Testing and clones the extension. The browser
profile persists at `.work/testbed-profile`, so configs survive between runs, and
`--export` only scans that profile. ModHeader's options page opens on launch, so its
own **Export → Download JSON** is available for comparing against this tool's output.

Same warning as above: that build is a third-party fork. Keep it in the throwaway
profile.

## Development

```bash
npm install
npm start          # the interactive CLI
npm test           # the golden-format end-to-end test
```

| File | What it does |
| --- | --- |
| `src/cli.mjs` | Argument parsing, `list` / `export` commands |
| `src/interactive.mjs` | The picker loop |
| `src/prompt.mjs` | Arrow-key select and line input, no dependencies |
| `src/collect.mjs` | Discovery and read pipeline, output naming |
| `src/chromium-storage.mjs` | Browser roots, store discovery, LevelDB reads |
| `src/modheader-format.mjs` | The port of ModHeader's own migrate/export logic |

The only runtime dependency is `classic-level`, for reading Chromium's LevelDB.

## A note on your data

Exported files contain whatever your ModHeader profiles contained, which for a lot of
people means `Authorization` headers and session cookies. They are ordinary JSON on
disk — treat them like credentials, and do not commit them. This repo's `.gitignore`
covers the default output locations.

Nothing is ever written to the browser profile; stores are copied before being read.

## License

MIT
