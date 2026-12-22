import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  escaped,
  launchRoot,
  ownedProject,
  quoted,
  SHOWN_MAX,
  shown,
  shownEnds,
} from "../../../src/hooks/owner.js";
import { canonical } from "../../../src/hooks/protect-oracle/policy.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spl-owner-")));
  dirs.push(dir);
  return dir;
}

describe("escaped", () => {
  it("shows a whole message by the rule of every message, not cut", () => {
    const long = "x".repeat(SHOWN_MAX + 1);
    expect(escaped(`${long}\n::a\u202e \u0645\u06cc\u200c\u062e`)).toBe(
      `${long}?:\u2060:a? \u0645\u06cc\u200c\u062e`,
    );
  });
});

describe("ownedProject", () => {
  it("is true for a folder with a .sprint/ folder the user owns, false without one", () => {
    const dir = temp();
    const uid = statSync(dir).uid;
    expect(ownedProject(dir, uid)).toBe(false);
    mkdirSync(join(dir, ".sprint"));
    expect(ownedProject(dir, uid)).toBe(true);
    expect(ownedProject(dir, undefined)).toBe(true);
  });

  it("is false for another uid, unless the owner is root", () => {
    const dir = temp();
    mkdirSync(join(dir, ".sprint"));
    const owner = statSync(dir).uid;
    expect(ownedProject(dir, owner + 1)).toBe(owner === 0);
  });

  it("follows a .sprint link to a folder, and refuses one to a file or nowhere", () => {
    const dir = temp();
    const uid = statSync(dir).uid;
    mkdirSync(join(dir, "store"));
    symlinkSync(join(dir, "store"), join(dir, ".sprint"));
    expect(ownedProject(dir, uid)).toBe(true);
    rmSync(join(dir, ".sprint"));
    symlinkSync(join(dir, "missing"), join(dir, ".sprint"));
    expect(ownedProject(dir, uid)).toBe(false);
    rmSync(join(dir, ".sprint"));
    symlinkSync(join(dir, ".sprint"), join(dir, ".sprint"));
    expect(ownedProject(dir, uid)).toBe(false);
  });
});

describe("launchRoot", () => {
  it("takes only an absolute folder with .sprint/, canonicalised", () => {
    const dir = temp();
    mkdirSync(join(dir, ".sprint"));
    mkdirSync(join(dir, "src"));
    symlinkSync(dir, join(temp(), "link"));
    const env = (v?: string) => ({ SPRINTLOOP_PROJECT_ROOT: v });
    expect(launchRoot(canonical, env(dir))).toBe(dir);
    expect(launchRoot(canonical, env(`${dir}/src/..`))).toBe(dir);
    expect(launchRoot(canonical, env(join(dir, "src")))).toBeUndefined();
    expect(launchRoot(canonical, env(undefined))).toBeUndefined();
    expect(launchRoot(canonical, env(""))).toBeUndefined();
    expect(launchRoot(canonical, env("."))).toBeUndefined();
  });
});

describe("shown", () => {
  it("escapes control characters, line breaks and format characters", () => {
    expect(shown("a\u001b[2Jb\nc d‮e")).toBe("a?[2Jb?c?d?e");
  });

  it("cuts at SHOWN_MAX characters with a mark, and keeps a value that fits", () => {
    expect(shown("x".repeat(SHOWN_MAX))).toBe("x".repeat(SHOWN_MAX));
    expect(shown("x".repeat(SHOWN_MAX + 1))).toBe(`${"x".repeat(SHOWN_MAX)}…`);
    expect(shown(`${"é".repeat(SHOWN_MAX)}z`)).toBe(`${"é".repeat(SHOWN_MAX)}…`);
  });

  it("in quotes, a text cannot end them", () => {
    expect(quoted('a "b" c')).toBe(`"a 'b' c"`);
  });

  it("cut in the middle, a value keeps both of its ends", () => {
    const half = "é".repeat(SHOWN_MAX / 2);
    expect(shownEnds(`${half}${half}`)).toBe(`${half}${half}`);
    expect(shownEnds(`${half}lost${half}`)).toBe(`${half}…${half}`);
    expect(shownEnds("a\nb")).toBe("a?b");
  });
});
