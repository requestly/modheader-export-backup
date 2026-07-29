# modheader-backup-to-requestly

Exports ModHeader profiles straight out of the browser profile on disk, in the same
JSON format ModHeader's own **Export → Download JSON** produces, so they can be
imported at <https://app.requestly.io/import-from-modheader>.

ModHeader was pulled from the Chrome Web Store and Edge Add-ons in mid-2026, so the
extension can no longer be run to export anything. Its data is still sitting in the
browser profile, though — this reads it directly.

## Use it

```bash
npx modheader-backup-to-requestly     # once published
npx .                                 # from a checkout, no publish needed
```

That lists every browser profile on the machine with ModHeader data in it. Pick one
with the arrow keys, type where you want it (default `~/Downloads`), and it writes
`modheader-<browser>-<profile>.json` — then drops you back on the list so you can do
the next one. `Done` or `esc` exits.

```
Found 2 ModHeader backups. Which one?

  BROWSER  BROWSER PROFILE  MODHEADER PROFILES IN IT
❯ chrome   Testing          2 profiles: Profile 1, Profile 2
  edge     Person 2         1 profile: Profile 1  ✓ exported
  Done

up/down move · enter select · esc cancel
```

One row per browser profile: which browser it is, which of that browser's profiles,
and what ModHeader has stored in it.

From a checkout: `npm install && npm start`, or double-click
`export-modheader.command` on macOS.

### Testing it without publishing

Publishing is only needed for the bare-name `npx modheader-backup-to-requestly`.
Everything else works locally:

```bash
npm start                    # or: node src/cli.mjs
npx .                        # exercises the bin entry, from the repo
npx /path/to/this/repo       # same, from anywhere
npm link                     # puts `modheader-export` on your PATH
npx github:you/modheader-backup-to-requestly   # once it is on GitHub
```

To rehearse a real publish — this is the one that catches a `files` entry you forgot,
since it installs only what would actually ship:

```bash
npm pack
npm install ./modheader-backup-to-requestly-1.0.0.tgz   # in a scratch project
./node_modules/.bin/modheader-export
```

`npm publish --dry-run` prints the same file list without uploading.

## Scripting it

The `export` command does the same thing without prompting. To target one profile and
one output file:

```bash
node src/cli.mjs export --browser chrome --profile Testing --output modheader.json
```

With no selection it writes one file per browser profile into `./modheader-export/`,
named after where it came from (`modheader-chrome-testing.json`).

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
  -l, --list                 List the ModHeader stores found and exit
```

`--list` with no selection flags shows everything on the machine, which is the
quickest way to find the browser/profile names to pass:

```
$ node src/cli.mjs --list
chrome / Profile 11 (Testing) / local  [ggdlfbgnckiobledjbhoofdahnpaceip] (detected by content)
  /Users/you/Library/Application Support/Google/Chrome/Profile 11/Local Extension Settings/...
edge / Default (Person 2, you@gmail.com) / local  [opgbiafapkbbnbnjcdomjaghbckfkglc]
  /Users/you/Library/Application Support/Microsoft Edge/Default/Local Extension Settings/...
```

Profile display names and emails are read from Chrome's `Local State`, and
`--profile` accepts any of them, so you never have to work out that the profile you
call "Testing" lives in a directory called `Profile 11`.

The default extension id per browser is built in — every Chromium fork installs from
the Chrome Web Store (`idgpnmonknjnojddfkpgkljpfnnfcklj`), Edge has its own
(`opgbiafapkbbnbnjcdomjaghbckfkglc`). `--extension-id` is only needed for a
sideloaded or unpacked copy, and when given it is trusted without content-sniffing.

Nothing is written to the browser profile — each store is copied to a temp directory
before being read, so it is safe to run while the browser is open.

## Browser support

Every Chromium-family browser is scanned: Chrome (stable/beta/dev/canary), Chromium,
Edge, Brave, Vivaldi, Opera, Arc, and Dia, across all their user profiles. They all
share the same on-disk layout, so adding another is one line in `browserRoots()`.

Stores are found by ModHeader's known extension ids, and any other extension store
whose contents look like ModHeader's is picked up too — so sideloaded and unpacked
copies work as well.

**Firefox is not supported.** It keeps `browser.storage.local` in an IndexedDB
`data.sqlite` under `storage/default/moz-extension+++<uuid>/`, which is a completely
different format from the Chromium LevelDB path this tool reads.

## Where the data comes from

Chromium keeps extension storage at:

```
<user data dir>/<profile>/Local Extension Settings/<extension id>/
```

as a LevelDB with JSON-encoded values. ModHeader's profiles live under the `profiles`
key.

If a store has no live `profiles` key, the newest timestamp-keyed snapshot from
`Sync Extension Settings` is used instead. That is the same fallback ModHeader itself
performs on startup, and it is what makes recovery possible when the live key is gone.

## Matching ModHeader's format

`src/modheader-format.mjs` is a direct port of two functions from ModHeader 7.0.18:

- `fixProfile` / `upgradeProfile` — what the extension applies to everything it loads
  from storage, including migrating pre-v2 profiles (profile-wide `appendMode` and the
  tagged `filters` array) to the v2 shape. Requestly's importer only understands v2, so
  skipping this would silently drop filters and append modes for anyone whose profiles
  were last touched by an old ModHeader.
- `exportProfileHook` — the export transform: drop the fields that only mean something
  to the installed copy (`profileId`, `liveProfile*`), drop `hideComment` and the
  colours, drop empty list fields, drop empty comments.

The export file is a bare JSON array of profiles, which is what
`parseRulesFromModheader` on the Requestly side expects.

## Building test configs by hand

```bash
./testbed.command            # opens an isolated Chrome with ModHeader loaded
./testbed.command --export   # exports whatever you built in it
```

The first run downloads Chrome for Testing and clones the extension. The browser
profile persists at `.work/testbed-profile`, so configs survive between runs, and
`--export` only scans that profile — your real browsers are left alone.

ModHeader's options page opens on launch; its own **Export → Download JSON** is
available there too, which is handy for comparing against this tool's output.

## Verifying the format

`test/e2e-golden.mjs` runs the real extension in a throwaway Chrome profile, seeds it
with profiles (v2, legacy v1, and profiles carrying fields export is meant to strip),
asks the extension itself to produce its export payload through the exact call its
"Download JSON" dialog makes, then runs this exporter against the same on-disk storage
and compares.

```bash
npx @puppeteer/browsers install chrome@stable --path .work/browsers
git clone https://github.com/T1sts/ModHeader-Clean.git .work/ModHeader-Clean
node test/e2e-golden.mjs
```

Two caveats worth knowing:

- Chrome 137+ ignores `--load-extension`, hence the Chrome for Testing build.
- The test needs an installable copy of ModHeader. The store version is gone, and the
  build used here is a third-party fork whose files do **not** match Google's signed
  hashes — so it only ever runs in a throwaway profile. If you have the original
  package, pass its path: `node test/e2e-golden.mjs /path/to/modheader`.

The comparison is semantic, not byte-for-byte: Chrome's storage layer stores object
keys sorted, so anything rebuilt from disk loses ModHeader's in-memory key insertion
order. Key order carries no meaning in JSON and the importer does not care, but it
means "identical bytes" is not an achievable bar. The test reports which one it got.
# modheader-export-backup
