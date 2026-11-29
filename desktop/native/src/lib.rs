use std::{env, error::Error, path::PathBuf, sync::Arc};
use tauri::{AppHandle, WebviewUrl, WebviewWindowBuilder};

pub mod want_to_go_bridge;
use want_to_go_bridge::WantToGoBridge;

pub const APP_URL: &str = "http://127.0.0.1:19261/";

#[tauri::command]
fn desktop_runtime() -> &'static str {
    "starmap-tauri-webview2-spike"
}

#[tauri::command]
fn close_spike(app: AppHandle) {
    app.exit(0);
}

pub fn run_window(want_to_go_bridge: Option<Arc<WantToGoBridge>>) -> Result<i32, Box<dyn Error>> {
    let profile = PathBuf::from(
        env::var_os("STARMAP_SPIKE_WEBVIEW_PROFILE").ok_or("missing isolated WebView2 profile")?,
    );
    if !profile.is_absolute() || !profile.is_dir() {
        return Err("the isolated WebView2 profile must be an existing absolute directory".into());
    }
    let visible = !env::args().skip(1).any(|arg| arg == "--hidden");
    let version = env::var("STARMAP_PACKAGE_VERSION")?;
    let app = tauri::Builder::default()
        .manage(want_to_go_bridge)
        .invoke_handler(tauri::generate_handler![
            desktop_runtime,
            close_spike,
            want_to_go_bridge::save_want_to_go_note,
            want_to_go_bridge::add_want_to_go,
            want_to_go_bridge::set_want_to_go_hidden,
            want_to_go_bridge::delete_hidden_want_to_go
        ])
        .setup(move |app| {
            let url: tauri::Url = APP_URL.parse()?;
            let app_origin = url.origin();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title(format!("StarMap Desktop Prototype {version}"))
                .inner_size(1100.0, 740.0)
                .visible(visible)
                .data_directory(profile)
                .on_navigation(move |target| target.origin() == app_origin)
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())?;
    Ok(app.run_return(|_, _| {}))
}
