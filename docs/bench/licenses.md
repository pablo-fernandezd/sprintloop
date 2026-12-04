# Licenses a benchmark may use

`spl bench validate` accepts these SPDX ids in `provenance.license` of `benchmark.yaml` (S-026 AC6), and refuses any other. They let us copy the upstream code and tests into a benchmark, change them, and publish the benchmark with the paper.

| SPDX id | Name |
| --- | --- |
| `0BSD` | BSD Zero Clause License |
| `Apache-2.0` | Apache License 2.0 |
| `BSD-2-Clause` | BSD 2-Clause "Simplified" License |
| `BSD-3-Clause` | BSD 3-Clause "New" or "Revised" License |
| `CC0-1.0` | Creative Commons Zero v1.0 Universal |
| `ISC` | ISC License |
| `MIT` | MIT License |
| `MPL-2.0` | Mozilla Public License 2.0 |
| `Unlicense` | The Unlicense |

The code keeps the same list in `src/bench/benchmark.ts`, because `docs/` is not part of the npm package. A unit test keeps the two equal, so a change here needs the same change there. Adding a license is a recorded decision: say why in the pull request.
