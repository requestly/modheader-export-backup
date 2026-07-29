/**
 * Small terminal prompts: an arrow-key list picker and a line input with a default.
 * Hand-rolled rather than pulled in, so the tool stays a single `npm install` of
 * one native module.
 *
 * Both prompts read from one raw-mode session that the caller opens once
 * (`openInput`) and closes at the end (`closeInput`). Handing stdin back and forth
 * to `readline` between prompts does not work: readline releases it
 * asynchronously, so the newline that submitted a text prompt arrives at the next
 * picker as an instant Enter and selects whatever is highlighted.
 */

import process from "node:process";

const ESC = "";
const HIDE_CURSOR = `${ESC}[?25l`;
const SHOW_CURSOR = `${ESC}[?25h`;
const CLEAR_LINE = `${ESC}[2K`;
const DIM = `${ESC}[2m`;
const CYAN = `${ESC}[36m`;
const RESET = `${ESC}[0m`;

const ENTER = ["\r", "\n"];
const CTRL_C = "";
const BACKSPACE = ["", "\b"];

export function isInteractive() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

/** Wipe the screen (and scrollback) so each step renders on a clean slate. */
export function clearScreen() {
  process.stdout.write(`${ESC}[2J${ESC}[3J${ESC}[H`);
}

/**
 * Split a stdin chunk into individual keys.
 *
 * A chunk is not one keypress: holding an arrow key, pasting, or a terminal
 * coalescing writes all deliver several at once. Comparing the whole chunk to a
 * key would silently drop every one of them.
 */
export function tokenizeKeys(input) {
  const keys = [];
  for (let i = 0; i < input.length; ) {
    if (input[i] === ESC && input[i + 1] === "[") {
      // CSI sequence: ESC [ parameters, terminated by a byte in @-~.
      let end = i + 2;
      while (end < input.length && !/[@-~]/.test(input[end])) end++;
      keys.push(input.slice(i, end + 1));
      i = end + 1;
    } else {
      keys.push(input[i]);
      i++;
    }
  }
  return keys;
}

/** Take ownership of stdin for the whole interactive session. */
export function openInput() {
  process.stdin.setRawMode(true);
  process.stdin.resume();
}

/** Hand stdin back so the process can exit. */
export function closeInput() {
  process.stdout.write(SHOW_CURSOR);
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  process.stdin.pause();
}

/** Raw mode swallows SIGINT, so Ctrl-C has to be honoured by hand. */
function abort() {
  closeInput();
  process.stdout.write("\n");
  process.exit(130);
}

/**
 * Arrow-key list picker. Returns the chosen item's index, or null if cancelled.
 * `items` are `{ label, hint }`; `hint` renders dimmed under the label.
 */
export function select(title, items, { initialIndex = 0, header = null } = {}) {
  return new Promise((resolve) => {
    let index = Math.min(Math.max(initialIndex, 0), items.length - 1);
    let lastHeight = 0;

    const render = () => {
      // A wrapped line would make the cursor-up redraw below undercount its own
      // height and corrupt the display, so every line is clipped to the terminal.
      const width = (process.stdout.columns || 80) - 1;
      const clip = (text) => (text.length > width ? `${text.slice(0, width - 1)}…` : text);

      const lines = [clip(title), ""];
      if (header) lines.push(`${DIM}${clip(`  ${header}`)}${RESET}`);
      for (const [i, item] of items.entries()) {
        const active = i === index;
        const label = clip(`  ${item.label}`).slice(2);
        lines.push(`${active ? "❯" : " "} ${active ? CYAN + label + RESET : label}`);
        if (item.hint) lines.push(`${DIM}${clip(`  ${item.hint}`)}${RESET}`);
      }
      lines.push("", `${DIM}${clip("up/down move · enter select · esc cancel")}${RESET}`);

      if (lastHeight > 0) process.stdout.write(`${ESC}[${lastHeight}A`);
      for (const line of lines) process.stdout.write(`${CLEAR_LINE}${line}\n`);
      lastHeight = lines.length;
    };

    const finish = (value) => {
      process.stdin.removeListener("data", onData);
      process.stdout.write(SHOW_CURSOR);
      resolve(value);
    };

    const onData = (chunk) => {
      let moved = false;
      for (const key of tokenizeKeys(chunk.toString())) {
        if (key === CTRL_C) return abort();
        if (key === ESC) return finish(null);
        if (ENTER.includes(key)) {
          if (moved) render();
          return finish(index);
        }
        if (key === `${ESC}[A` || key === "k") {
          index = (index - 1 + items.length) % items.length;
          moved = true;
        } else if (key === `${ESC}[B` || key === "j") {
          index = (index + 1) % items.length;
          moved = true;
        }
      }
      if (moved) render();
    };

    process.stdout.write(HIDE_CURSOR);
    process.stdin.on("data", onData);
    render();
  });
}

/** Line input with a default shown in brackets; empty input takes the default. */
export function ask(question, defaultValue) {
  return new Promise((resolve) => {
    let buffer = "";

    const render = () => {
      process.stdout.write(`\r${CLEAR_LINE}${question} ${DIM}[${defaultValue}]${RESET} ${buffer}`);
    };

    const finish = () => {
      process.stdin.removeListener("data", onData);
      process.stdout.write("\n");
      resolve(buffer.trim() || defaultValue);
    };

    const onData = (chunk) => {
      for (const key of tokenizeKeys(chunk.toString())) {
        if (key === CTRL_C) return abort();
        if (ENTER.includes(key)) return finish();
        // Arrow keys and friends arrive as escape sequences; drop them rather than
        // pasting "[B" into the answer.
        if (key.startsWith(ESC)) continue;
        if (BACKSPACE.includes(key)) buffer = buffer.slice(0, -1);
        else if (key >= " ") buffer += key;
      }
      render();
    };

    process.stdout.write(SHOW_CURSOR);
    process.stdin.on("data", onData);
    render();
  });
}

/** Yes/no, defaulting to no. */
export async function confirm(question) {
  const answer = await ask(`${question} (y/N)`, "n");
  return /^y(es)?$/i.test(answer);
}
