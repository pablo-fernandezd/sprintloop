// Reviewer-written acceptance tests for S-059 (ADR 0008), round 1 of the security review of #234.
// AC1 says every package the Dockerfile installs with apt-get is pinned to an exact version. The
// locked file reads `apt-get install` and `apt-get upgrade` only when the subcommand follows
// `apt-get` directly, and only on RUN lines, so `apt-get -y install jq`, `apt-get --yes
// dist-upgrade` or an install in a RUN heredoc's body pass it unpinned. Here every apt-get (or apt)
// command in the Dockerfile is read whatever options come before its subcommand.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Every line that the shell can run (RUN lines and heredoc bodies alike), continuation lines
// joined, Dockerfile comments and shell comments dropped.
const lines = () =>
  readFileSync(resolve("bench/container/Dockerfile"), "utf8")
    .replace(/\\\r?\n/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"))
    .map((l) => l.replace(/(^|\s)#.*$/, ""));

// Options of apt-get and apt that take the next word as their value.
const WITH_VALUE = new Set([
  "-o",
  "-c",
  "-t",
  "-a",
  "--option",
  "--config-file",
  "--target-release",
  "--default-release",
  "--host-architecture",
]);
const RELEASE = /^(-t|--target-release|--default-release)|APT::Default-Release/i;
const PINNED = /^[a-z0-9][a-z0-9+.-]*=[0-9][A-Za-z0-9.+~:-]*$/;
const APT = /^(\/usr)?(\/bin\/)?apt(-get)?$/;

interface AptCommand {
  text: string;
  options: string[];
  sub: string | undefined;
  args: string[];
}

/** Each apt-get or apt command: its options and their values, its subcommand, its other words. */
function aptCommands(): AptCommand[] {
  const found: AptCommand[] = [];
  for (const segment of lines()
    .join("\n")
    .split(/&&|\|\||[;|&()`\n]/)) {
    const words = segment
      .split(/\s+/)
      .map((w) => w.replace(/^[["',]+|[\]"',]+$/g, ""))
      .filter((w) => w !== "");
    const at = words.findIndex((w) => APT.test(w));
    if (at === -1) continue;
    const c: AptCommand = { text: segment.trim(), options: [], sub: undefined, args: [] };
    for (let i = at + 1; i < words.length; i += 1) {
      const w = words[i] as string;
      if (/^\d*[<>]/.test(w)) {
        if (/^\d*[<>]+$/.test(w)) i += 1;
      } else if (w.startsWith("-")) {
        c.options.push(w);
        if (WITH_VALUE.has(w) && i + 1 < words.length) {
          i += 1;
          c.options.push(words[i] as string);
        }
      } else if (c.sub === undefined) {
        c.sub = w;
      } else {
        c.args.push(w);
      }
    }
    found.push(c);
  }
  return found;
}

describe("S-059 AC1 (strict): every apt-get install is pinned, whatever the options' place", () => {
  it("finds the pinned tini install", () => {
    const installs = aptCommands().filter((c) => c.sub === "install");
    expect(installs.length).toBeGreaterThan(0);
    expect(installs.flatMap((c) => c.args).filter((a) => a.startsWith("tini="))).toHaveLength(1);
  });

  it("names an exact version for every package of every install, options first or not", () => {
    for (const c of aptCommands()) {
      if (c.sub !== "install" && c.sub !== "reinstall") continue;
      expect(c.args.length, c.text).toBeGreaterThan(0);
      for (const p of c.args) {
        expect(p, c.text).toMatch(PINNED);
        expect(p, c.text).not.toMatch(/[*?]/);
      }
    }
  });

  it("runs no upgrade or build-dep and switches no release, options first or not", () => {
    for (const c of aptCommands()) {
      expect(["upgrade", "dist-upgrade", "full-upgrade", "build-dep"], c.text).not.toContain(c.sub);
      for (const o of c.options) expect(o, c.text).not.toMatch(RELEASE);
    }
  });
});
