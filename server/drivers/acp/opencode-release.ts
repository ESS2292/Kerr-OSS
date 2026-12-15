// OpenCode's own builds, for installing it without Node.js: pinned to v2.4.5 (2026-12-04),
// from https://github.com/anomalyco/opencode/releases/tag/v2.4.5.
// Each archive SHA-256 matches GitHub's published release asset digest and SHA256SUMS, and each
// executableSha256 was measured directly from the unpacked executable inside that verified archive.
// Earlier 1.x, 2.2.5, and 2.3.2 executable hashes stay in `previousPrograms` so existing installations
// keep running cleanly until upgraded.
import type { StandaloneRelease } from "../../contracts.ts";

const VERSION = "2.4.5";
const RELEASE = `https://github.com/anomalyco/opencode/releases/download/v${VERSION}`;

export const OPENCODE_STANDALONE: StandaloneRelease = {
  name: "OpenCode",
  engine: "opencode",
  version: VERSION,
  // github.com answers with a redirect to GitHub's release-asset host.
  hosts: ["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"],
  macTeamId: "5NZ4Q7NXJ4",
  // The app installs its own copy's updates; OpenCode's self-updater would replace that copy behind its back.
  runEnv: { OPENCODE_DISABLE_AUTOUPDATE: "1" },
  // Program hashes of earlier pins whose installed copies stay usable after this pin moves on (1.x, 2.2.5, 2.3.2).
  previousPrograms: {
    "darwin-arm64": ["417af53923f3d529759ab85ce3e8dd09116f742efcd332de591d2da6ebae696b", "abe4d88594bffb12b364375b8a6732d2d1f7a977195ed1a35c5c76f8e89c9e0e", "635c523002b6eaf897597facba703729794cb07bdb59044d5e173b07b77ff934"],
    "darwin-x64": ["362c45dcd36a16215dce88c6b5232fe230f542c25960f01ba4e4a35588f42de9", "f2e7af7237a08e970821aec92c6af95caadeab2fe9f54bd4e76e075d8092d47f", "5d188d68f808570aa1f8826c9d6bd7d9ade18e9bac8961aa3c0079f41e2850e8"],
    "linux-x64": ["538fcb1b6408c8d4608822acee19f7ff5b3a3eb3383c0633c4f06170857312a7", "8d060e1d2fbb9bb44cf09ae6ed1f3f6a7cff070b5227e2f90970132b23a92050", "e6543f6e5c39c40971ba38afd1819ac852c29ac735b5a89065d3d148d47f27ad"],
    "linux-arm64": ["eba0da50d9cc22f2dd062c32e0e7e58d7ece301aa50aabdad1e9dba4ffbf25b4", "dcc7e6f4ac1672e1884dcb8d26ab333e55ffc3f080e01a7a60177aa05f54935f", "fc1ad8f2dffed8494e31265837f78d1e6ce5200f5c1c50e953cd9b63e607efdb"],
    "linux-x64-musl": ["ad5ae0ab7b5f0c6fec273648eb91c798fd49ffe0e3f222dcec3ab2d680b132d8", "8b071dcb704137eb9be83cd84ebd634e9409f9b9aaf9d8e562e1c69941743ce4", "338bad40b5b5f602af50ebb995036bb6965d25deffc9d88df3f69ddc04524a17"],
    "linux-arm64-musl": ["2a0cfa6fe7d96ebb89da8d880bd884598d5cdca10e6c3a5b2e63f92c569f1452", "2d719ef7b593a3e836dab611bc28da0e9ee71958d5e72ddb41e0f6abe2924e14", "0e214ccebc6f0dd8775be65104b8a9de0585427b8911ad838c9fd83d1c812e2d"],
    "win32-x64": ["eba9fc042ac622648a66ac5764c5ad41a73244eabcd7a00527d651b7c443efbd", "17531635c255d2dd70057b8d50564b829349eae8c2946590ce355f003cb251e6", "ba343b5c0fd8d7daabc0501bd1c1866c0fd91e8ff7b4404f5524fbc0cc233882"],
    "win32-arm64": ["92c6c5f6f656e60d6809c029a911ecb578204085945dd2f6e2639981ecab8749", "a614cd11e3c98fb57ce2d3a45988f4163ec15689269ee4cea64ee7cf6b2d1b1ee", "cde2ef5e052143ecca725af3ab330e00b7b7ab6bab1b971bb1a9467fc2c15063"],
  },
  assets: {
    "darwin-arm64": { url: `${RELEASE}/opencode-darwin-arm64.zip`, archive: "zip", executable: "opencode", approxBytes: 117_406_524, sha256: "97077ee772f5ec5f6a5ab9c8365b1022c3fe83368f4aec83d38eb544dfb3400e", executableSha256: "946d56e33f6887931a8b4a77169084ac9efe8da5865d3f4f5b71cfb9f38d726d" },
    "darwin-x64": { url: `${RELEASE}/opencode-darwin-x64-baseline.zip`, archive: "zip", executable: "opencode", approxBytes: 117_664_044, sha256: "c57a442a1ccc2a3e0a5c841710bbf056c2a1ded2478736a275b557cc71e29a9b", executableSha256: "a4f35e8a7a8b3e12b6b66f5724295be146289b51fb86492e5f06ac21d8c2d1ad" },
    "linux-x64": { url: `${RELEASE}/opencode-linux-x64-baseline.tar.gz`, archive: "tar.gz", executable: "opencode", approxBytes: 133_365_866, sha256: "51a439e5522d4dd05c2ac8e97cf3cfddeffdc3d4116f644acb901741d940fdff", executableSha256: "2447043d446e3de367d76f2b9b46983d317c53ec058e020178b13ec096c02181" },
    "linux-arm64": { url: `${RELEASE}/opencode-linux-arm64.tar.gz`, archive: "tar.gz", executable: "opencode", approxBytes: 131_209_032, sha256: "d9728b00903624972871c9c19d5c66a1851f8499d532c93666acf5a465454a5e", executableSha256: "13b0607f3bf1f062866a84e657d8654e82c534c3e0c45cb39e5f72858e607a4e" },
    "linux-x64-musl": { url: `${RELEASE}/opencode-linux-x64-baseline-musl.tar.gz`, archive: "tar.gz", executable: "opencode", approxBytes: 132_826_503, sha256: "1e6462599dc1ba45bd94a5c8a30b7a58939a1296ef801512f962cdd1758ed546", executableSha256: "3f2398e69e64964aef97a04419c7ba08fd0e047988b89b7746aaa0a5af96e1e7" },
    "linux-arm64-musl": { url: `${RELEASE}/opencode-linux-arm64-musl.tar.gz`, archive: "tar.gz", executable: "opencode", approxBytes: 130_131_124, sha256: "77e69cecf73860933f9b6ef2f5950fb93c54a81ab8fa85908ca01f5167db9af5", executableSha256: "64f8dd3414c85732860b52c7274b76027ae40418a6556058a8670aec395b34d8" },
    "win32-x64": { url: `${RELEASE}/opencode-windows-x64-baseline.zip`, archive: "zip", executable: "opencode.exe", approxBytes: 134_846_215, sha256: "ed2ae9dc00d7f268bc96f456eb4d61297a0001a12d3eeaf87dd115bffc9bb0a8", executableSha256: "f6bc225d2e89c160d1cad4c1e74a3c01716f72b7bafba1093581fd651928d347" },
    "win32-arm64": { url: `${RELEASE}/opencode-windows-arm64.zip`, archive: "zip", executable: "opencode.exe", approxBytes: 127_532_222, sha256: "17c6f93af9dd402948c441166b5232798a647de3790594bb918ce1ee889de04f", executableSha256: "6a6355b4e1ea674c0314441c63d518d0591a68124fcf9da5d67e9d633db815c6" },
  },
};
