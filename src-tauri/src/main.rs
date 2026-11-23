#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod analysis;
mod commands;
mod gpu_engine;
mod gpu_profiles;
mod gpu_windows;
mod lightroom;
mod onnx_model;
mod raw_cr2;
mod storage;

fn main() {
    tauri::Builder::default()
        .manage(commands::ScanState::default())
        .manage(gpu_engine::GpuEngineState::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            commands::get_photos,
            commands::scan_and_analyze_folder,
            commands::scan_selected_files,
            commands::resume_scan_session,
            commands::inspect_import_folder,
            commands::inspect_import_files,
            commands::cancel_scan,
            commands::get_photo_preview,
            commands::clear_thumbnail_cache,
            commands::run_pipeline_benchmark,
            storage::list_storage_drives,
            storage::get_folder_storage_info,
            storage::get_storage_config,
            storage::set_working_directory,
            storage::reset_working_directory,
            storage::get_saved_session,
            storage::discard_saved_session,
            lightroom::get_lightroom_config,
            lightroom::save_lightroom_config,
            lightroom::test_lightroom_connection,
            lightroom::send_to_lightroom,
            lightroom::export_photos_to_folder,
            lightroom::open_folder_in_explorer,
            gpu_engine::get_gpu_status,
            gpu_engine::run_gpu_compatibility_test,
            gpu_engine::set_gpu_backend_preference,
            gpu_engine::get_hardware_telemetry,
            gpu_engine::get_last_pipeline_profile,
            gpu_engine::get_scan_worker_count,
            gpu_engine::set_scan_worker_count
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
