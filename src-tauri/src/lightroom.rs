use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};

const CONFIG_FILE_NAME: &str = "lightroom-config.json";
const COPY_BUFFER_BYTES: usize = 1024 * 1024; // 1 MB streaming buffer to keep RAM low

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LightroomConfig {
    pub enabled: bool,
    pub watched_folder: String,
    pub destination_folder: String,
    pub duplicate_strategy: String,
}

impl Default for LightroomConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            watched_folder: String::new(),
            destination_folder: String::new(),
            duplicate_strategy: "skip".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LightroomConnectionReport {
    pub status: String,
    pub watched_folder_exists: bool,
    pub watched_folder_writable: bool,
    pub watched_folder_empty: bool,
    pub existing_items_count: usize,
    pub destination_folder_valid: bool,
    pub folders_conflict: bool,
    pub lightroom_running: Option<bool>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LightroomFileTransferResult {
    pub source_path: String,
    pub file_name: String,
    pub destination_path: Option<String>,
    pub status: String, // "copied" | "skipped_duplicate" | "failed"
    pub bytes_copied: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightroomTransferProgress {
    pub processed: usize,
    pub total: usize,
    pub current_file: String,
    pub copied_count: usize,
    pub skipped_count: usize,
    pub failed_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LightroomTransferReport {
    pub summary_status: String,
    pub watched_folder: String,
    pub total_requested: usize,
    pub copied_count: usize,
    pub skipped_count: usize,
    pub failed_count: usize,
    pub import_note: String,
    pub results: Vec<LightroomFileTransferResult>,
}

fn config_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Failed to resolve app config directory: {}", e))?;
    Ok(dir.join(CONFIG_FILE_NAME))
}

pub fn load_config_from_path(path: &Path) -> LightroomConfig {
    if !path.is_file() {
        return LightroomConfig::default();
    }
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<LightroomConfig>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_config_to_path(
    path: &Path,
    mut config: LightroomConfig,
) -> Result<LightroomConfig, String> {
    config.watched_folder = config.watched_folder.trim().to_string();
    config.destination_folder = config.destination_folder.trim().to_string();
    if config.duplicate_strategy != "rename" {
        config.duplicate_strategy = "skip".into();
    }

    if !config.watched_folder.is_empty()
        && !config.destination_folder.is_empty()
        && paths_refer_to_same_dir(
            Path::new(&config.watched_folder),
            Path::new(&config.destination_folder),
        )
    {
        return Err(
            "Watched Folder and Lightroom Destination Folder must be different directories.".into(),
        );
    }

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create config directory: {}", e))?;
    }

    let json = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("Failed to serialize Lightroom config: {}", e))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json)
        .map_err(|e| format!("Failed to write Lightroom config: {}", e))?;
    fs::rename(&tmp, path)
        .map_err(|e| format!("Failed to save Lightroom config: {}", e))?;

    Ok(config)
}

fn paths_refer_to_same_dir(a: &Path, b: &Path) -> bool {
    if let (Ok(ca), Ok(cb)) = (fs::canonicalize(a), fs::canonicalize(b)) {
        return ca == cb;
    }
    let norm_a = a.to_string_lossy().trim_end_matches(['/', '\\']).to_lowercase();
    let norm_b = b.to_string_lossy().trim_end_matches(['/', '\\']).to_lowercase();
    !norm_a.is_empty() && norm_a == norm_b
}

fn check_directory_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".photoselect_probe_{}.tmp", std::process::id()));
    match OpenOptions::new().write(true).create_new(true).open(&probe) {
        Ok(mut f) => {
            let _ = f.write_all(b"ok");
            drop(f);
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

#[cfg(target_os = "windows")]
fn detect_lightroom_running() -> Option<bool> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let output = std::process::Command::new("tasklist")
        .args(["/FI", "IMAGENAME eq Lightroom.exe", "/NH"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;

    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout).to_lowercase();
    Some(stdout.contains("lightroom.exe"))
}

#[cfg(not(target_os = "windows"))]
fn detect_lightroom_running() -> Option<bool> {
    None
}

pub fn evaluate_connection(config: &LightroomConfig) -> LightroomConnectionReport {
    let watched_trimmed = config.watched_folder.trim();
    let dest_trimmed = config.destination_folder.trim();
    let lightroom_running = detect_lightroom_running();

    if watched_trimmed.is_empty() {
        return LightroomConnectionReport {
            status: "Watched folder missing".into(),
            watched_folder_exists: false,
            watched_folder_writable: false,
            watched_folder_empty: true,
            existing_items_count: 0,
            destination_folder_valid: false,
            folders_conflict: false,
            lightroom_running,
            message: "Please select an empty Lightroom Auto Import Watched Folder.".into(),
        };
    }

    let watched_path = Path::new(watched_trimmed);
    let watched_exists = watched_path.is_dir();

    if !watched_exists {
        return LightroomConnectionReport {
            status: "Watched folder missing".into(),
            watched_folder_exists: false,
            watched_folder_writable: false,
            watched_folder_empty: true,
            existing_items_count: 0,
            destination_folder_valid: !dest_trimmed.is_empty() && Path::new(dest_trimmed).is_dir(),
            folders_conflict: false,
            lightroom_running,
            message: format!("Watched folder does not exist: {}", watched_trimmed),
        };
    }

    let writable = check_directory_writable(watched_path);
    let existing_items_count = fs::read_dir(watched_path)
        .map(|entries| {
            entries
                .filter_map(|e| e.ok())
                .filter(|e| {
                    let name = e.file_name();
                    !name.to_string_lossy().starts_with('.')
                })
                .count()
        })
        .unwrap_or(0);
    let watched_empty = existing_items_count == 0;

    let folders_conflict = !dest_trimmed.is_empty()
        && paths_refer_to_same_dir(watched_path, Path::new(dest_trimmed));
    let dest_valid = dest_trimmed.is_empty() || Path::new(dest_trimmed).is_dir();

    if folders_conflict {
        return LightroomConnectionReport {
            status: "Destination folder unavailable".into(),
            watched_folder_exists: true,
            watched_folder_writable: writable,
            watched_folder_empty: watched_empty,
            existing_items_count,
            destination_folder_valid: false,
            folders_conflict: true,
            lightroom_running,
            message: "Watched Folder and Destination Folder cannot be the same directory. Lightroom requires a separate destination folder.".into(),
        };
    }

    if !dest_trimmed.is_empty() && !dest_valid {
        return LightroomConnectionReport {
            status: "Destination folder unavailable".into(),
            watched_folder_exists: true,
            watched_folder_writable: writable,
            watched_folder_empty: watched_empty,
            existing_items_count,
            destination_folder_valid: false,
            folders_conflict: false,
            lightroom_running,
            message: format!("Configured destination folder does not exist: {}", dest_trimmed),
        };
    }

    if !writable {
        return LightroomConnectionReport {
            status: "Watched folder missing".into(),
            watched_folder_exists: true,
            watched_folder_writable: false,
            watched_folder_empty: watched_empty,
            existing_items_count,
            destination_folder_valid: dest_valid,
            folders_conflict: false,
            lightroom_running,
            message: "Watched folder is not writable. Check folder permissions.".into(),
        };
    }

    if lightroom_running == Some(false) {
        let extra = if !watched_empty {
            format!(
                " ({} existing file(s) already in watched folder.)",
                existing_items_count
            )
        } else {
            String::new()
        };
        return LightroomConnectionReport {
            status: "Lightroom not detected".into(),
            watched_folder_exists: true,
            watched_folder_writable: true,
            watched_folder_empty: watched_empty,
            existing_items_count,
            destination_folder_valid: dest_valid,
            folders_conflict: false,
            lightroom_running,
            message: format!(
                "Watched folder is available, but Adobe Lightroom Classic (Lightroom.exe) is not currently running. Copied files will wait in the watched folder until Lightroom opens with Auto Import enabled.{}",
                extra
            ),
        };
    }

    let status = if config.enabled {
        "Lightroom Auto Import configured".to_string()
    } else {
        "Watched folder available".to_string()
    };

    let message = if !watched_empty {
        format!(
            "Watched folder is writable and currently contains {} file(s). Note: Lightroom Classic requires an initially empty folder when first enabling Auto Import.",
            existing_items_count
        )
    } else if lightroom_running == Some(true) {
        "Watched folder is empty and writable, and Adobe Lightroom Classic is running.".into()
    } else {
        "Watched folder is empty and writable. Ensure Auto Import is enabled in Lightroom Classic (File > Auto Import > Auto Import Settings).".into()
    };

    LightroomConnectionReport {
        status,
        watched_folder_exists: true,
        watched_folder_writable: true,
        watched_folder_empty: watched_empty,
        existing_items_count,
        destination_folder_valid: dest_valid,
        folders_conflict: false,
        lightroom_running,
        message,
    }
}

fn unique_collision_path(dest_dir: &Path, original_name: &str, reserved: &HashSet<String>) -> PathBuf {
    let orig_path = Path::new(original_name);
    let stem = orig_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("photo");
    let ext = orig_path.extension().and_then(|s| s.to_str());

    let mut counter = 1usize;
    loop {
        let candidate_name = match ext {
            Some(e) => format!("{}_{}.{}", stem, counter, e),
            None => format!("{}_{}", stem, counter),
        };
        let lower = candidate_name.to_ascii_lowercase();
        let candidate_path = dest_dir.join(&candidate_name);
        if !candidate_path.exists() && !reserved.contains(&lower) {
            return candidate_path;
        }
        counter += 1;
    }
}

fn compute_stream_fnv1a_step(mut hash: u64, chunk: &[u8]) -> u64 {
    const PRIME: u64 = 0x100000001b3;
    for &b in chunk {
        hash ^= b as u64;
        hash = hash.wrapping_mul(PRIME);
    }
    hash
}

fn verify_file_checksum(path: &Path, expected_hash: u64, expected_size: u64) -> Result<(), String> {
    let meta = fs::metadata(path)
        .map_err(|e| format!("Gagal memverifikasi file hasil salinan: {}", e))?;
    if meta.len() != expected_size {
        return Err(format!(
            "Verifikasi ukuran gagal (diharapkan {} byte, tertulis {} byte)",
            expected_size,
            meta.len()
        ));
    }

    let mut file = File::open(path)
        .map_err(|e| format!("Gagal membuka file sementara untuk verifikasi integritas: {}", e))?;
    let mut buf = vec![0u8; COPY_BUFFER_BYTES];
    let mut actual_hash: u64 = 0xcbf29ce484222325;
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Gagal membaca ulang hasil salinan untuk verifikasi: {}", e))?;
        if n == 0 {
            break;
        }
        actual_hash = compute_stream_fnv1a_step(actual_hash, &buf[..n]);
    }
    if actual_hash != expected_hash {
        return Err("Verifikasi integritas checksum gagal setelah penyalinan.".into());
    }
    Ok(())
}

/// Copies a single original file safely using a temporary non-image extension (`.photoselect_tmp`)
/// so Lightroom's Auto Import watcher cannot pick up a partially written file, verifies byte size
/// and checksum integrity, and atomically renames to the final original filename.
fn safe_copy_original_file(
    src_path: &Path,
    dest_dir: &Path,
    duplicate_strategy: &str,
    reserved_names: &mut HashSet<String>,
) -> LightroomFileTransferResult {
    let file_name = src_path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "unknown".into());
    let src_str = src_path.to_string_lossy().into_owned();

    if !src_path.is_file() {
        return LightroomFileTransferResult {
            source_path: src_str,
            file_name,
            destination_path: None,
            status: "failed".into(),
            bytes_copied: 0,
            error: Some(
                "File sumber tidak ditemukan atau drive penyimpanan telah terputus.".into(),
            ),
        };
    }

    let src_meta = match fs::metadata(src_path) {
        Ok(m) => m,
        Err(e) => {
            return LightroomFileTransferResult {
                source_path: src_str,
                file_name,
                destination_path: None,
                status: "failed".into(),
                bytes_copied: 0,
                error: Some(format!("Gagal membaca info file sumber: {}", e)),
            };
        }
    };
    let expected_size = src_meta.len();

    let lower_name = file_name.to_ascii_lowercase();
    let default_dest = dest_dir.join(&file_name);
    let collision = default_dest.exists() || reserved_names.contains(&lower_name);

    let final_dest = if collision {
        if duplicate_strategy == "rename" {
            unique_collision_path(dest_dir, &file_name, reserved_names)
        } else {
            return LightroomFileTransferResult {
                source_path: src_str,
                file_name,
                destination_path: Some(default_dest.to_string_lossy().into_owned()),
                status: "skipped_duplicate".into(),
                bytes_copied: 0,
                error: Some("Skipped: file with identical name already exists or is queued in watched folder".into()),
            };
        }
    } else {
        default_dest
    };

    let final_name_lower = final_dest
        .file_name()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();

    // Hidden dot-prefixed file ending in `.photoselect_tmp` ensures Lightroom ignores it until rename
    let tmp_name = format!(".{}.{}.photoselect_tmp", file_name, std::process::id());
    let tmp_dest = dest_dir.join(tmp_name);

    let copy_result: Result<u64, String> = (|| {
        let mut src_file = File::open(src_path)
            .map_err(|e| format!("Gagal membuka file sumber (pastikan drive terhubung): {}", e))?;
        let mut dst_file = File::create(&tmp_dest)
            .map_err(|e| format!("Gagal membuat file tujuan: {}", e))?;

        let mut buf = vec![0u8; COPY_BUFFER_BYTES];
        let mut total_written = 0u64;
        let mut source_hash: u64 = 0xcbf29ce484222325;

        loop {
            let n = src_file
                .read(&mut buf)
                .map_err(|e| format!("Gagal membaca file sumber: {}", e))?;
            if n == 0 {
                break;
            }
            source_hash = compute_stream_fnv1a_step(source_hash, &buf[..n]);
            dst_file
                .write_all(&buf[..n])
                .map_err(|e| format!("Gagal menulis file tujuan: {}", e))?;
            total_written += n as u64;
        }

        dst_file
            .sync_all()
            .map_err(|e| format!("Gagal menyimpan data salinan ke disk: {}", e))?;
        drop(dst_file);

        if total_written != expected_size {
            return Err(format!(
                "Ukuran baca tidak sesuai (diharapkan {} byte, terbaca {} byte)",
                expected_size, total_written
            ));
        }

        verify_file_checksum(&tmp_dest, source_hash, expected_size)?;

        fs::rename(&tmp_dest, &final_dest)
            .map_err(|e| format!("Gagal menyelesaikan penamaan file di folder tujuan: {}", e))?;

        Ok(total_written)
    })();

    match copy_result {
        Ok(bytes_copied) => {
            reserved_names.insert(final_name_lower);
            LightroomFileTransferResult {
                source_path: src_str,
                file_name,
                destination_path: Some(final_dest.to_string_lossy().into_owned()),
                status: "copied".into(),
                bytes_copied,
                error: None,
            }
        }
        Err(err) => {
            let _ = fs::remove_file(&tmp_dest);
            LightroomFileTransferResult {
                source_path: src_str,
                file_name,
                destination_path: None,
                status: "failed".into(),
                bytes_copied: 0,
                error: Some(err),
            }
        }
    }
}

pub fn transfer_files_core<F>(
    watched_folder: &Path,
    source_paths: &[String],
    duplicate_strategy: &str,
    on_progress: F,
) -> Result<LightroomTransferReport, String>
where
    F: FnMut(LightroomTransferProgress),
{
    transfer_files_with_note(
        watched_folder,
        source_paths,
        duplicate_strategy,
        "Original files were copied safely to the Lightroom watched folder. Adobe Lightroom Classic will automatically move and import them when Auto Import is enabled.",
        on_progress,
    )
}

pub fn transfer_files_with_note<F>(
    target_folder: &Path,
    source_paths: &[String],
    duplicate_strategy: &str,
    completion_note: &str,
    mut on_progress: F,
) -> Result<LightroomTransferReport, String>
where
    F: FnMut(LightroomTransferProgress),
{
    if target_folder.as_os_str().is_empty() || !target_folder.is_dir() {
        return Err(format!(
            "Destination folder is missing or invalid: {}",
            target_folder.display()
        ));
    }

    if !check_directory_writable(target_folder) {
        return Err(format!(
            "Destination folder is not writable: {}",
            target_folder.display()
        ));
    }

    let strategy = if duplicate_strategy == "rename" {
        "rename"
    } else {
        "skip"
    };

    let total = source_paths.len();
    let mut reserved_names = HashSet::new();
    let mut results = Vec::with_capacity(total);
    let mut copied_count = 0usize;
    let mut skipped_count = 0usize;
    let mut failed_count = 0usize;

    for (idx, raw_path) in source_paths.iter().enumerate() {
        let src_path = Path::new(raw_path);
        let res = safe_copy_original_file(src_path, target_folder, strategy, &mut reserved_names);
        match res.status.as_str() {
            "copied" => copied_count += 1,
            "skipped_duplicate" => skipped_count += 1,
            _ => failed_count += 1,
        }

        let current_file = res.file_name.clone();
        results.push(res);

        on_progress(LightroomTransferProgress {
            processed: idx + 1,
            total,
            current_file,
            copied_count,
            skipped_count,
            failed_count,
        });
    }

    let summary_status = if failed_count > 0 {
        "Transfer partially failed".to_string()
    } else {
        "Transfer completed".to_string()
    };

    Ok(LightroomTransferReport {
        summary_status,
        watched_folder: target_folder.to_string_lossy().into_owned(),
        total_requested: total,
        copied_count,
        skipped_count,
        failed_count,
        import_note: completion_note.to_string(),
        results,
    })
}

#[tauri::command]
pub fn get_lightroom_config(app: AppHandle) -> Result<LightroomConfig, String> {
    let path = config_file_path(&app)?;
    Ok(load_config_from_path(&path))
}

#[tauri::command]
pub fn save_lightroom_config(
    app: AppHandle,
    config: LightroomConfig,
) -> Result<LightroomConfig, String> {
    let path = config_file_path(&app)?;
    save_config_to_path(&path, config)
}

#[tauri::command]
pub async fn test_lightroom_connection(
    config: LightroomConfig,
) -> Result<LightroomConnectionReport, String> {
    tauri::async_runtime::spawn_blocking(move || evaluate_connection(&config))
        .await
        .map_err(|e| format!("Failed to test Lightroom connection: {}", e))
}

#[tauri::command]
pub async fn send_to_lightroom(
    app: AppHandle,
    watched_folder: String,
    source_paths: Vec<String>,
    duplicate_strategy: Option<String>,
) -> Result<LightroomTransferReport, String> {
    let folder = PathBuf::from(watched_folder.trim());
    let strategy = duplicate_strategy.unwrap_or_else(|| "skip".into());

    tauri::async_runtime::spawn_blocking(move || {
        transfer_files_core(&folder, &source_paths, &strategy, |progress| {
            let _ = app.emit("lightroom-transfer-progress", progress);
        })
    })
    .await
    .map_err(|e| format!("Background Lightroom transfer worker failed: {}", e))?
}

#[tauri::command]
pub async fn export_photos_to_folder(
    app: AppHandle,
    destination_folder: String,
    source_paths: Vec<String>,
    duplicate_strategy: Option<String>,
) -> Result<LightroomTransferReport, String> {
    let folder = PathBuf::from(destination_folder.trim());
    let strategy = duplicate_strategy.unwrap_or_else(|| "skip".into());

    tauri::async_runtime::spawn_blocking(move || {
        transfer_files_with_note(
            &folder,
            &source_paths,
            &strategy,
            "Original photographs were copied intact with verified byte sizes to the destination folder.",
            |progress| {
                let _ = app.emit("export-transfer-progress", progress);
            },
        )
    })
    .await
    .map_err(|e| format!("Background photo export worker failed: {}", e))?
}

#[tauri::command]
pub fn open_folder_in_explorer(folder_path: String) -> Result<(), String> {
    let trimmed = folder_path.trim();
    let path = Path::new(trimmed);
    if trimmed.is_empty() || !path.is_dir() {
        return Err(format!("Folder does not exist: {}", trimmed));
    }

    #[cfg(target_os = "windows")]
    {
        let normalized = trimmed.strip_prefix(r"\\?\").unwrap_or(trimmed);
        std::process::Command::new("explorer")
            .arg(normalized)
            .spawn()
            .map_err(|e| format!("Failed to open Windows Explorer: {}", e))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Failed to open Finder: {}", e))?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Failed to open file manager: {}", e))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "photoselect_lr_test_{}_{}",
            name,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_send_original_jpeg_and_cr2_files_intact() {
        let src = make_temp_dir("src_mixed");
        let watched = make_temp_dir("watched_mixed");

        let jpg_bytes = b"\xFF\xD8\xFF\xE0FAKE_JPEG_DATA_1234567890";
        let cr2_bytes = b"II*\x00\x10\x00\x00\x00CR\x02\x00FAKE_CANON_CR2_RAW_PAYLOAD";

        let jpg_path = src.join("IMG_0001.JPG");
        let cr2_path = src.join("IMG_0002.CR2");
        fs::write(&jpg_path, jpg_bytes).unwrap();
        fs::write(&cr2_path, cr2_bytes).unwrap();

        let paths = vec![
            jpg_path.to_string_lossy().into_owned(),
            cr2_path.to_string_lossy().into_owned(),
        ];

        let report = transfer_files_core(&watched, &paths, "skip", |_| {}).unwrap();
        assert_eq!(report.summary_status, "Transfer completed");
        assert_eq!(report.copied_count, 2);
        assert_eq!(report.skipped_count, 0);
        assert_eq!(report.failed_count, 0);

        // Original files still exist untouched
        assert_eq!(fs::read(&jpg_path).unwrap(), jpg_bytes);
        assert_eq!(fs::read(&cr2_path).unwrap(), cr2_bytes);

        // Copied files retain exact filenames, extensions, and binary bytes
        assert_eq!(fs::read(watched.join("IMG_0001.JPG")).unwrap(), jpg_bytes);
        assert_eq!(fs::read(watched.join("IMG_0002.CR2")).unwrap(), cr2_bytes);

        let _ = fs::remove_dir_all(src);
        let _ = fs::remove_dir_all(watched);
    }

    #[test]
    fn test_duplicate_skip_and_rename_strategies() {
        let src1 = make_temp_dir("dup_src1");
        let src2 = make_temp_dir("dup_src2");
        let watched = make_temp_dir("dup_watched");

        let existing_bytes = b"ORIGINAL_EXISTING_FILE";
        let new_bytes = b"NEW_CONFLICTING_FILE";

        fs::write(watched.join("IMG_001.CR2"), existing_bytes).unwrap();
        let src_file = src1.join("IMG_001.CR2");
        fs::write(&src_file, new_bytes).unwrap();

        // Skip strategy must never overwrite
        let skip_report = transfer_files_core(
            &watched,
            &[src_file.to_string_lossy().into_owned()],
            "skip",
            |_| {},
        )
        .unwrap();
        assert_eq!(skip_report.copied_count, 0);
        assert_eq!(skip_report.skipped_count, 1);
        assert_eq!(fs::read(watched.join("IMG_001.CR2")).unwrap(), existing_bytes);

        // Rename strategy writes unique name without overwriting existing file
        let src_file2 = src2.join("IMG_001.CR2");
        fs::write(&src_file2, new_bytes).unwrap();
        let rename_report = transfer_files_core(
            &watched,
            &[src_file2.to_string_lossy().into_owned()],
            "rename",
            |_| {},
        )
        .unwrap();
        assert_eq!(rename_report.copied_count, 1);
        assert_eq!(fs::read(watched.join("IMG_001.CR2")).unwrap(), existing_bytes);
        assert_eq!(fs::read(watched.join("IMG_001_1.CR2")).unwrap(), new_bytes);

        let _ = fs::remove_dir_all(src1);
        let _ = fs::remove_dir_all(src2);
        let _ = fs::remove_dir_all(watched);
    }

    #[test]
    fn test_missing_watched_folder_and_partial_source_failure() {
        let missing_watched = PathBuf::from("non_existent_lr_watched_99999");
        let err = transfer_files_core(&missing_watched, &[], "skip", |_| {});
        assert!(err.is_err());

        let src = make_temp_dir("partial_src");
        let watched = make_temp_dir("partial_watched");
        let valid_file = src.join("valid photo (1).jpg");
        fs::write(&valid_file, b"VALID_BYTES").unwrap();

        let report = transfer_files_core(
            &watched,
            &[
                src.join("does_not_exist.CR2").to_string_lossy().into_owned(),
                valid_file.to_string_lossy().into_owned(),
            ],
            "skip",
            |_| {},
        )
        .unwrap();

        assert_eq!(report.summary_status, "Transfer partially failed");
        assert_eq!(report.failed_count, 1);
        assert_eq!(report.copied_count, 1);
        assert!(watched.join("valid photo (1).jpg").is_file());

        let _ = fs::remove_dir_all(src);
        let _ = fs::remove_dir_all(watched);
    }

    #[test]
    fn test_config_persistence_and_same_folder_validation() {
        let dir = make_temp_dir("cfg_test");
        let watched = dir.join("Watched");
        let dest = dir.join("CatalogPhotos");
        fs::create_dir_all(&watched).unwrap();
        fs::create_dir_all(&dest).unwrap();

        let cfg_path = dir.join("lightroom-config.json");

        // Reject identical watched and destination folders
        let bad_cfg = LightroomConfig {
            enabled: true,
            watched_folder: watched.to_string_lossy().into_owned(),
            destination_folder: watched.to_string_lossy().into_owned(),
            duplicate_strategy: "skip".into(),
        };
        assert!(save_config_to_path(&cfg_path, bad_cfg).is_err());

        let good_cfg = LightroomConfig {
            enabled: true,
            watched_folder: watched.to_string_lossy().into_owned(),
            destination_folder: dest.to_string_lossy().into_owned(),
            duplicate_strategy: "skip".into(),
        };
        save_config_to_path(&cfg_path, good_cfg.clone()).unwrap();
        let loaded = load_config_from_path(&cfg_path);
        assert!(loaded.enabled);
        assert_eq!(loaded.watched_folder, good_cfg.watched_folder);
        assert_eq!(loaded.destination_folder, good_cfg.destination_folder);

        let _ = fs::remove_dir_all(dir);
    }
}
