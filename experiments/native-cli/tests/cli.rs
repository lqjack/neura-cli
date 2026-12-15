use std::process::Command;

fn command() -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_neura-native-experiment"));
    command.env_clear();
    command
}

#[test]
fn help_matches_snapshot_without_a_runtime_in_path() {
    let out = command().arg("help").output().unwrap();
    assert!(out.status.success());
    assert!(out.stderr.is_empty());
    assert_eq!(out.stdout, include_bytes!("../src/help.txt"));
}

#[test]
fn unsupported_requests_cannot_dispatch_or_fall_back() {
    for args in [vec![], vec!["--help"], vec!["send", "example"], vec!["help", "extra"], vec!["--version", "extra"], vec!["version"]] {
        let out = command().args(args).output().unwrap();
        assert_eq!(out.status.code(), Some(2));
        assert!(out.stdout.is_empty());
        let supported = if option_env!("NEURA_NATIVE_PACKAGE_VERSION_LINE").is_some() {
            "`help` and `--version`"
        } else {
            "`help`"
        };
        let expected = format!(
            "Native experiment only supports {supported}. Use the existing `neura` CLI for other commands.\n"
        );
        assert_eq!(out.stderr, expected.as_bytes());
    }
}

#[test]
fn version_only_exists_in_opt_in_builds() {
    let out = command().arg("--version").output().unwrap();
    if let Some(version) = option_env!("NEURA_NATIVE_PACKAGE_VERSION_LINE") {
        assert!(out.status.success());
        assert!(out.stderr.is_empty());
        assert_eq!(out.stdout, version.as_bytes());
    } else {
        assert_eq!(out.status.code(), Some(2));
        assert!(out.stdout.is_empty());
        assert!(String::from_utf8_lossy(&out.stderr).contains("Use the existing `neura` CLI"));
    }
}

#[cfg(target_os = "linux")]
#[test]
fn unwritable_diagnostics_do_not_change_unsupported_exit_status() {
    use std::fs::OpenOptions;
    use std::process::Stdio;

    let full = OpenOptions::new().write(true).open("/dev/full").unwrap();
    let out = command().arg("--help").stderr(Stdio::from(full)).output().unwrap();
    assert_eq!(out.status.code(), Some(2));
    assert!(out.stdout.is_empty());
}

#[cfg(target_os = "linux")]
#[test]
fn unwritable_diagnostics_preserve_stdout_failure_status() {
    use std::fs::OpenOptions;
    use std::process::Stdio;

    let full = || OpenOptions::new().write(true).open("/dev/full").unwrap();
    let out = command().arg("help")
        .stdout(Stdio::from(full()))
        .stderr(Stdio::from(full()))
        .output().unwrap();
    assert_eq!(out.status.code(), Some(1));
}
