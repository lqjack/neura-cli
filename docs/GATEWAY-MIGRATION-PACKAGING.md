# Separate CLI packaging from the legacy gateway

Refs lqjack/neura-os#1220. From the independent checkout on Node 24/npm 11:

```sh
bash scripts/verify-gateway-migration-package.sh
```

Both modes first require the name and version in `package.json` to match the
top-level and root package entries of `package-lock.json`, and require the
manifest to expose the `neura` command at `bin/neura.js`. The pack receipt
also checks the name and version reported by npm against the source manifest.
Run `node --test tests/packaging-root-identity.test.mjs` for isolated negative
controls before invoking npm.

The local check uses npm pack twice, in offline mode with lifecycle scripts
disabled and an isolated cache. It requires byte-identical archives and
checks the archive contains the CLI entry paths and the README-linked public
`.env.example` and `CONTRIBUTING.md` files. For a stronger gate, put Bun
on `PATH` (Bun 1.3.5 validated for the JSONC-based smoke gate) and supply
trusted local dependency tarballs matching the pins and
integrities in `bun.lock` (for 0.1.2, dotenv 16.6.1 and yaml 2.9.0):

```sh
bash scripts/verify-gateway-migration-package.sh --smoke /path/to/dotenv.tgz /path/to/yaml.tgz
```

Before packing or installation, smoke mode compares direct dependency ranges
with `package.json`, and checks resolved versions and SHA-512 integrities agree
across `package-lock.json` and `bun.lock`. Bun reads the latter as JSONC; a
missing, malformed, or unsupported Bun lock stops the check. Only then does
smoke mode copy the supplied tarballs into private temporary storage and
verify their SHA-512s against those agreed pins.
Each locked direct dependency needs exactly one matching archive; filenames and
argument order do not identify packages. The npm cache does not replace the
explicit archive arguments. Pack-only mode does not need Bun or dependency
archives. To replay the lock checks without packing or installing, run
`node --test tests/packaging-dependency-inputs.test.mjs` with Bun on `PATH`.
The smoke test installs the newly packed tarball with the verified copies into
a temporary prefix, with the registry offline and lifecycle scripts disabled.
It then runs the installed `neura help` and a local `neura connector list
--plugin package-smoke --json` against a synthetic YAML catalog. The catalog
must match the fixture's exact JSON shape, so the smoke also proves the full
dispatcher runs even if help uses a lightweight entry. Both commands run from
an unrelated directory with an isolated home and no inherited credentials or
gateway variables. Before launch, the POSIX smoke verifies the installed
package manifest, npm symlink target and staged archive SHA-256. It also
binds npm's pack inventory to the same archive using its SHA-512 integrity
and size and checks runtime membership against the tar index. Installed
`package.json`, `tsconfig.json`, and every archived regular
runtime file under `bin/` and `src/` must match the corresponding tar member
byte for byte (using `tar` with gzip and stdout support). The verifier ignores
`TAR_OPTIONS` for these tar reads; on Linux it uses a UTF-8 locale for archive
filenames even when the caller runs in an ASCII locale. An extra installed
entry under `bin/` or `src/` also rejects the receipt; matching every packed
file is not sufficient if an older runtime file was left behind. Empty
directories are not considered runtime entries. The packaged TypeScript
configuration binds the `@/*` alias used by the Bun dispatcher.
The resolved POSIX launcher must also be executable by the smoke process and
start with the package's exact `#!/usr/bin/env node` line with an LF terminator.
A direct Node invocation is not a substitute for launching npm's installed bin. This POSIX check does not validate Windows's `neura.cmd` launcher.
This is not a whole-install comparison: docs, demos and dependency trees are
outside this receipt, and actual help and catalog execution remain required.
Require an exit status of zero and an `installedCliSmoke: "passed"` receipt whose
`name`, `version` and `digest` match the earlier pack receipt. Pack-only
mode does not provide that receipt. Run
`node --test tests/packaging-installed-identity.test.mjs` for synthetic
path, identity and byte controls on an offline-installed synthetic package.
No real connector is invoked; the gate does not publish, modify workflows or
tags, or contact either gateway. These local checks do not prove registry
provenance or network compatibility.

Negative replay after composing a split help/dispatcher entry: in a disposable
source copy only, remove `src/cli-full.ts` and rerun the smoke. Packing and help
can still work, but the catalog probe must fail and the success receipt must
be absent.

Prior clean-room baseline at `6b528dd36fd08ee1f084156c9edd5824aa891e02`
matched all 78 tracked blobs; the unpacked CLI `help` passed and the 47
existing Bun tests passed with pinned local runtime and lockfile dependencies.
As of the verified migration baseline the registry contained 0.1.1 from the
old repo, while the standalone 0.1.2 GitHub release's publish job failed.
Use a future authorized independent registry receipt, integrity digest and
provenance before changing or disabling old release triggers.
