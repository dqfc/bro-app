//! Looks for a new release before the app opens, in a small window of its own,
//! and installs it. The updater only accepts files signed with the key that
//! belongs to the public one in tauri.conf.json.

use std::{
    fs,
    path::PathBuf,
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    async_runtime::{self, Sender},
    webview::PageLoadEvent,
};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::time::{sleep, timeout};

/// A connection this slow shouldn't keep the app from opening.
const CHECK: Duration = Duration::from_secs(8);
/// How long a download may go without getting anywhere.
const STALLED: Duration = Duration::from_secs(20);
/// The small window stays at least this long. Any less is just a flash.
const SHOWN: Duration = Duration::from_millis(1200);

/// Whether this copy can replace itself. On Linux only the AppImage can.
/// Installed packages belong to the system, which updates them.
#[tauri::command]
pub fn can_update() -> bool {
    !cfg!(debug_assertions)
        && (!cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_some())
}

/// The newest version, if it's newer than this one.
#[tauri::command]
pub async fn find_update(app: AppHandle) -> Result<Option<String>, String> {
    Ok(check(&app).await?.map(|update| update.version))
}

/// Opens the app again, which installs the update on the way.
#[tauri::command]
pub async fn restart_to_update(app: AppHandle) {
    if let Some(file) = tried(&app) {
        let _ = fs::remove_file(file);
    }
    app.restart()
}

/// Shows the small window, updates if there's something newer, and then opens the app.
pub fn launch(app: &AppHandle) -> tauri::Result<()> {
    let (loaded, mut wait) = async_runtime::channel(1);
    let builder =
        WebviewWindowBuilder::new(app, "launcher", WebviewUrl::App("launcher.html".into()))
            .title("Bro app")
            .inner_size(300.0, 340.0)
            .resizable(false)
            .maximizable(false)
            .decorations(false)
            .center();
    let launcher = hidden(builder, loaded).build()?;
    let app = app.clone();
    async_runtime::spawn(async move {
        let _ = timeout(Duration::from_secs(3), wait.recv()).await;
        let _ = launcher.show();
        let shown = Instant::now();
        if let Err(error) = update(&app, &launcher).await {
            eprintln!("Couldn't update: {error}");
        }
        sleep(SHOWN.saturating_sub(shown.elapsed())).await;
        if let Err(error) = open(&app, &launcher).await {
            eprintln!("Couldn't open the window: {error}");
            app.exit(1);
        }
    });
    Ok(())
}

/// Keeps a window out of sight, and says when its page has loaded.
fn hidden(builder: crate::Builder<'_>, loaded: Sender<()>) -> crate::Builder<'_> {
    builder.visible(false).on_page_load(move |_, page| {
        if matches!(page.event(), PageLoadEvent::Finished) {
            let _ = loaded.try_send(());
        }
    })
}

/// Swaps the small window for the app once there's something to see in it.
async fn open(app: &AppHandle, launcher: &WebviewWindow) -> tauri::Result<()> {
    let (loaded, mut wait) = async_runtime::channel(1);
    let window = crate::open_window(app, move |builder| hidden(builder, loaded))?;
    let _ = timeout(Duration::from_secs(5), wait.recv()).await;
    window.show()?;
    let _ = window.set_focus();
    launcher.close()
}

async fn check(app: &AppHandle) -> Result<Option<Update>, String> {
    let updater = app.updater_builder().timeout(CHECK).build().map_err(text)?;
    updater.check().await.map_err(text)
}

async fn update(app: &AppHandle, launcher: &WebviewWindow) -> Result<(), String> {
    let Some(mut update) = check(app).await? else {
        return Ok(());
    };
    // If it didn't work last time, open the app instead of trying forever.
    // The time after that tries again.
    if let Some(file) = tried(app) {
        if fs::read_to_string(&file).is_ok_and(|version| version == update.version) {
            let _ = fs::remove_file(file);
            return Err(format!("{} didn't install last time", update.version));
        }
        if let Some(folder) = file.parent() {
            let _ = fs::create_dir_all(folder);
        }
        let _ = fs::write(file, &update.version);
    }

    show(launcher, 0.0);
    // That limit was for the check. A download can take longer.
    update.timeout = None;
    let (moved, mut movement) = async_runtime::channel::<f64>(16);
    let download = async_runtime::spawn({
        let update = update.clone();
        async move {
            let mut done = 0;
            update
                .download(
                    move |bytes, total| {
                        done += bytes as u64;
                        let _ = moved
                            .try_send(done as f64 / total.unwrap_or(0).max(done).max(1) as f64);
                    },
                    || {},
                )
                .await
        }
    });
    loop {
        match timeout(STALLED, movement.recv()).await {
            Ok(Some(fraction)) => show(launcher, fraction),
            // Finished, one way or the other.
            Ok(None) => break,
            Err(_) => {
                download.abort();
                return Err("The download stopped".into());
            }
        }
    }
    let file = download.await.map_err(text)?.map_err(text)?;
    show(launcher, 1.0);
    // On Windows this closes the app, and the installer opens it again.
    update.install(file).map_err(text)?;
    sleep(Duration::from_millis(300)).await;
    app.restart()
}

fn show(launcher: &WebviewWindow, fraction: f64) {
    let _ = launcher.eval(format!(
        "document.body.className = 'updating'; document.querySelector('p').textContent = 'Updating...'; document.querySelector('progress').value = {fraction:.3}"
    ));
}

/// Remembers which version was last installed.
fn tried(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join("last-update"))
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}
