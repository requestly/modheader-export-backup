#!/usr/bin/env node
/**
 * Export ModHeader profiles straight out of the browser profile on disk, in the
 * exact JSON format the extension's "Export -> Download JSON" produces, so the
 * result can be imported at https://app.requestly.io/import-from-modheader.
 *
 * The extension does not need to be enabled - or even installed - as long as its
 * storage directory is still on disk.
 */

import process from "node:process";

import { DEFAULT_EXTENSION_IDS } from "./chromium-storage.mjs";
import { collect, describe, writeExport } from "./collect.mjs";
import { runInteractive } from "./interactive.mjs";
import { exportProfiles } from "./modheader-format.mjs";

const IMPORT_URL = "https://app.requestly.io/import-from-modheader";

const USAGE = `
Usage: modheader-export [command] [options]

Commands:
  list                       Browse the backups found on this machine, pick one with
                             the arrow keys, and choose where to export it.
                             (default when run with no arguments)
  export                     Non-interactive export driven entirely by the flags below.

Selection (all optional; omitting one means "any"):
  -b, --browser <name>       chrome, chrome-beta, chrome-dev, chrome-canary, chromium,
                             edge, brave, vivaldi, opera, arc, dia. Repeatable.
  -p, --profile <name>       Browser profile, by the name you see in the profile
                             switcher ("Testing"), its signed-in email, or its
                             directory ("Default", "Profile 11"). Repeatable.
  -e, --extension-id <id>    Extension id to read. Defaults to the store id for the
                             browser, plus anything else whose contents look like
                             ModHeader. Repeatable.
  -u, --user-data-dir <path> Also scan this Chromium user data directory. Repeatable.

Output:
  -o, --output <file>        Write a single JSON file. Requires the selection to
                             match exactly one browser profile.
  -d, --out-dir <dir>        Write one file per browser profile, named the way
                             ModHeader names its downloads (default: ./modheader-export)
      --stdout               Print the JSON to stdout instead of writing files.

Other:
      --keep-styles          Keep each profile's backgroundColor/textColor, like
                             ModHeader's "Keep styles" checkbox.
  -l, --list                 Print the ModHeader stores found and exit.
  -h, --help                 Show this help.

Default extension ids:
${Object.entries(DEFAULT_EXTENSION_IDS)
  .map(([browser, id]) => `  ${browser.padEnd(14)} ${id}`)
  .join("\n")}
`.trim();

function parseArgs(argv) {
  const options = {
    command: null,
    browsers: null,
    profiles: null,
    extensionIds: null,
    userDataDirs: [],
    output: null,
    outDir: null,
    stdout: false,
    keepStyles: false,
    list: false,
  };

  const requireValue = (flag, value) => {
    if (value === undefined) {
      console.error(`${flag} needs a value\n\n${USAGE}`);
      process.exit(2);
    }
    return value;
  };

  // A leading bare word is the command; everything else is flags.
  if (argv[0] && !argv[0].startsWith("-")) {
    options.command = argv.shift();
    if (!["list", "export"].includes(options.command)) {
      console.error(`Unknown command: ${options.command}\n\n${USAGE}`);
      process.exit(2);
    }
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "-b":
      case "--browser":
        (options.browsers ??= []).push(requireValue(arg, argv[++i]));
        break;
      case "-p":
      case "--profile":
        (options.profiles ??= []).push(requireValue(arg, argv[++i]));
        break;
      case "-e":
      case "--extension-id":
        (options.extensionIds ??= []).push(requireValue(arg, argv[++i]));
        break;
      case "-u":
      case "--user-data-dir":
        options.userDataDirs.push(requireValue(arg, argv[++i]));
        break;
      case "-o":
      case "--output":
        options.output = requireValue(arg, argv[++i]);
        break;
      case "-d":
      case "--out-dir":
        options.outDir = requireValue(arg, argv[++i]);
        break;
      case "--stdout":
        options.stdout = true;
        break;
      case "--keep-styles":
        options.keepStyles = true;
        break;
      case "-l":
      case "--list":
        options.list = true;
        break;
      case "-h":
      case "--help":
        console.log(USAGE);
        process.exit(0);
        break;
      default:
        console.error(`Unknown option: ${arg}\n\n${USAGE}`);
        process.exit(2);
    }
  }

  if (options.output && options.outDir) {
    console.error("--output and --out-dir are mutually exclusive");
    process.exit(2);
  }

  return options;
}

function selectionFrom(options) {
  return {
    browsers: options.browsers,
    profiles: options.profiles,
    extensionIds: options.extensionIds,
    userDataDirs: options.userDataDirs,
  };
}

async function runExport(options) {
  const selection = selectionFrom(options);

  const { stores, results } = await collect(selection, {
    onError: (store, error) => console.error(`Could not read ${describe(store)}: ${error.message}`),
  });

  if (stores.length === 0) {
    console.error(
      "No ModHeader storage matched.\n" +
        "Run `list` to browse everything that was found.\n" +
        "If the browser uses a custom --user-data-dir, point at it with --user-data-dir."
    );
    process.exit(1);
  }

  if (options.list) {
    for (const store of stores) {
      const how = store.known ? "" : " (detected by content)";
      console.log(`${describe(store)}  [${store.extensionId}]${how}`);
      console.log(`  ${store.path}`);
    }
    return;
  }

  if (results.length === 0) {
    console.error("Found ModHeader storage, but no profiles in it.");
    process.exit(1);
  }

  // A single output file can only mean one thing if exactly one profile matched.
  if (options.output && results.length > 1) {
    console.error(
      `--output needs a single browser profile, but ${results.length} matched:\n` +
        results.map(({ store }) => `  ${describe(store)}`).join("\n") +
        "\nNarrow it with --browser / --profile, or use --out-dir to write them all."
    );
    process.exit(2);
  }

  if (options.stdout) {
    for (const { store, profiles } of results) {
      if (results.length > 1) console.error(`# ${describe(store)}`);
      console.log(JSON.stringify(exportProfiles(profiles, { keepStyles: options.keepStyles })));
    }
    return;
  }

  const destination = options.output ?? options.outDir ?? "modheader-export";

  for (const result of results) {
    const target = writeExport(result, destination, {
      keepStyles: options.keepStyles,
      overwrite: Boolean(options.output),
    });

    const from = result.source === "profiles" ? "" : ` (recovered from ${result.source})`;
    console.log(`${describe(result.store)}${from}: ${result.profiles.length} profile(s) -> ${target}`);
    for (const [index, profile] of result.profiles.entries()) {
      console.log(`  ${index === result.selectedProfileIndex ? "*" : " "} ${profile.title}`);
    }
  }

  console.log(`\nImport at ${IMPORT_URL}`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  // `list` is the friendly front door; it is also what you get with no arguments.
  const interactive =
    options.command === "list" ||
    (options.command === null && !options.list && !options.output && !options.outDir && !options.stdout);

  if (interactive) {
    await runInteractive(selectionFrom(options), { keepStyles: options.keepStyles });
    return;
  }

  await runExport(options);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
