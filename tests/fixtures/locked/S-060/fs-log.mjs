// Loaded with `node --import` in front of the CLI by the S-060 acceptance tests. It records the
// synchronous file calls that name a path (open, write, rename, remove) as JSON lines in the file
// named by S060_FS_LOG. With S060_FS_SWAP=1, right after the first file created with an
// exclusive flag, it renames that file's folder to "<folder>-moved" and leaves a link to it
// under the old name, so a check that runs before the rename sees a link.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, resolve } from "node:path";

const log = process.env.S060_FS_LOG;
const original = {
  openSync: fs.openSync,
  writeFileSync: fs.writeFileSync,
  renameSync: fs.renameSync,
  rmSync: fs.rmSync,
  unlinkSync: fs.unlinkSync,
  appendFileSync: fs.appendFileSync,
  copyFileSync: fs.copyFileSync,
  truncateSync: fs.truncateSync,
};
let busy = false;
let swapped = false;

const pathOf = (p) => (typeof p === "string" ? resolve(p) : p instanceof URL ? resolve(p.pathname) : undefined);
const exclusive = (flag) =>
  typeof flag === "number" ? (flag & fs.constants.O_EXCL) !== 0 : String(flag).includes("x");

function record(entry) {
  if (busy || !log) return;
  busy = true;
  try {
    original.appendFileSync(log, `${JSON.stringify(entry)}\n`);
  } finally {
    busy = false;
  }
}

function maybeSwap(path, flag) {
  if (busy || swapped || process.env.S060_FS_SWAP !== "1" || !exclusive(flag)) return;
  swapped = true;
  const folder = dirname(path);
  original.renameSync(folder, `${folder}-moved`);
  fs.symlinkSync(`${basename(folder)}-moved`, folder);
}

fs.openSync = function openSync(path, flags = "r", ...rest) {
  const p = pathOf(path);
  if (p) record({ call: "open", path: p, flag: flags });
  const fd = original.openSync.call(this, path, flags, ...rest);
  if (p) maybeSwap(p, flags);
  return fd;
};
fs.writeFileSync = function writeFileSync(file, data, options) {
  const p = pathOf(file);
  const flag = (typeof options === "object" && options?.flag) || "w";
  if (p) record({ call: "writeFile", path: p, flag });
  const out = original.writeFileSync.call(this, file, data, options);
  if (p) maybeSwap(p, flag);
  return out;
};
fs.appendFileSync = function appendFileSync(file, data, options) {
  const p = pathOf(file);
  if (p) record({ call: "appendFile", path: p, flag: "a" });
  return original.appendFileSync.call(this, file, data, options);
};
fs.renameSync = function renameSync(from, to) {
  record({ call: "rename", path: pathOf(from), to: pathOf(to) });
  return original.renameSync.call(this, from, to);
};
fs.rmSync = function rmSync(path, options) {
  record({ call: "rm", path: pathOf(path) });
  return original.rmSync.call(this, path, options);
};
fs.unlinkSync = function unlinkSync(path) {
  record({ call: "rm", path: pathOf(path) });
  return original.unlinkSync.call(this, path);
};
fs.copyFileSync = function copyFileSync(from, to, mode) {
  record({ call: "copyFile", path: pathOf(to), from: pathOf(from) });
  return original.copyFileSync.call(this, from, to, mode);
};
fs.truncateSync = function truncateSync(path, len) {
  record({ call: "truncate", path: pathOf(path) });
  return original.truncateSync.call(this, path, len);
};
syncBuiltinESMExports();
