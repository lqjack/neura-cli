# Opt-in native CLI toolchain

This is local setup for the Rust experiment tracked in #2 and #3. It does not run by default in CI, change the shipped Node/Bun launcher, or publish an npm or Cargo package.

```sh
bash scripts/bootstrap-native-experiment.sh -- cargo -V
```

That command verifies the natively running Rust and Cargo 1.85.1 toolchain. It reuses a matching cache; otherwise it installs the pinned minimal toolchain with a checksum-verified official Rustup installer in a private user directory. It does not modify global PATH, a shell profile, or the system default. The PATH used by the child command is pinned to the verified toolchain. For a designated cache, pass `--state /absolute/developer/path`; use `--offline` to refuse bootstrap downloads. An explicit child command is not a network sandbox. The installer check uses the publisher's HTTPS SHA-256; it is not a GPG signature.

To verify the actual experiment, provide a separate clean checkout at its reviewed full SHA (the experiment must exist there):

```sh
bash scripts/bootstrap-native-experiment.sh \
  --checkout /absolute/path/to/verified-checkout --expected-head FULL_REVIEWED_SHA
```

That runs Cargo test and release build with the lockfile and Cargo network disabled. The active toolchain and build output stay in the private setup directory. Missing system linker prerequisites, unavailable official download endpoints or a mismatched checkout fail explicitly. GitHub status, installed npm/Bun parity and performance are separate evidence. The Rust-only check does not measure speed.

If the script reports a setup lock, first ensure no process is using that state. Only then remove the empty `.setup-lock` directory and retry.
