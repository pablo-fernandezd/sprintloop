// Loaded with `node --import` in front of the CLI by the S-072 acceptance tests. It numbers the
// synchronous file calls and changes of the working folder, and writes each one as a JSON line
// to the file named by S072_LOG: its number, its name, the path it resolves to, the inode of the
// open file or folder (for a call on a descriptor), and the inode of the folder it changes.
//
// S072_SWAP_AT=<n>    just before call <n>, the folder S072_FOLDER is renamed to "<folder>-was"
//                     and replaced: by a link to S072_LINK_TO, or else by "<folder>-next".
// S072_FAIL=a,b       these steps on the new file throw "step <name> stopped": write, flush,
//                     close, rename, remove.
// S072_FIXED=1        the process id and every clock are fixed.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, resolve } from "node:path";

const { S072_LOG: log, S072_SWAP_AT, S072_FOLDER: folder, S072_LINK_TO: linkTo } = process.env;
const swapAt = Number(S072_SWAP_AT ?? "0");
const fails = new Set((process.env.S072_FAIL ?? "").split(",").filter((s) => s !== ""));
const real = { ...fs };
const cwd = process.cwd.bind(process);
const chdir = process.chdir.bind(process);
let busy = false;
let count = 0;
/** Descriptors of files that this process created exclusively. */
const created = new Set();

const asPath = (p) => (typeof p === "string" ? resolve(cwd(), p) : p instanceof URL ? p.pathname : undefined);
const isExclusive = (flag) =>
  typeof flag === "number" ? (flag & fs.constants.O_EXCL) !== 0 : String(flag ?? "").includes("x");
const inode = (stat) => {
  try {
    return String(stat().ino);
  } catch {
    return undefined;
  }
};

/** Numbers one call, makes the swap when it is its turn, and logs it. */
function step(call, target, extra = {}) {
  if (busy) return;
  busy = true;
  try {
    count++;
    if (count === swapAt) {
      real.renameSync(folder, `${folder}-was`);
      if (linkTo) real.symlinkSync(linkTo, folder);
      else real.renameSync(`${folder}-next`, folder);
    }
    const entry = { n: count, call, ...extra };
    if (typeof target === "number") entry.ino = inode(() => real.fstatSync(target, { bigint: true }));
    else if (target !== undefined) {
      // The folder is looked up as the call will look it up: from the working folder.
      entry.path = asPath(target);
      const parent = typeof target === "string" ? dirname(target) : dirname(entry.path ?? "/");
      entry.parent = inode(() => real.statSync(parent, { bigint: true }));
    }
    real.appendFileSync(log, `${JSON.stringify(entry)}\n`);
  } finally {
    busy = false;
  }
}

function stop(name) {
  if (busy || !fails.has(name)) return;
  throw Object.assign(new Error(`step ${name} stopped`), { code: "EIO" });
}

const inside = (path) => {
  const p = asPath(path);
  return p !== undefined && basename(dirname(p)).startsWith("stories");
};

fs.openSync = (path, flags = "r", ...rest) => {
  step("open", path, { flag: flags });
  const fd = real.openSync(path, flags, ...rest);
  if (isExclusive(flags)) created.add(fd);
  return fd;
};
for (const name of ["writeFileSync", "writeSync", "writevSync", "appendFileSync"]) {
  fs[name] = (target, data, ...rest) => {
    const options = rest[0];
    const flag = typeof target === "number" ? undefined : (options?.flag ?? "w");
    step("write", target, { flag });
    if (created.has(target) || (isExclusive(flag) && inside(target))) stop("write");
    return real[name](target, data, ...rest);
  };
}
for (const name of ["fsyncSync", "fdatasyncSync"]) {
  fs[name] = (fd) => {
    step("flush", fd);
    if (created.has(fd)) stop("flush");
    return real[name](fd);
  };
}
fs.closeSync = (fd) => {
  step("close", fd);
  const mine = created.delete(fd);
  real.closeSync(fd);
  if (mine) stop("close");
};
fs.renameSync = (from, to) => {
  step("rename", from, { to: asPath(to), toParent: inode(() => real.statSync(dirname(String(to)), { bigint: true })) });
  if (inside(from)) stop("rename");
  return real.renameSync(from, to);
};
for (const name of ["rmSync", "unlinkSync"]) {
  fs[name] = (path, ...rest) => {
    step("remove", path);
    if (inside(path)) stop("remove");
    return real[name](path, ...rest);
  };
}
const others = ["readFileSync", "statSync", "lstatSync", "fstatSync", "readdirSync", "existsSync", "accessSync"];
const changing = ["fchmodSync", "chmodSync", "linkSync", "symlinkSync", "copyFileSync", "truncateSync", "ftruncateSync", "mkdirSync", "opendirSync"];
for (const name of [...others, ...changing]) {
  const wrapped = (target, ...rest) => {
    step(name, target);
    return real[name](target, ...rest);
  };
  fs[name] = Object.assign(wrapped, real[name]);
}
const realpath = (target, ...rest) => {
  step("realpath", target);
  // Its own calls are not numbered.
  const outer = busy;
  busy = true;
  try {
    return real.realpathSync(target, ...rest);
  } finally {
    busy = outer;
  }
};
fs.realpathSync = Object.assign(realpath, { native: realpath });
process.chdir = (path) => {
  step("chdir", path);
  return chdir(path);
};
syncBuiltinESMExports();

if (process.env.S072_FIXED === "1") {
  const now = Date.UTC(2026, 0, 2, 3, 4, 5);
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length === 0 ? [now] : args));
    }
    static now() {
      return now;
    }
  };
  performance.now = () => 1000;
  process.hrtime = Object.assign(() => [1, 0], { bigint: () => 1_000_000_000n });
  process.uptime = () => 1;
  Object.defineProperty(process, "pid", { value: 4242 });
  Object.defineProperty(process, "ppid", { value: 4241 });
}
