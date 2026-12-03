// Exits 1, after a line on stdout, when a file named `trip-<name>` exists in the working directory.
import { existsSync } from "node:fs";

const name = process.argv[2];
if (existsSync(`trip-${name}`)) {
  console.log(`fixture check ${name} tripped`);
  process.exit(1);
}
