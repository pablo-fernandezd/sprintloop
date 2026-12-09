import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  containerName,
  containerUser,
  findDocker,
  HARDENING,
  mounts,
  runArgs,
} from "../../../src/bench/container.js";

const dir = mkdtempSync(join(tmpdir(), "container-unit-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const folder = join(dir, "folder");
const file = join(dir, "file.json");
mkdirSync(folder);
writeFileSync(file, "{}");

describe("containerUser", () => {
  it("is the runner's uid and gid, and refuses root's uid or gid", () => {
    expect(containerUser(1001, 1002)).toBe("1001:1002");
    expect(() => containerUser(1000, 0)).toThrow(/root/);
    expect(() => containerUser(0, 0)).toThrow(/root/);
    expect(() => containerUser(0, 1001)).toThrow(/root/);
  });
});

describe("mounts", () => {
  it("binds each path at the same place, read-only where asked", () => {
    expect(mounts([{ path: folder }, { path: file, readonly: true, file: true }])).toEqual([
      "--mount",
      `type=bind,source=${folder},target=${folder}`,
      "--mount",
      `type=bind,source=${file},target=${file},readonly`,
    ]);
  });

  it("refuses a link, a missing path, the wrong kind and a path --mount would misread", () => {
    const link = join(dir, "link");
    symlinkSync(folder, link);
    const comma = join(dir, "a,b");
    mkdirSync(comma);
    for (const bad of [
      { path: link },
      { path: join(dir, "missing") },
      { path: file },
      { path: folder, file: true },
      { path: "relative/folder" },
      { path: comma },
      { path: `${folder}"x` },
      { path: `${folder}\nx` },
    ]) {
      expect(() => mounts([bad]), JSON.stringify(bad)).toThrow(/cannot mount/);
    }
  });
});

describe("runArgs", () => {
  it("passes harness values by value and the runner's variables by name only", () => {
    const args = runArgs({
      name: "spl-bench-x-S-001",
      user: "1001:1001",
      binds: [{ path: folder }],
      workdir: folder,
      env: { HOME: folder },
      byName: ["ANTHROPIC_API_KEY"],
      image: `sha256:${"0".repeat(64)}`,
      command: ["claude", "-p", "--", "text"],
    });
    expect(args).toEqual([
      "run",
      ...["--name", "spl-bench-x-S-001", "--user", "1001:1001"],
      ...HARDENING,
      ...["--mount", `type=bind,source=${folder},target=${folder}`, "--workdir", folder],
      ...["-e", `HOME=${folder}`, "-e", "ANTHROPIC_API_KEY"],
      `sha256:${"0".repeat(64)}`,
      ...["claude", "-p", "--", "text"],
    ]);
  });

  it("names each container apart", () => {
    const a = containerName("S-001");
    expect(a).toMatch(/^spl-bench-[0-9a-f]{12}-S-001$/);
    expect(containerName("S-001")).not.toBe(a);
  });
});

describe("findDocker", () => {
  const program = (folder: string, mode = 0o755) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "docker"), "#!/bin/sh\n");
    chmodSync(join(folder, "docker"), mode);
    return join(folder, "docker");
  };
  const good = program(join(dir, "bin-good"));
  program(join(dir, "bin-plain"), 0o644);
  mkdirSync(join(dir, "bin-folder", "docker"), { recursive: true });

  it("takes the first absolute entry that holds a docker program", () => {
    const path = [join(dir, "bin-plain"), join(dir, "bin-folder"), join(dir, "bin-good")];
    expect(findDocker(path.join(":"))).toBe(good);
  });

  it("skips relative and empty entries, which would resolve in the agent's folder", () => {
    const cwd = process.cwd();
    const here = mkdtempSync(join(tmpdir(), "container-cwd-"));
    program(join(here, "node_modules", ".bin"));
    program(here);
    try {
      process.chdir(here);
      for (const path of ["node_modules/.bin", ".", "", ":", `.:${join(dir, "bin-good")}`]) {
        if (path.endsWith("bin-good")) expect(findDocker(path)).toBe(good);
        else expect(() => findDocker(path), JSON.stringify(path)).toThrow(/absolute PATH/);
      }
    } finally {
      process.chdir(cwd);
      rmSync(here, { recursive: true, force: true });
    }
  });
});

describe("guardSignals", () => {
  const module = resolve("dist/bench/container.js");
  const signals = [
    ["SIGTERM", 143],
    ["SIGINT", 130],
    ["SIGHUP", 129],
  ] as const;

  it.each(signals)(
    "kills and removes the running container on %s, and exits %i",
    async (signal, code) => {
      const bin = join(dir, `signal-${signal}`);
      const log = join(bin, "log");
      mkdirSync(bin);
      writeFileSync(join(bin, "docker"), `#!/bin/sh\necho "$*" >> '${log}'\n`);
      chmodSync(join(bin, "docker"), 0o755);
      const script = `import(${JSON.stringify(module)}).then((m) => {
  m.guardSignals();
  m.track("spl-bench-c1-S-001");
  console.log("ready");
  setInterval(() => {}, 1000);
});`;
      const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
        env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` },
        stdio: ["ignore", "pipe", "inherit"],
      });
      await new Promise<void>((ready) => child.stdout.once("data", () => ready()));
      const exit = new Promise<number | null>((done) => child.on("exit", (c) => done(c)));
      child.kill(signal);
      expect(await exit).toBe(code);
      expect(existsSync(log)).toBe(true);
      expect(readFileSync(log, "utf8")).toBe(
        "kill spl-bench-c1-S-001\nrm --force spl-bench-c1-S-001\n",
      );
    },
  );
});
