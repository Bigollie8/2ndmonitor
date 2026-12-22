//! Running console programs from a GUI app.

use std::io::Read;
use std::process::{Command, ExitStatus, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};

/// A `Command` that does not open a console window. Release builds are GUI
/// subsystem, so without the flag Windows gives every console child a new,
/// visible console even when its output is piped. (tauri:dev has a console to
/// inherit, which hides the problem.)
pub fn hidden_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

pub struct Captured {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

/// `Command::output` with a deadline. `Ok(None)` means the deadline passed and
/// the child was killed. Both pipes are drained on their own threads while we
/// wait, so a listing larger than the pipe buffer cannot stall the child.
pub fn output_within(cmd: &mut Command, timeout: Duration) -> std::io::Result<Option<Captured>> {
    let deadline = Instant::now() + timeout;
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stdout = drain(child.stdout.take());
    let stderr = drain(child.stderr.take());

    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Ok(None);
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    // A grandchild can keep a pipe open after the child exits, so these waits
    // share the deadline instead of joining the reader threads.
    let left = || deadline.saturating_duration_since(Instant::now()).max(Duration::from_millis(100));
    let (Ok(stdout), Ok(stderr)) = (stdout.recv_timeout(left()), stderr.recv_timeout(left())) else {
        return Ok(None);
    };
    Ok(Some(Captured { status, stdout, stderr }))
}

fn drain(pipe: Option<impl Read + Send + 'static>) -> Receiver<Vec<u8>> {
    let (tx, rx) = channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        let _ = tx.send(buf);
    });
    rx
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn output_larger_than_the_pipe_buffer_is_captured_whole() {
        let file = std::env::temp_dir().join(format!("hub-drain-{}.txt", std::process::id()));
        std::fs::write(&file, "0123456789\r\n".repeat(40_000)).unwrap();
        let out = output_within(
            hidden_command("findstr.exe").arg("0").arg(&file),
            Duration::from_secs(20),
        );
        let _ = std::fs::remove_file(&file);
        let out = out.unwrap().expect("finished in time");
        assert!(out.status.success());
        assert_eq!(out.stdout.len(), 12 * 40_000);
    }

    #[test]
    fn a_hung_child_is_killed_at_the_deadline() {
        let start = Instant::now();
        let out = output_within(
            hidden_command("ping.exe").args(["-n", "30", "127.0.0.1"]),
            Duration::from_millis(300),
        );
        assert!(out.unwrap().is_none());
        assert!(start.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn a_missing_program_reports_not_found() {
        let err = output_within(&mut hidden_command("hub-no-such-program"), Duration::from_secs(1))
            .err()
            .expect("spawn fails");
        assert_eq!(err.kind(), std::io::ErrorKind::NotFound);
    }
}
