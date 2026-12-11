// startProxy with a stub docker (S-038, round 1 N6): the proxy's own run has no DNS server, a
// proxy that never listens is given up after 60 s, and a proxy left behind is a failure.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "proxy-start-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const BIN = join(dir, "bin");
mkdirSync(BIN);
const LOG = join(dir, "docker.log");
const FAIL = join(dir, "fail"); // a regular expression: matching calls exit 1
const SILENT = join(dir, "silent"); // when it exists, the proxy never says it listens

// `run` prints `listening 8080` (unless SILENT) and sleeps until its process group is killed.
writeFileSync(
  join(BIN, "docker"),
  `#!/bin/sh
echo "$*" >> '${LOG}'
if [ -f '${FAIL}' ] && echo "$*" | grep -Eq "$(cat '${FAIL}')"; then exit 1; fi
if [ "$1" = run ]; then
  [ -f '${SILENT}' ] || echo "listening 8080"
  exec sleep 300
fi
exit 0
`,
);
chmodSync(join(BIN, "docker"), 0o755);
process.env.PATH = `${BIN}:${process.env.PATH}`;
const { startProxy } = await import("../../../src/bench/container.js");

const calls = () => (existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n") : []);
afterEach(() => {
  if (vi.isFakeTimers()) vi.advanceTimersByTime(120_000); // a failed test leaves no proxy behind
  vi.useRealTimers();
  for (const f of [LOG, FAIL, SILENT]) rmSync(f, { force: true });
});

describe("startProxy", () => {
  it("runs the proxy on the internal network by its alias, with no DNS server, and stops it", async () => {
    const p = await startProxy("sha256:x", "1001:1001", "model-a");
    const run = calls().find((c) => c.startsWith("run ")) as string;
    expect(run).toContain(`--network=${p.internal}`);
    expect(run).toContain("--network-alias=spl-model-api");
    expect(run).not.toMatch(/--dns/);
    expect(calls()).toContain(`network connect ${p.egress} ${p.name}`);
    expect(p.running()).toBe(true);
    p.stop();
    expect(p.running()).toBe(false);
    expect(calls().slice(-4)).toEqual([
      `kill ${p.name}`,
      `rm --force ${p.name}`,
      `network rm ${p.internal}`,
      `network rm ${p.egress}`,
    ]);
  });

  it("throws when the proxy cannot be removed, and still removes the networks", async () => {
    const p = await startProxy("sha256:x", "1001:1001", "model-a");
    writeFileSync(FAIL, "^rm --force");
    expect(() => p.stop()).toThrow(new RegExp(`cannot remove ${p.name}$`));
    expect(calls()).toContain(`network rm ${p.internal}`);
    expect(calls()).toContain(`network rm ${p.egress}`);
  });

  it("gives up on a proxy that does not listen within 60 s, and removes what it made", async () => {
    writeFileSync(SILENT, "");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let settled = false;
    const started = startProxy("sha256:x", "1001:1001", "model-a").finally(() => {
      settled = true;
    });
    started.catch(() => {});
    // Real time, not ticks: under load the network calls before the run take a while (round 2).
    for (
      const end = Date.now() + 30_000;
      Date.now() < end && !calls().some((c) => c.startsWith("run "));
    )
      await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    vi.advanceTimersByTime(59_900);
    await new Promise((r) => setImmediate(r));
    expect(settled).toBe(false);
    vi.advanceTimersByTime(100);
    await new Promise((r) => setImmediate(r));
    expect(settled).toBe(true);
    await expect(started).rejects.toThrow(/did not start/);
    const name = (calls().find((c) => c.startsWith("run ")) as string).match(/--name (\S+)/)?.[1];
    expect(calls()).toContain(`rm --force ${name}`);
    expect(calls()).toContain(`network rm ${name}-internal`);
    expect(calls()).toContain(`network rm ${name}-egress`);
    expect(calls().some((c) => c.startsWith("network connect"))).toBe(false);
  });
});
