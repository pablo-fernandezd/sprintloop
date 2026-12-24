import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Git } from "../../../../src/gates/dod/oracle.js";
import { runnerChanges } from "../../../../src/gates/pr/judge.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const env = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "F",
  GIT_AUTHOR_EMAIL: "f@example.invalid",
  GIT_COMMITTER_NAME: "F",
  GIT_COMMITTER_EMAIL: "f@example.invalid",
};
const git = (dir: string, ...args: string[]) =>
  spawnSync("git", args, { cwd: dir, env, encoding: "utf8" }).stdout;

const REG = "https://registry.npmjs.org/vitest/-/vitest-5.1.2.tgz";
/** A lockfile whose entries hold a sha512 hash unless they give another value. */
const lock = (packages: Record<string, object>) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: {
      "": {},
      ...Object.fromEntries(
        Object.entries(packages).map(([k, v]) => [k, { integrity: "sha512-x", ...v }]),
      ),
    },
  });

function changes(before: string, after: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), "spl-judge-"));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "package-lock.json"), before);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  const base = git(dir, "rev-parse", "HEAD").trim();
  writeFileSync(join(dir, "package-lock.json"), after);
  git(dir, "commit", "-qam", "head");
  return runnerChanges(new Git(dir), "", base).lines;
}

describe("runnerChanges", () => {
  const vitest = { version: "5.1.2", resolved: REG, integrity: "sha512-x" };

  it("says nothing when the runner packages are unchanged registry entries", () => {
    const yaml = { version: "1", resolved: "https://registry.npmjs.org/yaml/-/yaml-1.tgz" };
    const text = lock({ "node_modules/vitest": vitest, "node_modules/yaml": yaml });
    expect(changes(text, text.replace('"1"', '"2"'))).toEqual([]);
  });

  it("names a changed entry, a link and an entry not from the registry", () => {
    const out = changes(
      lock({ "node_modules/vitest": vitest, "node_modules/vite": vitest }),
      lock({
        "node_modules/vitest": { resolved: "docs/vendor/vitest", link: true },
        "node_modules/vite": { ...vitest, resolved: "https://evil.example/vite.tgz" },
        "node_modules/@vitest/runner": vitest,
      }),
    );
    expect(out.join("\n")).toMatch(/node_modules\/vitest.*changed, a link/);
    expect(out.join("\n")).toMatch(/node_modules\/vite\b.*changed, not from the registry/);
    expect(out.join("\n")).toMatch(/node_modules\/@vitest\/runner.*changed/);
  });

  it("names a link or a non-registry source of any package, and only those", () => {
    const yaml = { version: "1", resolved: "https://registry.npmjs.org/yaml/-/yaml-1.tgz" };
    const out = changes(
      lock({ "node_modules/vitest": vitest, "node_modules/yaml": yaml }),
      lock({
        "node_modules/vitest": vitest,
        "node_modules/yaml": yaml,
        "node_modules/chai": { resolved: "docs/vendor/chai", link: true },
        "node_modules/x/node_modules/y": { resolved: "git+https://example.invalid/y.git" },
      }),
    );
    expect(out).toHaveLength(2);
    expect(out.join("\n")).toMatch(/node_modules\/chai.*a link/);
    expect(out.join("\n")).toMatch(/node_modules\/y.*not from the registry/);
  });

  it("names an entry whose tarball path or name is another package's (S-062)", () => {
    const tgz = (path: string) => `https://registry.npmjs.org/${path}`;
    const out = changes(
      lock({ "node_modules/vitest": vitest }),
      lock({
        "node_modules/vitest": vitest,
        "node_modules/p": { resolved: tgz("q/-/p-1.tgz") },
        "node_modules/r/node_modules/@s/p": { resolved: tgz("@s/p/-/p-1.tgz"), name: "@t/p" },
        "node_modules/@node_modules/p": { resolved: tgz("@node_modules/p/-/p-1.tgz") },
        "node_modules/r/node_modules/t": { resolved: tgz("t/-/x-1.tgz"), name: "t" },
        "node_modules/u": { resolved: "git+https://example.invalid/u.git", name: "v" },
      }),
    );
    expect(out).toEqual([
      '"package-lock.json: node_modules/p" (another package\'s tarball)',
      '"package-lock.json: node_modules/r/node_modules/@s/p" (another package\'s tarball)',
      '"package-lock.json: node_modules/u" (not from the registry, another package\'s tarball)',
    ]);
  });

  it("names every entry whose tarball file the install filter refuses, and one with no source", () => {
    const tgz = (path: string) => `https://registry.npmjs.org/${path}`;
    const bad: Record<string, object> = {
      "node_modules/p1": { resolved: tgz("p1/-/../../q/-/q-1.0.0.tgz") },
      "node_modules/p2": { resolved: tgz("p2/-/%2e%2e/%2e%2e/q/-/q-1.0.0.tgz") },
      "node_modules/p3": { resolved: tgz("p3/-/x/-/p3-1.0.0.tgz") },
      "node_modules/p4": { resolved: tgz("p4/-/p4-1.0.0.tgz?x=1") },
      "node_modules/p5": { resolved: tgz("p5/-/p5-1.0.0.tgz\n") },
      "node_modules/p6": { resolved: tgz("p6/-/p6-1.0.0.tar") },
      "node_modules/p7": { resolved: tgz("p7/-/p7-1.0.0.tgz"), name: null },
    };
    const out = changes(
      lock({ "node_modules/vitest": vitest }),
      lock({
        "node_modules/vitest": vitest,
        ...bad,
        "node_modules/q": { resolved: tgz("q/-/q-1.0.0+b~1.tgz") },
        "node_modules/r": { version: "1" },
      }),
    );
    for (const key of Object.keys(bad)) {
      expect(out, key).toContain(`"package-lock.json: ${key}" (another package's tarball)`);
    }
    expect(out).toContain('"package-lock.json: node_modules/r" (not from the registry)');
    expect(out).toHaveLength(Object.keys(bad).length + 1);
  });

  it("reports a lockfile that does not parse instead of failing", () => {
    expect(changes(lock({}), "{ nope")).toEqual([
      "package-lock.json: does not parse, so its test runner is unknown",
    ]);
  });
});

describe("runnerChanges with the merge of a branch behind its base branch (S-087)", () => {
  const plain = "{}\n";
  const good = { version: "1", resolved: REG, integrity: "sha512-x" };
  const refused = { version: "1", resolved: "git+https://example.invalid/y.git" };
  const files = (pkg: string, packages: Record<string, object>) => ({
    "package.json": pkg,
    "package-lock.json": lock({ "node_modules/vitest": good, ...packages }),
  });
  /** Files by name: the text, or a link's target. */
  type Files = Record<string, string | { link: string }>;
  /** `first` on `main`; then `mine` on the branch, which HEAD names, and `theirs` on `main`. */
  function notice(first: Files, mine: Files, theirs: Files) {
    const dir = mkdtempSync(join(tmpdir(), "spl-judge-"));
    dirs.push(dir);
    const commit = (all: Files) => {
      for (const [name, file] of Object.entries(all)) {
        rmSync(join(dir, name), { force: true });
        if (typeof file === "string") writeFileSync(join(dir, name), file);
        else symlinkSync(file.link, join(dir, name));
      }
      git(dir, "add", "-A");
      git(dir, "commit", "-qm", "files");
      return git(dir, "rev-parse", "HEAD").trim();
    };
    git(dir, "init", "-q", "-b", "main");
    commit(first);
    git(dir, "checkout", "-q", "-b", "topic");
    commit(mine);
    git(dir, "checkout", "-q", "main");
    const tip = commit(theirs);
    git(dir, "merge", "-q", "--no-ff", "-m", "merge", "topic");
    const merge = git(dir, "rev-parse", "HEAD").trim();
    git(dir, "checkout", "-q", "topic");
    return runnerChanges(new Git(dir), "", tip, [merge]);
  }
  const bad = files('{ "overrides": { "a": "1" } }\n', { "node_modules/y": refused });

  it("names what the install refuses at HEAD, which main has repaired since", () => {
    const { lines, refused } = notice(bad, { a: "a\n" }, files(plain, {}));
    expect(refused).toBe(true);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^"package\.json" \(/);
    expect(lines[1]).toMatch(/^"package-lock\.json: node_modules\/y" \(not from the registry/);
  });

  it("says that the lockfile of HEAD does not parse, which main has repaired since", () => {
    const twice = { "package.json": plain, "package-lock.json": lock({}) + lock({}) };
    expect(notice(twice, { a: "a\n" }, files(plain, {}))).toEqual({
      lines: ["package-lock.json: does not parse, so its test runner is unknown"],
      refused: true,
    });
  });

  it("names a lockfile that is a link at HEAD, which main has repaired since", () => {
    // The link's target, which is what git keeps of it, is itself a lockfile.
    const text = '{"lockfileVersion":3,"packages":{}}';
    const link = { "package.json": plain, "package-lock.json": { link: text } };
    expect(notice(link, { a: "a\n" }, { "package-lock.json": text })).toEqual({
      lines: ['"package-lock.json" (not a regular file)'],
      refused: true,
    });
    expect(notice({ ...link, "package-lock.json": text }, { a: "a\n" }, link)).toEqual({
      lines: [],
      refused: false,
    });
  });

  it("does not name what the install refuses only at main, or what only main changed", () => {
    const newer = { "node_modules/vitest": { ...good, version: "2" } };
    const theirs = files(bad["package.json"], { ...newer, "node_modules/y": refused });
    const nothing = { lines: [], refused: false };
    expect(notice(files(plain, {}), { a: "a\n" }, theirs)).toEqual(nothing);
  });

  it("names the entries that the merge changes and removes, with what HEAD's are refused for", () => {
    const [vite, runner] = ["node_modules/vite", "node_modules/@vitest/runner"];
    const first = files(plain, { [vite]: good, [runner]: good });
    const mine = files(plain, { [vite]: refused });
    const { lines, refused: any } = notice(first, mine, { a: "a\n" });
    expect(any).toBe(true);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/node_modules\/vite" \(changed, not from the registry/);
    expect(lines[1]).toBe('"package-lock.json: node_modules/@vitest/runner" (removed)');
  });
});

describe("runnerChanges with the results of several merges (S-090)", () => {
  const good = { version: "1", resolved: REG };
  const newer = { ...good, version: "2" };
  const refused = { version: "1", resolved: "git+https://example.invalid/y.git" };
  const [vitest, vite, runner] = ["vitest", "vite", "@vitest/runner"].map(
    (name) => `node_modules/${name}`,
  ) as [string, string, string];
  /** What the notice lists for a base branch, HEAD and the merges' results with these packages. */
  function lines(tip: object, head: object, ...results: object[]): string[] {
    const dir = mkdtempSync(join(tmpdir(), "spl-judge-"));
    dirs.push(dir);
    git(dir, "init", "-q", "-b", "main");
    const revs = [tip, ...results, head].map((packages) => {
      const text = typeof packages === "string" ? packages : lock({ ...packages });
      writeFileSync(join(dir, "package-lock.json"), text);
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "--allow-empty", "-m", "files");
      return git(dir, "rev-parse", "HEAD").trim();
    });
    const [base = "", ...heads] = revs.slice(0, -1);
    return runnerChanges(new Git(dir), "", base, heads).lines;
  }
  const entry = (key: string, why: string) => `"package-lock.json: ${key}" (${why})`;

  it("lists each package once, with what any of them does to it", () => {
    const tip = { [vitest]: good, [vite]: good, [runner]: good };
    const one = { [vitest]: newer, [vite]: good };
    const two = { [vitest]: good, [runner]: newer };
    expect(lines(tip, tip, one, two).sort()).toEqual([
      entry(runner, "changed, removed, another package's tarball"),
      entry(vite, "removed, another package's tarball"),
      entry(vitest, "changed"),
    ]);
    expect(lines(tip, { [vitest]: good }, {}, { [vitest]: good }).sort()).toEqual([
      entry(runner, "removed"),
      entry(vite, "removed"),
      entry(vitest, "removed"),
    ]);
  });

  it("lists once what the install refuses, changed by one result, by none and by all", () => {
    const why = "not from the registry, integrity is not sha512";
    const bad = { ...refused, integrity: "x" };
    const tip = { [vitest]: good, a: good };
    const head = { [vitest]: bad };
    expect(lines(tip, head, head, tip)).toEqual([entry(vitest, `changed, ${why}`)]);
    expect(lines(tip, head, tip, tip)).toEqual([entry(vitest, why)]);
    expect(lines(tip, head, head, head)).toEqual([entry(vitest, `changed, ${why}`)]);
    // HEAD has the package, and no result has it.
    expect(lines(tip, head, {}, {})).toEqual([entry(vitest, `removed, ${why}`)]);
  });

  it("says once that a lockfile does not parse, and still compares the others", () => {
    const tip = { [vitest]: good };
    expect(lines(tip, tip, "{", { [vitest]: newer })).toEqual([
      "package-lock.json: does not parse, so its test runner is unknown",
      entry(vitest, "changed"),
    ]);
  });
});
