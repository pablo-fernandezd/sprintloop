// Loads an optional local test configuration, as some projects do.
try {
  await import("./local.config.mjs");
} catch (err) {
  if (err.code !== "ERR_MODULE_NOT_FOUND") throw err;
}
