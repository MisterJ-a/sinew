//! Public links to a local dev server, like VS Code's "Forward a port":
//! a Cloudflare quick tunnel (`cloudflared tunnel --url …`) gives a random
//! `https://….trycloudflare.com` address, with no account. The link lives
//! while the tunnel runs: it closes when the user stops it, when the dev
//! server stops answering, or when Sinew quits.
//!
//! `cloudflared` is the user's own when it is on the PATH, else a copy
//! Sinew downloads from Cloudflare's GitHub releases once the user agrees.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::net::TcpStream;
use tokio::process::{Child, Command};

pub(super) const TUNNEL_CLOSED_EVENT: &str = "tunnel-closed";
/// How long cloudflared may take to print the link.
const START_TIMEOUT: Duration = Duration::from_secs(45);
/// How often the dev server is checked.
const CHECK_EVERY: Duration = Duration::from_secs(10);
/// Checks in a row the server may miss (a restart) before the link closes.
const MISSES_ALLOWED: u32 = 3;

struct Tunnel {
    url: String,
    child: Child,
}

fn tunnels() -> &'static Mutex<HashMap<u16, Tunnel>> {
    static TUNNELS: OnceLock<Mutex<HashMap<u16, Tunnel>>> = OnceLock::new();
    TUNNELS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock() -> std::sync::MutexGuard<'static, HashMap<u16, Tunnel>> {
    tunnels().lock().unwrap_or_else(|err| err.into_inner())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TunnelInfo {
    port: u16,
    url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TunnelStatus {
    /// cloudflared is on the PATH or was downloaded.
    installed: bool,
    tunnels: Vec<TunnelInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TunnelClosed {
    port: u16,
    reason: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TunnelPortInput {
    port: u16,
}

fn binary_name() -> &'static str {
    if cfg!(windows) {
        "cloudflared.exe"
    } else {
        "cloudflared"
    }
}

/// Where Sinew keeps the cloudflared it downloads.
fn own_copy(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_local_data_dir().ok()?;
    Some(dir.join("bin").join(binary_name()))
}

fn on_path() -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    std::env::split_paths(&paths)
        .map(|dir| dir.join(binary_name()))
        .find(|path| path.is_file())
}

fn cloudflared(app: &AppHandle) -> Option<PathBuf> {
    own_copy(app).filter(|path| path.is_file()).or_else(on_path)
}

/// The release file for this machine, from Cloudflare's GitHub releases.
fn download_url() -> Option<String> {
    const BASE: &str = "https://github.com/cloudflare/cloudflared/releases/latest/download/";
    let file = match (std::env::consts::OS, std::env::consts::ARCH) {
        // Windows on ARM runs the x64 build.
        ("windows", _) => "cloudflared-windows-amd64.exe",
        ("linux", "x86_64") => "cloudflared-linux-amd64",
        ("linux", "aarch64") => "cloudflared-linux-arm64",
        ("macos", "aarch64") => "cloudflared-darwin-arm64.tgz",
        ("macos", "x86_64") => "cloudflared-darwin-amd64.tgz",
        _ => return None,
    };
    Some(format!("{BASE}{file}"))
}

fn hide_window(command: &mut Command) {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}

/// Whether something answers on `localhost:port`, over IPv4 or IPv6, and
/// the address that did.
async fn listening(port: u16) -> Option<&'static str> {
    for host in ["127.0.0.1", "[::1]"] {
        let connect = TcpStream::connect(format!("{host}:{port}"));
        if let Ok(Ok(_)) = tokio::time::timeout(Duration::from_secs(2), connect).await {
            return Some(host);
        }
    }
    None
}

/// The quick tunnel's address in a line cloudflared logs.
fn tunnel_url(line: &str) -> Option<String> {
    line.split(|c: char| c.is_whitespace() || c == '|')
        .find(|word| {
            word.starts_with("https://")
                && word.ends_with(".trycloudflare.com")
                && !word.starts_with("https://api.")
        })
        .map(str::to_string)
}

#[tauri::command]
pub(super) fn tunnel_status(app: AppHandle) -> TunnelStatus {
    let mut tunnels = lock();
    // A tunnel whose process ended is gone.
    tunnels.retain(|_, tunnel| matches!(tunnel.child.try_wait(), Ok(None)));
    let mut list: Vec<TunnelInfo> = tunnels
        .iter()
        .map(|(port, tunnel)| TunnelInfo {
            port: *port,
            url: tunnel.url.clone(),
        })
        .collect();
    list.sort_by_key(|info| info.port);
    TunnelStatus {
        installed: cloudflared(&app).is_some(),
        tunnels: list,
    }
}

/// Downloads cloudflared into Sinew's data folder. The panel asks the user
/// first.
#[tauri::command]
pub(super) async fn tunnel_install(app: AppHandle) -> Result<(), String> {
    if cloudflared(&app).is_some() {
        return Ok(());
    }
    let url = download_url().ok_or("cloudflared has no build for this system")?;
    let target = own_copy(&app).ok_or("Sinew's data folder is unavailable")?;
    let dir = target
        .parent()
        .ok_or("Sinew's data folder is unavailable")?;
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|err| format!("could not create {}: {err}", dir.display()))?;
    let response = reqwest::get(&url)
        .await
        .and_then(|response| response.error_for_status())
        .map_err(|err| format!("could not download cloudflared: {err}"))?;
    let bytes = response
        .bytes()
        .await
        .map_err(|err| format!("could not download cloudflared: {err}"))?;
    let partial = dir.join(format!("{}.part", binary_name()));
    tokio::fs::write(&partial, &bytes)
        .await
        .map_err(|err| format!("could not save cloudflared: {err}"))?;
    if url.ends_with(".tgz") {
        extract_tgz(&partial, dir).await?;
        let _ = tokio::fs::remove_file(&partial).await;
    } else {
        tokio::fs::rename(&partial, &target)
            .await
            .map_err(|err| format!("could not save cloudflared: {err}"))?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755))
            .await
            .map_err(|err| format!("could not make cloudflared runnable: {err}"))?;
    }
    if !target.is_file() {
        return Err("the download did not contain cloudflared".into());
    }
    Ok(())
}

/// The macOS release is a `.tgz` holding the `cloudflared` binary.
async fn extract_tgz(archive: &Path, dir: &Path) -> Result<(), String> {
    let status = Command::new("tar")
        .arg("-xzf")
        .arg(archive)
        .arg("-C")
        .arg(dir)
        .status()
        .await
        .map_err(|err| format!("could not unpack cloudflared: {err}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("could not unpack cloudflared".into())
    }
}

/// Opens a public link to `localhost:port`, or returns the one already open.
#[tauri::command]
pub(super) async fn tunnel_start(
    app: AppHandle,
    input: TunnelPortInput,
) -> Result<TunnelInfo, String> {
    let port = input.port;
    {
        let mut tunnels = lock();
        if let Some(tunnel) = tunnels.get_mut(&port) {
            if matches!(tunnel.child.try_wait(), Ok(None)) {
                return Ok(TunnelInfo {
                    port,
                    url: tunnel.url.clone(),
                });
            }
            tunnels.remove(&port);
        }
    }
    let host = listening(port).await.ok_or_else(|| {
        format!("Nothing answers on localhost:{port}: start the dev server first.")
    })?;
    let binary = cloudflared(&app).ok_or("cloudflared is not installed")?;

    let mut command = Command::new(&binary);
    command
        .args(["tunnel", "--no-autoupdate", "--url"])
        .arg(format!("http://{host}:{port}"))
        // Dev servers (Vite, Next…) refuse other host names.
        .arg("--http-host-header")
        .arg(format!("localhost:{port}"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    hide_window(&mut command);
    let mut child = command
        .spawn()
        .map_err(|err| format!("could not start cloudflared: {err}"))?;
    let stderr = child.stderr.take().ok_or("cloudflared gave no output")?;
    let mut lines = BufReader::new(stderr).lines();

    let mut log = Vec::new();
    let found = tokio::time::timeout(START_TIMEOUT, async {
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(url) = tunnel_url(&line) {
                return Some(url);
            }
            log.push(line);
        }
        None
    })
    .await;
    let url = match found {
        Ok(Some(url)) => url,
        outcome => {
            let _ = child.start_kill();
            let detail = log
                .iter()
                .rev()
                .find(|line| line.contains("ERR"))
                .cloned()
                .unwrap_or_default();
            return Err(match outcome {
                Err(_) => format!("Cloudflare did not give a link in time. {detail}"),
                _ => format!("cloudflared stopped before giving a link. {detail}"),
            }
            .trim()
            .to_string());
        }
    };
    // Keep reading, or cloudflared blocks on a full pipe.
    tauri::async_runtime::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });

    lock().insert(
        port,
        Tunnel {
            url: url.clone(),
            child,
        },
    );
    tauri::async_runtime::spawn(watch(app, port, url.clone()));
    Ok(TunnelInfo { port, url })
}

/// Closes the link when the dev server stops, or when cloudflared exits.
async fn watch(app: AppHandle, port: u16, url: String) {
    let mut misses = 0;
    loop {
        tokio::time::sleep(CHECK_EVERY).await;
        let reason = {
            let mut tunnels = lock();
            match tunnels.get_mut(&port) {
                // Stopped by the user, or replaced by a newer tunnel.
                None => return,
                Some(tunnel) if tunnel.url != url => return,
                Some(tunnel) => match tunnel.child.try_wait() {
                    Ok(None) => None,
                    _ => Some("The tunnel stopped."),
                },
            }
        };
        let reason = match reason {
            Some(reason) => reason,
            None if listening(port).await.is_some() => {
                misses = 0;
                continue;
            }
            None => {
                misses += 1;
                if misses < MISSES_ALLOWED {
                    continue;
                }
                "The dev server stopped, so the link was closed."
            }
        };
        let removed = {
            let mut tunnels = lock();
            match tunnels.get(&port) {
                Some(tunnel) if tunnel.url == url => tunnels.remove(&port),
                _ => None,
            }
        };
        if let Some(mut tunnel) = removed {
            let _ = tunnel.child.start_kill();
            let _ = app.emit(
                TUNNEL_CLOSED_EVENT,
                TunnelClosed {
                    port,
                    reason: reason.into(),
                },
            );
        }
        return;
    }
}

#[tauri::command]
pub(super) fn tunnel_stop(input: TunnelPortInput) {
    if let Some(mut tunnel) = lock().remove(&input.port) {
        let _ = tunnel.child.start_kill();
    }
}

/// Closes every link when Sinew quits.
pub(super) fn stop_all() {
    for (_, mut tunnel) in lock().drain() {
        let _ = tunnel.child.start_kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_link_is_read_from_cloudflared_logs() {
        let line =
            "2026-12-01T10:00:00Z INF |  https://brave-otter-lake.trycloudflare.com              |";
        assert_eq!(
            tunnel_url(line).as_deref(),
            Some("https://brave-otter-lake.trycloudflare.com")
        );
        assert_eq!(
            tunnel_url("INF Requesting new quick Tunnel on trycloudflare.com..."),
            None
        );
        assert_eq!(
            tunnel_url("ERR failed to request https://api.trycloudflare.com"),
            None
        );
    }
}
