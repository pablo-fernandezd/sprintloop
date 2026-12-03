// action/locked-tests.sh, run with stubs: what it trusts is settled before the head's code runs.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = resolve("action/locked-tests.sh");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function write(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** A stub spl: `check tests --help` prints `help`; `check tests` logs "judged" and exits 0. */
const cli = (help: string) =>
  `const a = process.argv.slice(2);
if (a.includes("--help")) { process.stdout.write(${JSON.stringify(help)}); process.exit(0); }
console.log("judged by " + import.meta.filename);`;

/** Runs the script; the head's `npm run build` runs `onBuild` (head code). */
function run(options: {
  runnerFile: boolean;
  help?: string;
  onBuild?: string;
  bin?: Record<string, string>;
}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-lt-")));
  dirs.push(root);
  const trusted = join(root, "trusted");
  const head = join(root, "head");
  const bin = join(root, "bin");
  write(trusted, {
    "package.json": '{ "type": "module" }',
    "dist/cli.js": cli(options.help ?? "Usage: spl check tests [options]\n"),
    ...(options.runnerFile ? { "action/vitest-locked.config.mjs": "export default {};\n" } : {}),
  });
  write(head, {
    "package.json": '{ "type": "module" }',
    "dist/cli.js": cli(""),
    "node_modules/.bin/vitest": "#!/usr/bin/env bash\nexit 0\n",
  });
  chmodSync(join(head, "node_modules/.bin/vitest"), 0o755);
  write(bin, {
    npm: `#!/usr/bin/env bash\nif [ "$1" = run ]; then ${options.onBuild ?? "true"}; fi\n`,
    ...options.bin,
  });
  for (const name of ["npm", ...Object.keys(options.bin ?? {})]) chmodSync(join(bin, name), 0o755);
  const r = spawnSync("bash", [SCRIPT], {
    cwd: head,
    encoding: "utf8",
    env: {
      PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      SPL_SOURCE: trusted,
      SPL_DIR: ".",
      SPL_RUNNER_BASE: trusted,
      SPL_BASE_SHA: "b".repeat(40),
      SPL_REPORT: join(root, "report.json"),
    },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, trusted, head };
}

describe("locked-tests.sh", () => {
  it("judges with the trusted spl when nothing touches it", () => {
    const r = run({ runnerFile: true });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`judged by ${join(r.trusted, "dist/cli.js")}`);
    expect(r.out).not.toMatch(/::warning/);
  });

  it.each([
    ["blanks the trusted cli", `: > "$SPL_SOURCE/dist/cli.js"`],
    ["edits the runner file", `echo x >> "$SPL_SOURCE/action/vitest-locked.config.mjs"`],
    ["deletes the runner file", `rm "$SPL_SOURCE/action/vitest-locked.config.mjs"`],
    ["adds a file to dist", `echo x > "$SPL_SOURCE/dist/extra.js"`],
    ["adds an empty folder to dist", `mkdir "$SPL_SOURCE/dist/extra"`],
    ["adds a FIFO to dist", `mkfifo "$SPL_SOURCE/dist/pipe"`],
  ])("fails when the head's build %s", (_, onBuild) => {
    const r = run({ runnerFile: true, onBuild });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/changed while the head's code ran/);
    expect(r.out).not.toMatch(/judged by/);
  });

  it("fails when the second digest's find fails, even with the same output", () => {
    // N15: a tool of the digest that fails must not pass for a match.
    const find = `#!/usr/bin/env bash
n=$(cat "$SPL_REPORT.finds" 2>/dev/null || echo 0); echo $((n + 1)) > "$SPL_REPORT.finds"
/usr/bin/find "$@"; [ "$n" = 0 ]\n`;
    const r = run({ runnerFile: true, bin: { find } });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/changed while the head's code ran/);
    expect(r.out).not.toMatch(/judged by/);
  });

  it("fails closed when a base with the runner file has no working check tests", () => {
    const r = run({ runnerFile: true, help: "Usage: spl check [options] [command]\n" });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/::error/);
    expect(r.out).not.toMatch(/judged by/);
  });

  it("falls back, with a warning, only for a base without the runner file", () => {
    const r = run({ runnerFile: false });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/::warning.*check tests/);
    expect(r.out).toContain(`judged by ${join(r.head, "dist/cli.js")}`);
  });
});

describe("locked-tests.sh with the real runner file and Vitest", () => {
  it("keeps the trusted digest when the runner file loads the base's vitest.config.ts", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-lt-real-")));
    dirs.push(root);
    const trusted = join(root, "trusted");
    const head = join(root, "head");
    const bin = join(root, "bin");
    write(trusted, {
      "package.json": '{ "type": "module" }',
      "dist/cli.js": cli("Usage: spl check tests [options]\n"),
      "action/vitest-locked.config.mjs": readFileSync(
        resolve("action/vitest-locked.config.mjs"),
        "utf8",
      ),
      "vitest.config.ts":
        'import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["tests/**/*.test.ts"] } });\n',
    });
    // A real node_modules folder in the trusted install, as npm ci makes it.
    mkdirSync(join(trusted, "node_modules"));
    for (const name of ["vite", "vitest"]) {
      symlinkSync(resolve("node_modules", name), join(trusted, "node_modules", name));
    }
    write(head, {
      "package.json": '{ "type": "module" }',
      "tests/a.test.ts":
        'import { expect, it } from "vitest";\nit("one", () => expect(1).toBe(1));\n',
    });
    symlinkSync(resolve("node_modules"), join(head, "node_modules"));
    write(bin, { npm: "#!/usr/bin/env bash\ntrue\n" });
    chmodSync(join(bin, "npm"), 0o755);
    const r = spawnSync("bash", [SCRIPT], {
      cwd: head,
      encoding: "utf8",
      timeout: 120_000,
      env: {
        PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: root,
        SPL_SOURCE: trusted,
        SPL_DIR: ".",
        SPL_RUNNER_BASE: trusted,
        SPL_BASE_SHA: "b".repeat(40),
        SPL_REPORT: join(root, "report.json"),
      },
    });
    const out = `${r.stdout}${r.stderr}`;
    expect(out).not.toMatch(/changed while/);
    expect(r.status, out).toBe(0);
    expect(out).toContain(`judged by ${join(trusted, "dist/cli.js")}`);
  });
});

const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "F",
  GIT_AUTHOR_EMAIL: "f@example.invalid",
  GIT_COMMITTER_NAME: "F",
  GIT_COMMITTER_EMAIL: "f@example.invalid",
};

/** Shell for the head's build: rewrite the loose object `spec` with the body `body` (Python on `b`). */
const forge = (spec: string, body: string) =>
  [
    `obj=$(git rev-parse ${spec})`,
    'f=.git/objects/$(echo "$obj" | cut -c1-2)/$(echo "$obj" | cut -c3-)',
    'chmod u+w "$f"',
    `python3 -c 'import sys,zlib; f=sys.argv[1]; z=bytes(1); t,b=zlib.decompress(open(f,"rb").read()).split(z,1); b=${body}; open(f,"wb").write(zlib.compress(t.split()[0]+b" %d" % len(b)+z+b))' "$f"`,
  ].join(" && ");
const forgeBlob = (rev: string, path: string, text = "export const a = 666;") =>
  forge(`${rev}:${path}`, `b"${text}\\n"`);

/** A head repository with a base commit (src/old.ts, src/a.ts) and a head commit (src/a.ts). */
function gitHead() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spl-lt-git-")));
  dirs.push(root);
  const trusted = join(root, "trusted");
  const head = join(root, "head");
  const bin = join(root, "bin");
  write(trusted, {
    "package.json": '{ "type": "module" }',
    "dist/cli.js": cli("Usage: spl check tests [options]\n"),
    "action/vitest-locked.config.mjs": "export default {};\n",
  });
  write(head, {
    "package.json": '{ "type": "module" }',
    "node_modules/.bin/vitest": "#!/usr/bin/env bash\nexit 0\n",
    "src/a.ts": "export const a = 1;\n",
    "src/old.ts": "export const o = 12345;\n",
  });
  chmodSync(join(head, "node_modules/.bin/vitest"), 0o755);
  const git = (...args: string[]) =>
    spawnSync("git", args, { cwd: head, env: { ...process.env, ...GIT_ENV }, encoding: "utf8" })
      .stdout;
  git("init", "-q");
  git("add", "src", "package.json");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  git("rm", "-q", "src/old.ts");
  git("commit", "-qm", "head");
  const run = (onBuild: string) => {
    write(bin, { npm: `#!/usr/bin/env bash\nif [ "$1" = run ]; then ${onBuild}; fi\n` });
    chmodSync(join(bin, "npm"), 0o755);
    const r = spawnSync("bash", [SCRIPT], {
      cwd: head,
      encoding: "utf8",
      env: {
        ...GIT_ENV,
        PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
        SPL_SOURCE: trusted,
        SPL_DIR: ".",
        SPL_RUNNER_BASE: trusted,
        SPL_BASE_SHA: base,
        SPL_REPORT: join(root, "report.json"),
      },
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  return { git, run, head };
}

describe("locked-tests.sh with the head as a git repository", () => {
  it("passes when the head's code leaves both commits alone", () => {
    const r = gitHead().run("true");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/judged by/);
  });

  it("fails when the head's code moves HEAD", () => {
    const r = gitHead().run("echo 2 > src/b.ts && git add src/b.ts && git commit -qm moved");
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/tree changed/);
    expect(r.out).not.toMatch(/judged by/);
  });

  it("fails on a forged blob of the head commit, also under an export-ignore path", () => {
    const r = gitHead().run(forgeBlob("HEAD", "src/a.ts"));
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toMatch(/tree changed/);
    // The head commit marks src/new.ts export-ignore, which git archive would honour.
    const h = gitHead();
    writeFileSync(join(h.head, ".gitattributes"), "src/new.ts export-ignore\n");
    writeFileSync(join(h.head, "src/new.ts"), "export const n = 7;\n");
    h.git("add", ".gitattributes", "src/new.ts");
    h.git("commit", "-qm", "attrs");
    const ignored = h.run(forgeBlob("HEAD", "src/new.ts"));
    expect(ignored.code, ignored.out).not.toBe(0);
    expect(ignored.out).toMatch(/tree changed/);
  });

  it("fails on a forged blob of the same size", () => {
    // src/a.ts is "export const a = 1;\n": the forgery keeps its size, so only its contents differ.
    const r = gitHead().run(forgeBlob("HEAD", "src/a.ts", "export const a = 2;"));
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toMatch(/tree changed/);
  });

  it("fails on a forged tree that renames a folder and keeps every blob", () => {
    // src -> src~, as acceptance -> acceptance~ would take the locked tests out of the locked set.
    // A forged root tree: git 2.43 reads it as a hash mismatch, so this passes without ls-tree -z.
    const r = gitHead().run(forge("HEAD^{tree}", 'b.replace(b" src"+z, b" src~"+z)'));
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toMatch(/tree changed/);
  });

  it("fails on a forged subtree that renames a file and keeps every blob", () => {
    // Git checks the hash of a commit's root tree, not of its subtrees: only ls-tree -z sees this.
    const r = gitHead().run(forge("HEAD:src", 'b.replace(b" a.ts"+z, b" a.tz"+z)'));
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toMatch(/tree changed/);
  });

  it.each([
    [
      "points core.worktree at a forged copy",
      'cp -r . ../copy && git config core.worktree "$PWD/../copy"',
    ],
    [
      "swaps .git for a gitfile to a forged copy",
      'mv .git ../forged.git && echo "gitdir: ../forged.git" > .git',
    ],
  ])("fails when the head's code %s of the repository", (_, onBuild) => {
    const r = gitHead().run(onBuild);
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toMatch(/tree changed/);
    expect(r.out).not.toMatch(/judged by/);
  });

  it("fails on a forged blob that only the base commit has", () => {
    const r = gitHead().run(forgeBlob("HEAD~1", "src/old.ts"));
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toMatch(/tree changed/);
  });

  it("ignores replace refs: they change no commit's contents", () => {
    const r = gitHead().run(
      'git replace "$(git rev-parse HEAD:src/a.ts)" "$(echo x | git hash-object -w --stdin)"',
    );
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/judged by/);
  });
});
