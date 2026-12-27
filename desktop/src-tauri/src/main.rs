// Stops Windows opening a console window behind the app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod updates;

use tauri::{
    AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    webview::{PermissionKind, PermissionResponse},
};

fn main() {
    let builder = tauri::Builder::default()
        // Opening the app again brings back the window that's already there.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let window = app
                .get_webview_window("main")
                .filter(|window| window.is_visible().unwrap_or(true));
            if let Some(window) = window.or_else(|| app.get_webview_window("launcher")) {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            updates::can_update,
            updates::find_update,
            updates::restart_to_update
        ]);

    #[cfg(target_os = "linux")]
    let builder = builder
        .plugin(start_media())
        .plugin(tauri_plugin_webrtc::init());

    builder
        .setup(|app| {
            if updates::can_update() {
                updates::launch(app.handle())?;
            } else {
                open_window(app.handle(), |builder| builder)?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Bro app couldn't start");
}

type Builder<'a> = WebviewWindowBuilder<'a, tauri::Wry, AppHandle>;

/// Opens the app itself. `adjust` can change the window before it's made.
fn open_window<'a>(
    app: &'a AppHandle,
    adjust: impl FnOnce(Builder<'a>) -> Builder<'a>,
) -> tauri::Result<WebviewWindow> {
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("Bro app")
        .inner_size(1200.0, 780.0)
        .min_inner_size(380.0, 480.0)
        // Lets the page itself receive files dropped on the window.
        .disable_drag_drop_handler()
        // The window only ever shows our own bundled page. The system
        // still asks the person before it hands over a device.
        .on_permission_request(|_, kind| match kind {
            PermissionKind::Microphone
            | PermissionKind::Camera
            | PermissionKind::DisplayCapture => PermissionResponse::Allow,
            _ => PermissionResponse::Default,
        });
    let window = adjust(builder).build()?;
    #[cfg(target_os = "linux")]
    allow_media(&window)?;
    Ok(window)
}

/// The calling plugin asks WebKitGTK which video formats it can encode as soon
/// as a page loads. In 2.50, which Debian 12 and Ubuntu 22.04 have, that crashes
/// the page unless GStreamer is already running, and this question starts it.
/// Has to be added before the calling plugin, so its script runs first.
#[cfg(target_os = "linux")]
fn start_media() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("start-media")
        .js_init_script_on_all_frames("document.createElement('video').canPlayType('video/mp4');")
        .build()
}

/// WebKitGTK keeps the microphone and camera off unless the app opts in.
#[cfg(target_os = "linux")]
fn allow_media(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use webkit2gtk::{SettingsExt, WebViewExt};

    window.with_webview(|webview| {
        if let Some(settings) = WebViewExt::settings(&webview.inner()) {
            settings.set_enable_media_stream(true);
            settings.set_media_playback_requires_user_gesture(false);
        }
    })
}
