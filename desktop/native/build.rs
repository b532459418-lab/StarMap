fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "desktop_runtime",
        "close_spike",
        "save_want_to_go_note",
        "add_want_to_go",
        "set_want_to_go_hidden",
        "delete_hidden_want_to_go",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("could not generate StarMap desktop spike assets and capabilities");
}
