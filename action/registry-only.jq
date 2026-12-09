# S-046: the spl-locked-tests job installs the head with `npm ci --ignore-scripts` before the
# isolation, so the lockfile may only name tarballs from the npm registry, checked by hash. No git,
# file, link or workspace entry: npm would run a program or read a folder of the head for those.
# Exits 0 only when the lockfile is version 3 and every package entry passes.
.lockfileVersion == 3
and (.packages | type == "object")
and (.packages | to_entries | all(
  .key == ""
  or (
    (.key | startswith("node_modules/"))
    and (.key | test("(^|/)\\.\\.?(/|$)") | not)
    and (.value | type == "object")
    and (.value.link != true)
    and (.value.inBundle != true)
    and ((.value.resolved | type) == "string")
    and (.value.resolved | startswith("https://registry.npmjs.org/"))
    and ((.value.integrity | type) == "string")
    and (.value.integrity | startswith("sha512-"))
  )
))
