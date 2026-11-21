#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod analysis;
mod commands;
mod gpu_engine;
mod gpu_profiles;
mod gpu_windows;
mod lightroom;
mod onnx_model;
mod raw_cr2;

fn main() {
    tauri::Builder::default()
        .manage(commands::ScanState::default())
        .manage(gpu_engine::GpuEngineState::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            commands::get_photos,
            commands::scan_and_analyze_folder,
            commands::cancel_scan,
            commands::get_photo_preview,
            commands::clear_thumbnail_cache,
            commands::export_cull_csv,
            lightroom::get_lightroom_config,
            lightroom::save_lightroom_config,
            lightroom::test_lightroom_connection,
            lightroom::send_to_lightroom,
            lightroom::open_folder_in_explorer,
            gpu_engine::get_gpu_status,
            gpu_engine::run_gpu_compatibility_test,
            gpu_engine::set_gpu_backend_preference
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
