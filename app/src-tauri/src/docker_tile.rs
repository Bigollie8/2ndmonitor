//! Docker container listing. Uses the `docker` CLI rather than talking to the
//! engine pipe directly — no extra crates, no platform-specific transports,
//! and `docker ps --format '{{json .}}'` is a stable contract.
//!
//! The CLI may not be in PATH (Docker Desktop installs put it under
//! `Program Files\Docker\Docker\resources\bin`). We try the bare command first
//! and fall back to a couple of known install paths before reporting "not
//! installed" to the frontend.

use crate::child_process::{hidden_command, output_within};
use std::io::ErrorKind;
use std::time::Duration;

/// A healthy `docker ps` answers well inside this; a hung engine never does.
const DOCKER_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(serde::Serialize, Debug, Default)]
pub struct DockerContainer {
    pub id: String,
    pub names: String,
    pub image: String,
    pub status: String,
    pub state: String,
    pub ports: String,
    pub created: String,
}

#[derive(serde::Serialize)]
pub struct DockerResult {
    pub containers: Vec<DockerContainer>,
    /// Set when we couldn't reach Docker — frontend shows "Docker not running"
    /// or similar instead of an empty list.
    pub error: Option<String>,
}

#[tauri::command]
pub async fn docker_list_containers() -> Result<DockerResult, String> {
    tokio::task::spawn_blocking(list_containers_blocking)
        .await
        .map_err(|e| format!("join error: {e}"))
}

/// Where the CLI may be, in the order to try. An app started from the Dock
/// gets `/usr/bin:/bin:/usr/sbin:/sbin` as its PATH, which never holds docker.
fn candidates() -> Vec<String> {
    let mut paths = vec!["docker".to_string()];
    if cfg!(windows) {
        // Docker Desktop default install.
        paths.push(r"C:\Program Files\Docker\Docker\resources\bin\docker.exe".into());
    }
    if cfg!(target_os = "macos") {
        paths.push("/usr/local/bin/docker".into());
        paths.push("/opt/homebrew/bin/docker".into());
        if let Ok(home) = std::env::var("HOME") {
            paths.push(format!("{home}/.docker/bin/docker"));
        }
        paths.push("/Applications/Docker.app/Contents/Resources/bin/docker".into());
    }
    paths
}

fn list_containers_blocking() -> DockerResult {
    for cmd in candidates() {
        let result = output_within(
            hidden_command(&cmd).args(["ps", "-a", "--format", "{{json .}}"]),
            DOCKER_TIMEOUT,
        );
        match result {
            Ok(Some(out)) if out.status.success() => {
                let text = String::from_utf8_lossy(&out.stdout);
                let mut containers: Vec<DockerContainer> = Vec::new();
                for line in text.lines() {
                    let line = line.trim();
                    if line.is_empty() {
                        continue;
                    }
                    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(line) {
                        let str_field = |k: &str| -> String {
                            parsed.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string()
                        };
                        containers.push(DockerContainer {
                            id: str_field("ID"),
                            names: str_field("Names"),
                            image: str_field("Image"),
                            status: str_field("Status"),
                            state: str_field("State"),
                            ports: str_field("Ports"),
                            created: str_field("CreatedAt"),
                        });
                    }
                }
                return DockerResult { containers, error: None };
            }
            // The CLI ran, so the other path would only repeat its answer.
            Ok(Some(out)) => return failed(describe_failure(&String::from_utf8_lossy(&out.stderr))),
            Ok(None) => return failed("Docker is not responding".to_string()),
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return failed(format!("could not run docker: {e}")),
        }
    }
    failed("docker not found".to_string())
}

fn failed(error: String) -> DockerResult {
    DockerResult { containers: Vec::new(), error: Some(error) }
}

/// Turn the CLI's stderr into one line for the tile. Docker words "the engine
/// is not running" differently per platform and version; on Windows it is a
/// complaint about a named pipe.
fn describe_failure(stderr: &str) -> String {
    let lower = stderr.to_lowercase();
    let denied = lower.contains("permission denied") || lower.contains("access is denied");
    let unreachable = lower.contains("cannot connect to the docker daemon")
        || lower.contains("failed to connect to the docker api")
        || lower.contains("error during connect")
        || (lower.contains("//./pipe/docker") && lower.contains("cannot find the file"));
    if unreachable && !denied {
        return "Docker daemon not running".to_string();
    }
    stderr
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("docker ps failed")
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::describe_failure;

    /// Reads the file system only; the Docker engine is not contacted.
    #[cfg(target_os = "macos")]
    #[test]
    fn an_installed_cli_is_found_without_the_shell_path() {
        let installed = std::process::Command::new("/bin/zsh").args(["-lc", "command -v docker"]).output();
        if installed.is_ok_and(|o| o.status.success()) {
            assert!(super::candidates().iter().skip(1).any(|p| std::path::Path::new(p).exists()));
        }
    }

    #[test]
    fn every_wording_of_a_stopped_engine_is_recognised() {
        for stderr in [
            "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
            "error during connect: Get \"http://%2F%2F.%2Fpipe%2Fdocker_engine/v1.24/containers/json\": open //./pipe/docker_engine: The system cannot find the file specified.",
            "failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine; check if the path is correct and if the daemon is running: open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.",
        ] {
            assert_eq!(describe_failure(stderr), "Docker daemon not running");
        }
    }

    #[test]
    fn a_permission_problem_is_not_reported_as_a_stopped_engine() {
        let stderr = "error during connect: open //./pipe/docker_engine: Access is denied.";
        assert_eq!(describe_failure(stderr), stderr);
    }

    #[test]
    fn other_failures_show_their_first_real_line() {
        assert_eq!(describe_failure("\n  unknown flag: --format\nSee help"), "unknown flag: --format");
        assert_eq!(describe_failure(""), "docker ps failed");
    }
}
