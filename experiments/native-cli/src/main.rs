use std::io::{self, Write};
use std::process::ExitCode;

const HELP: &[u8] = include_bytes!("help.txt");

fn main() -> ExitCode {
    let mut args = std::env::args_os().skip(1);
    let command = args.next();
    let output = if args.next().is_some() {
        None
    } else {
        match command.as_deref().and_then(std::ffi::OsStr::to_str) {
            Some("help") => Some(HELP),
            Some("--version") => option_env!("NEURA_NATIVE_PACKAGE_VERSION_LINE").map(str::as_bytes),
            _ => None,
        }
    };
    if let Some(output) = output {
        let mut out = io::stdout().lock();
        return match out.write_all(output).and_then(|_| out.flush()) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) if e.kind() == io::ErrorKind::BrokenPipe => ExitCode::SUCCESS,
            Err(e) => {
                let _ = writeln!(io::stderr().lock(), "neura-native-experiment: {e}");
                ExitCode::FAILURE
            }
        };
    }
    let supported = if option_env!("NEURA_NATIVE_PACKAGE_VERSION_LINE").is_some() {
        "`help` and `--version`"
    } else {
        "`help`"
    };
    let _ = writeln!(
        io::stderr().lock(),
        "Native experiment only supports {supported}. Use the existing `neura` CLI for other commands."
    );
    ExitCode::from(2)
}
