// Test preload for S-076 (`node --import <this file> ...`): changes files at a chosen moment of
// a run, and logs what the run checked and read. Paths are absolute and canonical.
//   S076_LOG   a file that gets one JSON line per event:
//                { event: "check", path, size }   the size a stat of a watched file returned
//                { event: "read", path, bytes }   bytes returned by one read of a watched file
//                { event: "swap" }                the folder was replaced
//   S076_GROW  JSON object, path -> text: the watched files. The text is appended to the file
//              right after each stat of it, so the file is always longer than the size returned.
//   S076_SWAP  JSON { folder, target, at }: right before the `at`-th open of a file below
//              `folder`, the folder is renamed to `<folder>.away` and a link to `target` takes
//              its place.
import { createRequire, syncBuiltinESMExports } from "node:module";
import { sep } from "node:path";

const require = createRequire(import.meta.url);
const fs = require("node:fs");
const real = { ...fs };
const grow = JSON.parse(process.env.S076_GROW ?? "{}");
const swap = JSON.parse(process.env.S076_SWAP ?? "null");
const opened = new Map();
let opens = 0;

const log = (event) => real.appendFileSync(process.env.S076_LOG, `${JSON.stringify(event)}\n`);
const watched = (path) => typeof path === "string" && Object.hasOwn(grow, path);

function checked(path, stat) {
  if (stat === undefined || !watched(path)) return stat;
  log({ event: "check", path, size: Number(stat.size) });
  real.appendFileSync(path, grow[path]);
  return stat;
}

function beforeOpen(path) {
  if (swap === null || typeof path !== "string" || !path.startsWith(swap.folder + sep)) return;
  opens += 1;
  if (opens !== swap.at) return;
  real.renameSync(swap.folder, `${swap.folder}.away`);
  real.symlinkSync(swap.target, swap.folder);
  log({ event: "swap" });
}

for (const name of ["statSync", "lstatSync"]) {
  fs[name] = (path, ...rest) => checked(path, real[name](path, ...rest));
}
fs.fstatSync = (fd, ...rest) => checked(opened.get(fd), real.fstatSync(fd, ...rest));
fs.openSync = (path, ...rest) => {
  beforeOpen(path);
  const fd = real.openSync(path, ...rest);
  opened.set(fd, path);
  return fd;
};
fs.closeSync = (fd) => {
  opened.delete(fd);
  return real.closeSync(fd);
};
fs.readSync = (fd, ...rest) => {
  const bytes = real.readSync(fd, ...rest);
  if (watched(opened.get(fd))) log({ event: "read", path: opened.get(fd), bytes });
  return bytes;
};
fs.readFileSync = (file, ...rest) => {
  if (typeof file !== "number") beforeOpen(file);
  const data = real.readFileSync(file, ...rest);
  const path = typeof file === "number" ? opened.get(file) : file;
  if (watched(path)) log({ event: "read", path, bytes: Buffer.byteLength(data) });
  return data;
};
syncBuiltinESMExports();
