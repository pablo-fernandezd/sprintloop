// Acceptance tests for S-071: the reviews a story's risk level adds must be attested before
// `spl move` takes it to merged. Locked oracle: do not edit while S-071 is in progress.
//
// Each test writes its own project in a temp dir: E1 and the stories S-301 (low), S-302 (medium)
// and S-303 (high), all in_review unless a test says otherwise. No test leaves the machine: the
// sync tests use a local HTTP stub, and git runs with its config isolated.
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
const LEVELS = { "S-301": "low", "S-302": "medium", "S-303": "high" } as const;
type Id = keyof typeof LEVELS;
const DECLARED = ["ci_gates", "clean_context_review", "human_approval"];
const confirm = (...gates: string[]) => gates.flatMap((g) => ["--confirm", g]);

const ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

const RISK = [
  "risk:",
  "  low:    { review: clean_context_review, human_approval: required }",
  "  medium: { review: clean_context_review, human_approval: required, extra: [security_review] }",
  "  high:   { review: clean_context_review, extra: [security_review, second_model_review] }",
].join("\n");

const workflow = (risk: string, extraGates = "") => `version: 1
states:
  - id: refined
  - id: in_progress
  - id: verified
  - id: in_review
  - id: merged
  - id: done
transitions:
  - { from: refined, to: in_progress, gates: [] }
  - { from: in_progress, to: verified, gates: [] }
  - { from: verified, to: in_review, gates: [pr_opened] }
  - { from: verified, to: merged, gates: [] }
  - { from: in_review, to: in_progress, gates: [] }
  - { from: in_review, to: merged, gates: [ci_gates, clean_context_review, human_approval] }
  - { from: merged, to: done, gates: [ledger_recorded] }
gates:
  pr_opened: { description: Fixture manual gate. }
  ci_gates: { description: Fixture manual gate. }
  clean_context_review: { description: Fixture manual gate. }
  human_approval: { description: Fixture manual gate. }
  ledger_recorded: { description: Fixture manual gate. }
${extraGates}
${risk}
`;

const storyText = (id: Id, status: string) => `---
id: ${id}
title: "Fixture story ${id}"
epic: E1
status: ${status}
risk: ${LEVELS[id]}
sprint: 1
depends_on: []
scope:
  include:
    - "src/**"
---

## Story

As a tester, I want a fixture, so that tests run.

## Acceptance criteria

- **AC1.** Given a fixture, When it is checked, Then the gate decides.
`;

let dir = "";
const path = (rel: string) => join(dir, rel);
const storyPath = (id: Id) => path(`.sprint/stories/${id}.md`);
const read = (id: Id) => readFileSync(storyPath(id), "utf8");

function write(rel: string, text: string): void {
  mkdirSync(dirname(path(rel)), { recursive: true });
  writeFileSync(path(rel), text);
}

function project(risk: string, status = "in_review", extraGates = ""): void {
  write(".sprint/workflow.yaml", workflow(risk, extraGates));
  write(
    ".sprint/epics/E1.md",
    '---\nid: E1\ntitle: "Fixture epic"\nstories: [S-301, S-302, S-303]\n---\n',
  );
  for (const id of Object.keys(LEVELS) as Id[]) {
    write(`.sprint/stories/${id}.md`, storyText(id, status));
  }
}

function spl(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args, "--dir", dir], {
    encoding: "utf8",
    env: ENV,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** The trimmed lines of the output. */
const lines = (out: string) => out.split("\n").map((l) => l.trim());

/** Every file below the project, by path. */
function snapshot(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const file = join(e.parentPath, e.name);
    files[file.slice(dir.length)] = readFileSync(file, "utf8");
  }
  return files;
}

/** The ledger's lines without their time. */
function ledger(): Record<string, unknown>[] {
  const file = path(".sprint/ledger.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => {
      const { at, ...rest } = JSON.parse(l) as Record<string, unknown>;
      expect(typeof at).toBe("string");
      return rest;
    });
}
const failure = (gate: string, story: Id, from = "in_review") => ({
  kind: "gate",
  gate,
  story,
  command: "spl move",
  manual: true,
  from,
  to: "merged",
  ok: false,
});

function expectMissing(out: string, ...names: string[]): void {
  for (const name of names) {
    expect(lines(out), out).toContain(`✗ ${name}`);
    expect(out).toContain(`--confirm ${name}`);
    expect(lines(out), out).not.toContain(`✓ ${name} (attested with --confirm)`);
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "spl-s071-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("S-071 AC1: a medium story needs its level's extra review attested", () => {
  it("stays where it is and names the missing review and the option that attests it", () => {
    project(RISK);
    const r = spl("move", "S-302", "merged", ...confirm(...DECLARED));
    expect(r.code, r.out).toBe(1);
    expect(read("S-302")).toBe(storyText("S-302", "in_review"));
    expectMissing(r.out, "security_review");
    expect(r.out).not.toContain("second_model_review");
    for (const g of DECLARED) expect(lines(r.out)).toContain(`✓ ${g} (attested with --confirm)`);
  });

  it("moves once the review is attested too, and lists it", () => {
    project(RISK);
    const r = spl("move", "S-302", "merged", ...confirm(...DECLARED, "security_review"));
    expect(r.code, r.out).toBe(0);
    expect(read("S-302")).toBe(storyText("S-302", "merged"));
    expect(lines(r.out)).toContain("✓ security_review (attested with --confirm)");
    expect(ledger()).toEqual([]);
  });

  it("does not take the extra review in place of a gate of the transition", () => {
    project(RISK);
    const r = spl("move", "S-302", "merged", ...confirm("ci_gates", "security_review"));
    expect(r.code, r.out).toBe(1);
    expect(read("S-302")).toBe(storyText("S-302", "in_review"));
    expectMissing(r.out, "clean_context_review", "human_approval");
    expect(lines(r.out)).toContain("✓ security_review (attested with --confirm)");
  });

  it("reads the names from workflow.yaml, for every transition to merged", () => {
    project("risk:\n  medium:\n    extra:\n      - harbour_audit", "verified");
    const missing = spl("move", "S-302", "merged", ...confirm("security_review"));
    expect(missing.code, missing.out).toBe(1);
    expectMissing(missing.out, "harbour_audit");
    expect(read("S-302")).toBe(storyText("S-302", "verified"));
    const moved = spl("move", "S-302", "merged", ...confirm("harbour_audit"));
    expect(moved.code, moved.out).toBe(0);
    expect(lines(moved.out)).toContain("✓ harbour_audit (attested with --confirm)");
    expect(read("S-302")).toBe(storyText("S-302", "merged"));
  });

  it("asks for the attestation also when the review is described under gates", () => {
    const gate =
      "  security_review: { description: Fixture., requires: [the tide table was read] }";
    project(RISK, "in_review", gate);
    const missing = spl("move", "S-302", "merged", ...confirm(...DECLARED));
    expect(missing.code, missing.out).toBe(1);
    expectMissing(missing.out, "security_review");
    const moved = spl("move", "S-302", "merged", ...confirm(...DECLARED, "security_review"));
    expect(moved.code, moved.out).toBe(0);
    expect(read("S-302")).toBe(storyText("S-302", "merged"));
  });
});

describe("S-071 AC2: each level needs its own extra reviews", () => {
  it.each([
    { given: [], missing: ["security_review", "second_model_review"] },
    { given: ["security_review"], missing: ["second_model_review"] },
    { given: ["second_model_review"], missing: ["security_review"] },
  ])("a high story with $given attested misses $missing", ({ given, missing }) => {
    project(RISK);
    const r = spl("move", "S-303", "merged", ...confirm(...DECLARED, ...given));
    expect(r.code, r.out).toBe(1);
    expect(read("S-303")).toBe(storyText("S-303", "in_review"));
    expectMissing(r.out, ...missing);
    for (const g of given) expect(lines(r.out)).toContain(`✓ ${g} (attested with --confirm)`);
  });

  it("moves a high story with both attested", () => {
    project(RISK);
    const both = ["security_review", "second_model_review"];
    const r = spl("move", "S-303", "merged", ...confirm(...DECLARED, ...both));
    expect(r.code, r.out).toBe(0);
    expect(read("S-303")).toBe(storyText("S-303", "merged"));
    for (const g of both) expect(lines(r.out)).toContain(`✓ ${g} (attested with --confirm)`);
  });

  it("moves a low story with only the gates of its transition", () => {
    project(RISK);
    const r = spl("move", "S-301", "merged", ...confirm(...DECLARED));
    expect(r.code, r.out).toBe(0);
    expect(read("S-301")).toBe(storyText("S-301", "merged"));
    expect(r.out).not.toMatch(/security_review|second_model_review/);
  });

  it("asks a low story for the extra reviews that its level does name", () => {
    project("risk:\n  low: { extra: [lamp_check] }\n  medium: { review: x }");
    const low = spl("move", "S-301", "merged", ...confirm(...DECLARED));
    expect(low.code, low.out).toBe(1);
    expectMissing(low.out, "lamp_check");
    const medium = spl("move", "S-302", "merged", ...confirm(...DECLARED));
    expect(medium.code, medium.out).toBe(0);
  });
});

describe("S-071 AC3: no entry adds nothing, and a wrong extra stops the move to merged", () => {
  it.each([
    ["no risk key", ""],
    ["no entry for the level", "risk:\n  low: { extra: [lamp_check] }\n  high: { extra: 7 }"],
    ["an entry with no extra", "risk:\n  medium: { review: clean_context_review }"],
    ["an empty list", "risk:\n  medium: { extra: [] }"],
  ])("%s: the transition's gates are enough, and still needed", (_what, risk) => {
    project(risk);
    const without = spl("move", "S-302", "merged", ...confirm("ci_gates", "human_approval"));
    expect(without.code, without.out).toBe(1);
    expectMissing(without.out, "clean_context_review");
    const r = spl("move", "S-302", "merged", ...confirm(...DECLARED));
    expect(r.code, r.out).toBe(0);
    expect(read("S-302")).toBe(storyText("S-302", "merged"));
  });

  const WRONG = [
    ["a single name", "security_review"],
    ["a number", "3"],
    ["true", "true"],
    ["nothing", ""],
    ["a mapping", "{ security_review: required }"],
    ["a list with an empty name", '[security_review, ""]'],
    ["a list with a blank name", '["  "]'],
    ["a list with a number", "[security_review, 4]"],
    ["a list with nothing in one place", "[security_review, null]"],
    ["a list in a list", "[[security_review]]"],
  ] as const;

  it.each(WRONG)("%s: exits 1, names the key, changes no file", (_what, extra) => {
    // The transition's gate writes a file when it runs: a wrong extra stops the move before it.
    project(`risk:\n  low: { extra: [] }\n  medium:\n    extra: ${extra}`);
    const file = path(".sprint/workflow.yaml");
    const command = `commands: ["node -e \\"fs.writeFileSync('ran.txt', 'x')\\""]`;
    const text = readFileSync(file, "utf8");
    writeFileSync(
      file,
      text.replace("ci_gates: { description: Fixture manual gate. }", `ci_gates: { ${command} }`),
    );
    const before = snapshot();
    for (const given of [DECLARED, [...DECLARED, "security_review"]]) {
      const r = spl("move", "S-302", "merged", ...confirm(...given));
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain("risk.medium.extra");
      expect(snapshot()).toEqual(before);
    }
    // A story of another level is not held back, and the gate's command does run for it.
    const low = spl("move", "S-301", "merged", ...confirm(...DECLARED));
    expect(low.code, low.out).toBe(0);
    expect(existsSync(path("ran.txt"))).toBe(true);
  });

  it("names the level of the story that moves", () => {
    project("risk:\n  medium: { extra: [security_review] }\n  high: { extra: both }");
    const r = spl("move", "S-303", "merged", ...confirm(...DECLARED));
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("risk.high.extra");
    expect(read("S-303")).toBe(storyText("S-303", "in_review"));
  });

  it("a wrong extra stops no other move", () => {
    project("risk:\n  medium: { extra: security_review }", "verified");
    const review = spl("move", "S-302", "in_review", ...confirm("pr_opened"));
    expect(review.code, review.out).toBe(0);
    const back = spl("move", "S-302", "in_progress");
    expect(back.code, back.out).toBe(0);
    expect(read("S-302")).toBe(storyText("S-302", "in_progress"));
    const valid = spl("validate");
    expect(valid.code, valid.out).toBe(0);
  });
});

describe("S-071 AC4: the ledger records each extra review that was missing", () => {
  it("one failed manual gate line for a medium story", () => {
    project(RISK);
    spl("move", "S-302", "merged", ...confirm(...DECLARED));
    expect(ledger()).toEqual([failure("security_review", "S-302")]);
  });

  it("only what was missing, next to the transition's own gates", () => {
    project(RISK);
    spl("move", "S-303", "merged", ...confirm("ci_gates", "human_approval", "security_review"));
    const found = ledger();
    expect(found).toHaveLength(2);
    expect(found).toContainEqual(failure("clean_context_review", "S-303"));
    expect(found).toContainEqual(failure("second_model_review", "S-303"));
  });

  it("records the state the story was in", () => {
    project(RISK, "verified");
    spl("move", "S-303", "merged");
    const found = ledger();
    expect(found).toHaveLength(2);
    expect(found).toContainEqual(failure("security_review", "S-303", "verified"));
    expect(found).toContainEqual(failure("second_model_review", "S-303", "verified"));
  });

  it.each(["S-302", "S-303"] as const)("%s: no other move asks for them", (id) => {
    project(RISK, "refined");
    for (const [to, ...gates] of [
      ["in_progress"],
      ["verified"],
      ["in_review", "pr_opened"],
      ["in_progress"],
    ] as [string, ...string[]][]) {
      const r = spl("move", id, to, ...confirm(...gates));
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toMatch(/security_review|second_model_review/);
      expect(read(id)).toBe(storyText(id, to));
    }
    write(`.sprint/stories/${id}.md`, storyText(id, "merged"));
    const done = spl("move", id, "done", ...confirm("ledger_recorded"));
    expect(done.code, done.out).toBe(0);
    expect(done.out).not.toMatch(/security_review|second_model_review/);
    expect(ledger()).toEqual([]);
  });
});

describe("S-071 AC5: spl sync pull needs the same attestation", () => {
  const TOKEN = "stub-token-for-the-local-server-only";
  const SHAS = { "S-301": "1", "S-302": "2", "S-303": "3" } as const;
  const numberOf = (id: Id) => Number(id.slice(2));
  let server: Server;
  let url = "";
  let methods: string[] = [];

  beforeEach(async () => {
    methods = [];
    const ids = Object.keys(LEVELS) as Id[];
    // Each story's issue was closed by a commit that a merged pull request holds.
    const answers: Record<string, unknown> = {
      "/repos/acme/pier/issues": ids.map((id) => ({
        id: 9000 + numberOf(id),
        number: numberOf(id),
        title: id,
        body: `<!-- spl:id ${id} -->\n`,
        state: "closed",
        state_reason: "completed",
        author_association: "OWNER",
        labels: [],
        milestone: null,
      })),
    };
    for (const id of ids) {
      const sha = SHAS[id].repeat(40);
      answers[`/repos/acme/pier/issues/${numberOf(id)}/events`] = [
        { id: numberOf(id), event: "closed", commit_id: sha },
      ];
      answers[`/repos/acme/pier/commits/${sha}/pulls`] = [
        { number: numberOf(id) + 100, state: "closed", merged_at: "2026-11-30T09:59:00Z" },
      ];
    }
    server = createServer((req, res) => {
      const at = new URL(req.url ?? "/", "http://stub");
      methods.push(req.method ?? "");
      const found = answers[at.pathname];
      const page = Number(at.searchParams.get("page") ?? "1");
      res.writeHead(found ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify(found ? (page === 1 ? found : []) : { message: "Not Found" }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((done) => server.close(() => done()));
    expect(methods.filter((m) => m !== "GET")).toEqual([]);
  });

  const pull = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((done) => {
      const env: NodeJS.ProcessEnv = { ...ENV, GITHUB_TOKEN: TOKEN, GITHUB_API_URL: url };
      delete env.GH_TOKEN;
      const argv = [CLI, "sync", "pull", ...args, "--repo", "acme/pier", "--dir", dir];
      const child = spawn(process.execPath, argv, { env });
      let out = "";
      child.stdout.on("data", (chunk) => {
        out += chunk;
      });
      child.stderr.on("data", (chunk) => {
        out += chunk;
      });
      child.on("close", (code) => done({ code, out }));
    });

  it("moves a medium story only with its extra review attested", async () => {
    project(RISK);
    const missing = await pull("S-302", ...confirm(...DECLARED));
    expect(missing.code, missing.out).toBe(1);
    expectMissing(missing.out, "security_review");
    expect(read("S-302")).toBe(storyText("S-302", "in_review"));
    expect(ledger()).toEqual([failure("security_review", "S-302")]);
    const moved = await pull("S-302", ...confirm(...DECLARED, "security_review"));
    expect(moved.code, moved.out).toBe(0);
    expect(lines(moved.out)).toContain("✓ security_review (attested with --confirm)");
    expect(read("S-302")).toBe(storyText("S-302", "merged"));
  });

  it("lists each story's own extra reviews in the dry run, and what is not confirmed", async () => {
    project(RISK);
    const before = snapshot();
    /** The gates and the unconfirmed gates of a story's dry-run line. */
    const planned = (out: string, id: Id) => {
      const line = lines(out).find((l) => l.startsWith("[dry run]") && l.includes(id)) ?? "";
      const names = (text: string | undefined) => (text ? text.split(", ").sort() : []);
      return {
        gates: names(/; gates: ([^;]*)/.exec(line)?.[1]),
        open: names(/; not confirmed: ([^;]*)/.exec(line)?.[1]),
      };
    };
    const high = [...DECLARED, "second_model_review", "security_review"].sort();
    const medium = [...DECLARED, "security_review"].sort();

    const some = await pull("--dry-run", ...confirm(...DECLARED));
    expect(some.code, some.out).toBe(0);
    expect(planned(some.out, "S-301")).toEqual({ gates: DECLARED, open: [] });
    expect(planned(some.out, "S-302")).toEqual({ gates: medium, open: ["security_review"] });
    expect(planned(some.out, "S-303")).toEqual({
      gates: high,
      open: ["second_model_review", "security_review"],
    });

    const more = await pull("--dry-run", ...confirm(...DECLARED, "security_review"));
    expect(more.code, more.out).toBe(0);
    expect(planned(more.out, "S-302")).toEqual({ gates: medium, open: [] });
    expect(planned(more.out, "S-303")).toEqual({ gates: high, open: ["second_model_review"] });
    expect(snapshot()).toEqual(before);
  });

  it("stops on a wrong extra, names the key and changes no file", async () => {
    project("risk:\n  medium: { extra: security_review }");
    const before = snapshot();
    for (const args of [["--dry-run"], confirm(...DECLARED, "security_review")]) {
      const r = await pull("S-302", ...args);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain("risk.medium.extra");
      expect(snapshot()).toEqual(before);
    }
  });
});

describe("S-071 AC6: an approved record lets the move through without the extra review", () => {
  function git(...args: string[]): void {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: ENV });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  }
  const record = (id: string, story: Id, from: string) => `---
id: ${id}
story: ${story}
rule: status_transition
case:
  from: ${from}
  to: merged
approved_by: Rowan Vale
approved_on: 2026-11-30
approved_in: https://example.invalid/cards/${id}
---

The rule does not fit this case.
`;
  function committed(status = "in_review"): void {
    git("init", "-q", "-b", "main");
    project(RISK, status);
    write(".sprint/exceptions/X-041.md", record("X-041", "S-302", status));
    git("add", "-A");
    git("commit", "-q", "-m", "chore: base");
    git("checkout", "-q", "-b", "work");
  }

  it("moves the record's story, names the record, and still records what was missing", () => {
    committed();
    const r = spl("move", "S-302", "merged", ...confirm(...DECLARED));
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("X-041");
    expect(lines(r.out)).toContain("✗ security_review");
    expect(read("S-302")).toBe(storyText("S-302", "merged"));
    expect(ledger()).toEqual([failure("security_review", "S-302")]);
  });

  it("does not read the record when every review is attested", () => {
    committed();
    const r = spl("move", "S-302", "merged", ...confirm(...DECLARED, "security_review"));
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("X-041");
  });

  it("does not move another story, nor the same story from another state", () => {
    committed();
    const other = spl("move", "S-303", "merged", ...confirm(...DECLARED));
    expect(other.code, other.out).toBe(1);
    expect(read("S-303")).toBe(storyText("S-303", "in_review"));
    write(".sprint/stories/S-302.md", storyText("S-302", "verified"));
    const from = spl("move", "S-302", "merged");
    expect(from.code, from.out).toBe(1);
    expectMissing(from.out, "security_review");
    expect(read("S-302")).toBe(storyText("S-302", "verified"));
  });

  it("lets a move through that the workflow has no transition for", () => {
    committed("in_progress");
    const r = spl("move", "S-302", "merged");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("X-041");
    expect(read("S-302")).toBe(storyText("S-302", "merged"));
    // The extra reviews belong to a transition, as the gates do: here nothing asked for them.
    expect(ledger()).toEqual([]);
  });
});
