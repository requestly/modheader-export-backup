# modheader-export-backup

Get your ModHeader profiles out of your browser and into
[Requestly](https://app.requestly.io/import-from-modheader) — even though ModHeader
itself can no longer be run.

```bash
npx @requestly/modheader-export-backup
```

ModHeader was pulled from the Chrome Web Store and Edge Add-ons in mid-2026, so the
usual **Export → Download JSON** button is out of reach. Your profiles are still on
disk, though. This reads them and writes the same export file ModHeader would have,
which Requestly imports directly.

## How to use it

### 1. Run it

```bash
npx @requestly/modheader-export-backup
```

You need [Node.js](https://nodejs.org) 20 or newer. Nothing is installed permanently,
and you can leave your browser open — nothing is written to the browser profile.

### 2. Pick a browser profile

It lists every browser profile on your machine that has ModHeader data. Move with the
arrow keys and press enter.

```
Found 2 ModHeader backups. Which one?

  BROWSER  BROWSER PROFILE  MODHEADER PROFILES IN IT
❯ chrome   Testing          2 profiles: Profile 1, Profile 2
  edge     Person 2         1 profile: Profile 1
  Quit

up/down move · enter select · esc cancel
```

One row per browser profile: which browser, which of that browser's profiles, and what
ModHeader has stored in it.

### 3. Choose where to save it

Press enter for `~/Downloads`, or type another folder.

```
Export to [/Users/you/Downloads]
```

It writes `modheader-<browser>-<profile>.json` and returns to the list with that row
marked `✓ exported`, so you can repeat steps 2–3 for your other profiles. Choose
`Done` when you have them all.

### 4. Import into Requestly

Go to **<https://app.requestly.io/import-from-modheader>** and upload the files you
just exported.

Each ModHeader profile becomes a Requestly group, carrying its request and response
headers, cookie and CSP headers, redirects, and URL filters. That's it — your setup
works again, without ModHeader.

## Options

The `export` command does the same thing without prompting:

```bash
npx @requestly/modheader-export-backup export --browser chrome --profile Testing --output modheader.json
```

With no selection it writes one file per browser profile into `./modheader-export/`.

```
Usage: modheader-export-backup [command] [options]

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
  -e, --extension-id <id>    Extension id to read. Only needed for a sideloaded or
                             unpacked copy. Repeatable.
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

`--profile` takes the name from your browser's profile switcher, so you never have to
work out that the profile you call "Testing" lives in a directory called `Profile 11`.

## Browser support

Chrome (stable/beta/dev/canary), Chromium, Edge, Brave, Vivaldi, Opera, Arc, and Dia —
all their user profiles are scanned. Sideloaded and unpacked copies of ModHeader are
picked up too.

Firefox is not supported: it stores extension data in a completely different format.

## Nothing found?

- Run `npx @requestly/modheader-export-backup --list` to see every store that was detected.
- If your browser runs with a custom profile location, point at it with
  `--user-data-dir <path>`.
- If ModHeader was fully uninstalled some time ago, the browser may have already
  deleted its storage — in which case there is nothing left to recover.

## A note on your data

Exported files contain whatever your ModHeader profiles contained, which often means
`Authorization` headers and session cookies. Treat them like credentials, and don't
commit them anywhere.

## Development

```bash
npm install
npm start          # the interactive CLI
npm test           # end-to-end test against the real extension
```

## License

MIT
