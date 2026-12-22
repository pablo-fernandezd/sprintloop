// Test preload for S-085 (`node --import <this file> ...`), so that the tests need no second user
// and no long wait. Lists hold absolute paths separated by line feeds:
//   S085_STAT_UID_4242   statSync of the path reports uid 4242 (for a link: its target)
//   S085_LSTAT_UID_4242  lstatSync of the path reports uid 4242 (the link itself)
//   S085_CLOCK_FILES     Date.now() is S085_CLOCK_STEP_MS later for each of these that exists
import { createRequire, syncBuiltinESMExports } from "node:module";

const require = createRequire(import.meta.url);
const fs = require("node:fs");
const list = (name) => (process.env[name] ?? "").split("\n").filter((p) => p !== "");

for (const [fn, variable] of [
  ["statSync", "S085_STAT_UID_4242"],
  ["lstatSync", "S085_LSTAT_UID_4242"],
]) {
  const other = new Set(list(variable));
  const real = fs[fn];
  fs[fn] = function fake(path, ...rest) {
    const st = real.call(this, path, ...rest);
    if (st !== undefined && other.has(String(path))) st.uid = 4242;
    return st;
  };
}
syncBuiltinESMExports();

const clockFiles = list("S085_CLOCK_FILES");
const step = Number(process.env.S085_CLOCK_STEP_MS ?? "0");
const exists = fs.existsSync;
const now = Date.now;
if (clockFiles.length > 0) {
  Date.now = () => now() + step * clockFiles.filter((f) => exists(f)).length;
}
