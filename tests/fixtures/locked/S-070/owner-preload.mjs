// Test preload for S-070 (`node --import <this file> ...`): `statSync` and `lstatSync` report
// another owner for chosen folders, so that the tests need no second user. S070_OWNERS holds one
// `<uid> <absolute path>` per line.
import { createRequire, syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const fs = require("node:fs");
const owners = new Map(
  (process.env.S070_OWNERS ?? "")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => [line.slice(line.indexOf(" ") + 1), Number(line.slice(0, line.indexOf(" ")))]),
);

for (const fn of ["statSync", "lstatSync"]) {
  const real = fs[fn];
  fs[fn] = function fake(path, ...rest) {
    const st = real.call(this, path, ...rest);
    const name = path instanceof URL ? fileURLToPath(path) : String(path);
    const uid = owners.get(name.length > 1 ? name.replace(/\/+$/, "") : name);
    if (st !== undefined && uid !== undefined) st.uid = typeof st.uid === "bigint" ? BigInt(uid) : uid;
    return st;
  };
}
syncBuiltinESMExports();
