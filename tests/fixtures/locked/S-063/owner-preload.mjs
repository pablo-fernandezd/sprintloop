// Test preload for S-063 (`node --import <this file> ...`): makes `statSync` and `lstatSync`
// report another owner for chosen paths, so that the tests need no second user. Each variable
// holds absolute paths separated by line feeds:
//   S063_STAT_UID_4242   statSync of the path reports uid 4242 (for a link: its target)
//   S063_LSTAT_UID_4242  lstatSync of the path reports uid 4242 (the link itself)
//   S063_STAT_UID_0      statSync of the path reports uid 0 (root)
//   S063_LSTAT_UID_0     lstatSync of the path reports uid 0
import { createRequire, syncBuiltinESMExports } from "node:module";

const require = createRequire(import.meta.url);
const fs = require("node:fs");
const list = (name) => new Set((process.env[name] ?? "").split("\n").filter((p) => p !== ""));

for (const [fn, suffix] of [
  ["statSync", "STAT"],
  ["lstatSync", "LSTAT"],
]) {
  const other = list(`S063_${suffix}_UID_4242`);
  const root = list(`S063_${suffix}_UID_0`);
  const real = fs[fn];
  fs[fn] = function fake(path, ...rest) {
    const st = real.call(this, path, ...rest);
    if (st === undefined || (typeof path !== "string" && !(path instanceof URL))) return st;
    const name = String(path);
    if (other.has(name)) st.uid = 4242;
    else if (root.has(name)) st.uid = 0;
    return st;
  };
}
syncBuiltinESMExports();
