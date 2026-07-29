/**
 * `modheader-export list` - browse the ModHeader backups on this machine, pick one,
 * choose where it goes, then come straight back to the list for the next one.
 *
 * Each step clears the screen and renders in place, so the session reads as one
 * screen that changes rather than an ever-growing transcript.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { collect, describe, writeExport } from "./collect.mjs";
import {
  ask,
  clearScreen,
  closeInput,
  confirm,
  isInteractive,
  openInput,
  select,
} from "./prompt.mjs";

const IMPORT_URL = "https://app.requestly.io/import-from-modheader";
const DEFAULT_DESTINATION = path.join(os.homedir(), "Downloads");

/** What the backup holds, e.g. `2 profiles: Profile 1, Profile 2`. */
function summarise(result) {
  const titles = result.profiles.map((profile) => profile.title);
  const shown = titles.slice(0, 3).join(", ");
  const more = titles.length > 3 ? `, +${titles.length - 3} more` : "";
  const count = `${result.profiles.length} profile${result.profiles.length === 1 ? "" : "s"}`;
  const origin = result.source === "profiles" ? "" : " · from sync backup";
  return `${count}: ${shown}${more}${origin}`;
}

/** Column values for one browser profile. */
function columns(result) {
  const { store } = result;
  return [store.browser, store.profileName || store.profile, summarise(result)];
}

/**
 * Lay the rows out as fixed-width columns so a header can label them. Widths come
 * from the data, and the last column is left ragged since nothing follows it.
 */
function tabulate(rows, headings) {
  const widths = headings.map((heading, column) =>
    Math.max(heading.length, ...rows.map((row) => row[column].length))
  );
  const line = (cells) =>
    cells
      .map((cell, column) => (column === cells.length - 1 ? cell : cell.padEnd(widths[column])))
      .join("  ");
  return { header: line(headings), rows: rows.map(line) };
}

/** One browser profile, one line - used where there are no columns to align to. */
function lineItem(result) {
  return columns(result).join(" · ");
}

export async function runInteractive(selection = {}, { keepStyles = false } = {}) {
  process.stdout.write("Scanning for ModHeader backups...\n");

  const { results } = await collect(selection, {
    onError: (store, error) => console.error(`  Could not read ${describe(store)}: ${error.message}`),
  });

  if (results.length === 0) {
    console.error(
      "\nNo ModHeader backups found.\n" +
        "If the browser uses a custom --user-data-dir, point at it with --user-data-dir."
    );
    process.exit(1);
  }

  // Without a TTY there is nothing to drive the picker with, so just report.
  if (!isInteractive()) {
    for (const result of results) console.log(lineItem(result));
    console.error("\nNot a TTY - rerun in a terminal to pick one, or use the flags (--help).");
    process.exit(1);
  }

  const exported = new Map();
  openInput();
  try {
    await pickAndExport(results, exported, { keepStyles });
  } finally {
    closeInput();
  }

  clearScreen();
  if (exported.size === 0) {
    console.log("Nothing exported.");
    return;
  }

  console.log(`Exported ${exported.size} backup${exported.size === 1 ? "" : "s"}:`);
  for (const target of exported.values()) console.log(`  ${target}`);
  console.log(`\nImport at ${IMPORT_URL}`);
}

/** The pick -> export -> back to the list loop. */
async function pickAndExport(results, exported, { keepStyles }) {
  let destination = DEFAULT_DESTINATION;
  let cursor = 0;
  let status = "";

  for (;;) {
    const table = tabulate(results.map(columns), ["BROWSER", "BROWSER PROFILE", "MODHEADER PROFILES IN IT"]);
    const items = table.rows.map((row, index) => ({
      label: exported.has(index) ? `${row}  ✓ exported` : row,
    }));
    items.push({ label: exported.size > 0 ? "Done" : "Quit" });

    clearScreen();
    if (status) console.log(`${status}\n`);

    const index = await select(
      `Found ${results.length} ModHeader backup${results.length === 1 ? "" : "s"}. Which one?`,
      items,
      { initialIndex: cursor, header: table.header }
    );

    if (index === null || index === items.length - 1) return;
    cursor = index;

    const chosen = results[index];

    // The prompt replaces the list rather than scrolling below it.
    clearScreen();
    console.log(`Exporting ${describe(chosen.store)}`);
    console.log(`  ${summarise(chosen)}\n`);

    const answer = await ask("Export to", destination);
    destination = answer.replace(/^~(?=$|\/)/, os.homedir());

    // A `.json` path names the file itself; anything else is a folder to drop the
    // ModHeader-named file into.
    const asFile = destination.toLowerCase().endsWith(".json");
    let overwrite = false;
    if (asFile && fs.existsSync(path.resolve(destination))) {
      overwrite = await confirm(`${destination} exists. Overwrite?`);
    }

    try {
      const target = writeExport(chosen, destination, { keepStyles, overwrite });
      exported.set(index, target);
      status = `✓ Wrote ${target}`;
    } catch (error) {
      // Stay on the list and say why, rather than dumping a stack trace.
      status = `✗ Could not write to ${destination}: ${error.message}`;
    }
  }
}
