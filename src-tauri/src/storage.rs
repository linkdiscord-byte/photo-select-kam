use crate::analysis::QualityThresholds;
use crate::commands::PhotoItem;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const STORAGE_CONFIG_FILE: &str = "storage-config.json";
const ACTIVE_SESSION_FILE: &str = "active-session.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageDriveInfo {
    pub drive_letter: String,
    pub label: String,
    pub drive_type: String,       // "removable" | "fixed" | "network" | "other"
    pub drive_type_label: String, // User-friendly label
    pub free_bytes: u64,
    pub total_bytes: u64,
    pub is_ready: bool,
    pub is_system_drive: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceStorageConfig {
    pub custom_working_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceStorageInfo {
    pub custom_working_dir: Option<String>,
    pub effective_working_dir: String,
    pub is_custom: bool,
    pub thumbnails_dir: String,
    pub previews_dir: String,
    pub cache_dir: String,
    pub temp_dir: String,
    pub sessions_dir: String,
    pub free_bytes: Option<u64>,
    pub total_bytes: Option<u64>,
    pub writable: bool,
    pub drive_label: String,
}

#[derive(Debug, Clone)]
pub struct ResolvedWorkspaceDirs {
    pub root_dir: PathBuf,
    pub thumbnails_dir: PathBuf,
    pub previews_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub temp_dir: PathBuf,
    pub sessions_dir: PathBuf,
    pub is_custom: bool,
}

impl ResolvedWorkspaceDirs {
    pub fn from_root(root: PathBuf, is_custom: bool) -> Self {
        Self {
            thumbnails_dir: root.join("thumbnails"),
            previews_dir: root.join("previews"),
            cache_dir: root.join("cache"),
            temp_dir: root.join("temp"),
            sessions_dir: root.join("sessions"),
            root_dir: root,
            is_custom,
        }
    }

    pub fn ensure_all_exist(&self) -> Result<(), String> {
        for dir in [
            &self.root_dir,
            &self.thumbnails_dir,
            &self.previews_dir,
            &self.cache_dir,
            &self.temp_dir,
            &self.sessions_dir,
        ] {
            fs::create_dir_all(dir)
                .map_err(|e| format!("Gagal membuat direktori kerja '{}': {}", dir.display(), e))?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderStorageInfo {
    pub path: String,
    pub exists: bool,
    pub writable: bool,
    pub drive_root: String,
    pub drive_type: String,
    pub free_bytes: Option<u64>,
    pub total_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedSessionState {
    pub session_id: String,
    pub source_mode: String, // "folder" | "files"
    pub source_folder: Option<String>,
    pub source_drive_root: Option<String>,
    pub source_drive_type: String,
    pub all_source_paths: Vec<String>,
    pub completed_photos: Vec<PhotoItem>,
    pub remaining_paths: Vec<String>,
    pub status: String, // "in_progress" | "paused_drive_disconnected" | "cancelled" | "completed"
    pub disconnected_drive: Option<String>,
    pub thresholds: QualityThresholds,
    pub updated_at_secs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanSessionResult {
    pub photos: Vec<PhotoItem>,
    pub status: String, // "completed" | "cancelled" | "paused_drive_disconnected"
    pub total_files: usize,
    pub processed_files: usize,
    pub remaining_files: usize,
    pub disconnected_drive: Option<String>,
    pub session_id: String,
    pub can_resume: bool,
}

pub fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn clean_display_path(path: &Path) -> String {
    let raw = path.to_string_lossy().into_owned();
    if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", stripped)
    } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        raw
    }
}

pub fn extract_drive_root(path: &Path) -> Option<String> {
    let cleaned = clean_display_path(path);
    let bytes = cleaned.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let drive_char = (bytes[0] as char).to_ascii_uppercase();
        return Some(format!("{}:\\", drive_char));
    }
    if cleaned.starts_with(r"\\") {
        let parts: Vec<&str> = cleaned.trim_start_matches('\\').split('\\').collect();
        if parts.len() >= 2 && !parts[0].is_empty() && !parts[1].is_empty() {
            return Some(format!(r"\\{}\{}", parts[0], parts[1]));
        }
    }
    if cleaned.starts_with('/') {
        return Some("/".into());
    }
    None
}

pub fn check_directory_writable(dir: &Path) -> bool {
    if !dir.is_dir() {
        return false;
    }
    let probe = dir.join(format!(
        ".photoselect_write_probe_{}_{}.tmp",
        std::process::id(),
        now_unix_secs()
    ));
    match OpenOptions::new().write(true).create_new(true).open(&probe) {
        Ok(mut f) => {
            let ok = f.write_all(b"ok").is_ok();
            drop(f);
            let _ = fs::remove_file(&probe);
            ok
        }
        Err(_) => false,
    }
}

pub fn is_source_accessible(source_folder: Option<&Path>, sample_paths: &[PathBuf]) -> bool {
    if let Some(folder) = source_folder {
        if !folder.exists() || !folder.is_dir() {
            return false;
        }
        if let Some(root) = extract_drive_root(folder) {
            if !Path::new(&root).exists() {
                return false;
            }
        }
        return true;
    }

    for p in sample_paths.iter().take(3) {
        if let Some(root) = extract_drive_root(p) {
            if !Path::new(&root).exists() {
                return false;
            }
        }
        if let Some(parent) = p.parent() {
            if !parent.as_os_str().is_empty() && !parent.exists() {
                return false;
            }
        }
    }
    true
}

#[cfg(target_os = "windows")]
mod win_drives {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetLogicalDriveStringsW(nBufferLength: u32, lpBuffer: *mut u16) -> u32;
        fn GetDriveTypeW(lpRootPathName: *const u16) -> u32;
        fn GetVolumeInformationW(
            lpRootPathName: *const u16,
            lpVolumeNameBuffer: *mut u16,
            nVolumeNameSize: u32,
            lpVolumeSerialNumber: *mut u32,
            lpMaximumComponentLength: *mut u32,
            lpFileSystemFlags: *mut u32,
            lpFileSystemNameBuffer: *mut u16,
            nFileSystemNameSize: u32,
        ) -> i32;
        fn GetDiskFreeSpaceExW(
            lpDirectoryName: *const u16,
            lpFreeBytesAvailableToCaller: *mut u64,
            lpTotalNumberOfBytes: *mut u64,
            lpTotalNumberOfFreeBytes: *mut u64,
        ) -> i32;
    }

    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_FIXED: u32 = 3;
    const DRIVE_REMOTE: u32 = 4;

    fn to_wide_null(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    pub fn query_drive_type(root: &str) -> (&'static str, &'static str) {
        let wide = to_wide_null(root);
        let dtype = unsafe { GetDriveTypeW(wide.as_ptr()) };
        match dtype {
            DRIVE_REMOVABLE => ("removable", "SD Card / USB Drive"),
            DRIVE_FIXED => ("fixed", "Local Disk / SSD / HDD"),
            DRIVE_REMOTE => ("network", "Network Drive"),
            _ => ("other", "External / Optical Drive"),
        }
    }

    pub fn query_volume_space_and_label(root: &str) -> (String, u64, u64, bool) {
        let wide_root = to_wide_null(root);
        let mut vol_name = [0u16; 260];
        let mut fs_name = [0u16; 64];

        let vol_ok = unsafe {
            GetVolumeInformationW(
                wide_root.as_ptr(),
                vol_name.as_mut_ptr(),
                vol_name.len() as u32,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                fs_name.as_mut_ptr(),
                fs_name.len() as u32,
            )
        } != 0;

        let label = if vol_ok {
            let len = vol_name.iter().position(|&c| c == 0).unwrap_or(vol_name.len());
            String::from_utf16_lossy(&vol_name[..len]).trim().to_string()
        } else {
            String::new()
        };

        let mut free_avail = 0u64;
        let mut total_bytes = 0u64;
        let mut total_free = 0u64;
        let space_ok = unsafe {
            GetDiskFreeSpaceExW(
                wide_root.as_ptr(),
                &mut free_avail,
                &mut total_bytes,
                &mut total_free,
            )
        } != 0;

        let is_ready = (vol_ok || space_ok) && Path::new(root).exists();
        (label, if space_ok { free_avail } else { 0 }, if space_ok { total_bytes } else { 0 }, is_ready)
    }

    pub fn list_drives() -> Vec<StorageDriveInfo> {
        let mut buf = vec![0u16; 512];
        let len = unsafe { GetLogicalDriveStringsW(buf.len() as u32, buf.as_mut_ptr()) } as usize;
        if len == 0 || len > buf.len() {
            return Vec::new();
        }

        let mut drives = Vec::new();
        let mut start = 0usize;
        while start < len {
            let end = buf[start..len]
                .iter()
                .position(|&c| c == 0)
                .map(|p| start + p)
                .unwrap_or(len);
            if end == start {
                break;
            }
            let root = String::from_utf16_lossy(&buf[start..end]);
            start = end + 1;

            let (drive_type, drive_type_label) = query_drive_type(&root);
            let (raw_label, free_bytes, total_bytes, is_ready) = query_volume_space_and_label(&root);
            let is_system_drive = root.eq_ignore_ascii_case("C:\\");

            if !is_ready {
                continue;
            }

            let display_label = if raw_label.is_empty() {
                if drive_type == "removable" {
                    "Removable Media".to_string()
                } else {
                    "Local Volume".to_string()
                }
            } else {
                raw_label
            };

            drives.push(StorageDriveInfo {
                drive_letter: root,
                label: display_label,
                drive_type: drive_type.to_string(),
                drive_type_label: drive_type_label.to_string(),
                free_bytes,
                total_bytes,
                is_ready,
                is_system_drive,
            });
        }

        drives
    }
}

#[cfg(not(target_os = "windows"))]
mod win_drives {
    use super::*;

    pub fn query_drive_type(_root: &str) -> (&'static str, &'static str) {
        ("fixed", "Local Filesystem")
    }

    pub fn query_volume_space_and_label(root: &str) -> (String, u64, u64, bool) {
        let ready = Path::new(root).exists();
        ("Filesystem".to_string(), 0, 0, ready)
    }

    pub fn list_drives() -> Vec<StorageDriveInfo> {
        vec![StorageDriveInfo {
            drive_letter: "/".to_string(),
            label: "Root Filesystem".to_string(),
            drive_type: "fixed".to_string(),
            drive_type_label: "Local Filesystem".to_string(),
            free_bytes: 0,
            total_bytes: 0,
            is_ready: true,
            is_system_drive: true,
        }]
    }
}

pub fn query_path_drive_info(path: &Path) -> (String, String, Option<u64>, Option<u64>) {
    let root = extract_drive_root(path).unwrap_or_else(|| clean_display_path(path));
    let (dtype, _) = win_drives::query_drive_type(&root);
    let (_, free_b, total_b, ready) = win_drives::query_volume_space_and_label(&root);
    let free = if ready && total_b > 0 { Some(free_b) } else { None };
    let total = if ready && total_b > 0 { Some(total_b) } else { None };
    (root, dtype.to_string(), free, total)
}

fn storage_config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Gagal menentukan folder konfigurasi aplikasi: {}", e))?;
    Ok(dir.join(STORAGE_CONFIG_FILE))
}

pub fn load_storage_config_from_path(path: &Path) -> WorkspaceStorageConfig {
    if !path.is_file() {
        return WorkspaceStorageConfig::default();
    }
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<WorkspaceStorageConfig>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_storage_config_to_path(
    path: &Path,
    cfg: &WorkspaceStorageConfig,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Gagal membuat folder konfigurasi: {}", e))?;
    }
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("Gagal serialisasi konfigurasi penyimpanan: {}", e))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json)
        .map_err(|e| format!("Gagal menulis konfigurasi penyimpanan: {}", e))?;
    fs::rename(&tmp, path)
        .map_err(|e| format!("Gagal menyimpan konfigurasi penyimpanan: {}", e))?;
    Ok(())
}

pub fn resolve_workspace_dirs(app: &AppHandle) -> Result<ResolvedWorkspaceDirs, String> {
    let cfg_path = storage_config_path(app)?;
    let cfg = load_storage_config_from_path(&cfg_path);

    if let Some(custom_raw) = cfg.custom_working_dir {
        let trimmed = custom_raw.trim();
        if !trimmed.is_empty() {
            let custom_path = PathBuf::from(trimmed);
            if custom_path.exists() || custom_path.parent().is_some_and(|p| p.exists()) {
                let resolved = ResolvedWorkspaceDirs::from_root(custom_path, true);
                if resolved.ensure_all_exist().is_ok() && check_directory_writable(&resolved.root_dir) {
                    return Ok(resolved);
                }
            }
        }
    }

    let default_root = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Gagal menentukan direktori cache aplikasi: {}", e))?;
    let resolved = ResolvedWorkspaceDirs::from_root(default_root, false);
    resolved.ensure_all_exist()?;
    Ok(resolved)
}

fn build_workspace_info(
    custom_working_dir: Option<String>,
    dirs: &ResolvedWorkspaceDirs,
) -> WorkspaceStorageInfo {
    let (drive_root, _, free_bytes, total_bytes) = query_path_drive_info(&dirs.root_dir);
    let writable = check_directory_writable(&dirs.root_dir);
    WorkspaceStorageInfo {
        custom_working_dir,
        effective_working_dir: clean_display_path(&dirs.root_dir),
        is_custom: dirs.is_custom,
        thumbnails_dir: clean_display_path(&dirs.thumbnails_dir),
        previews_dir: clean_display_path(&dirs.previews_dir),
        cache_dir: clean_display_path(&dirs.cache_dir),
        temp_dir: clean_display_path(&dirs.temp_dir),
        sessions_dir: clean_display_path(&dirs.sessions_dir),
        free_bytes,
        total_bytes,
        writable,
        drive_label: drive_root,
    }
}

pub fn save_session_state(
    sessions_dir: &Path,
    session: &PersistedSessionState,
) -> Result<(), String> {
    fs::create_dir_all(sessions_dir)
        .map_err(|e| format!("Gagal membuat folder sesi: {}", e))?;
    let dest = sessions_dir.join(ACTIVE_SESSION_FILE);
    let tmp = sessions_dir.join(format!("{}.tmp", ACTIVE_SESSION_FILE));
    let json = serde_json::to_string(session)
        .map_err(|e| format!("Gagal serialisasi progres sesi: {}", e))?;
    fs::write(&tmp, json).map_err(|e| format!("Gagal menulis progres sesi: {}", e))?;
    fs::rename(&tmp, &dest).map_err(|e| format!("Gagal menyimpan progres sesi: {}", e))?;
    Ok(())
}

pub fn load_session_state(sessions_dir: &Path) -> Option<PersistedSessionState> {
    let path = sessions_dir.join(ACTIVE_SESSION_FILE);
    if !path.is_file() {
        return None;
    }
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<PersistedSessionState>(&raw).ok())
}

pub fn clear_session_state(sessions_dir: &Path) {
    let path = sessions_dir.join(ACTIVE_SESSION_FILE);
    if path.is_file() {
        let _ = fs::remove_file(path);
    }
}

#[tauri::command]
pub fn list_storage_drives() -> Vec<StorageDriveInfo> {
    win_drives::list_drives()
}

#[tauri::command]
pub fn get_folder_storage_info(folder_path: String) -> Result<FolderStorageInfo, String> {
    let trimmed = folder_path.trim();
    if trimmed.is_empty() {
        return Err("Path folder kosong.".into());
    }
    let path = PathBuf::from(trimmed);
    let exists = path.is_dir();
    let writable = if exists { check_directory_writable(&path) } else { false };
    let (drive_root, drive_type, free_bytes, total_bytes) = query_path_drive_info(&path);

    Ok(FolderStorageInfo {
        path: clean_display_path(&path),
        exists,
        writable,
        drive_root,
        drive_type,
        free_bytes,
        total_bytes,
    })
}

#[tauri::command]
pub fn get_storage_config(app: AppHandle) -> Result<WorkspaceStorageInfo, String> {
    let cfg_path = storage_config_path(&app)?;
    let cfg = load_storage_config_from_path(&cfg_path);
    let dirs = resolve_workspace_dirs(&app)?;
    Ok(build_workspace_info(cfg.custom_working_dir, &dirs))
}

#[tauri::command]
pub fn set_working_directory(
    app: AppHandle,
    working_dir: String,
) -> Result<WorkspaceStorageInfo, String> {
    let trimmed = working_dir.trim();
    if trimmed.is_empty() {
        return Err("Lokasi penyimpanan kerja tidak boleh kosong.".into());
    }

    let root = PathBuf::from(trimmed);
    let dirs = ResolvedWorkspaceDirs::from_root(root.clone(), true);
    dirs.ensure_all_exist()?;

    if !check_directory_writable(&dirs.root_dir) {
        return Err(format!(
            "Folder '{}' tidak memiliki izin tulis. Pilih folder pada drive yang dapat ditulis.",
            clean_display_path(&dirs.root_dir)
        ));
    }

    let clean_custom = clean_display_path(&dirs.root_dir);
    let cfg = WorkspaceStorageConfig {
        custom_working_dir: Some(clean_custom.clone()),
    };
    let cfg_path = storage_config_path(&app)?;
    save_storage_config_to_path(&cfg_path, &cfg)?;

    Ok(build_workspace_info(Some(clean_custom), &dirs))
}

#[tauri::command]
pub fn reset_working_directory(app: AppHandle) -> Result<WorkspaceStorageInfo, String> {
    let cfg = WorkspaceStorageConfig {
        custom_working_dir: None,
    };
    let cfg_path = storage_config_path(&app)?;
    save_storage_config_to_path(&cfg_path, &cfg)?;
    let dirs = resolve_workspace_dirs(&app)?;
    Ok(build_workspace_info(None, &dirs))
}

#[tauri::command]
pub fn get_saved_session(app: AppHandle) -> Result<Option<PersistedSessionState>, String> {
    let dirs = resolve_workspace_dirs(&app)?;
    Ok(load_session_state(&dirs.sessions_dir))
}

#[tauri::command]
pub fn discard_saved_session(app: AppHandle) -> Result<(), String> {
    let dirs = resolve_workspace_dirs(&app)?;
    clear_session_state(&dirs.sessions_dir);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "photoselect_storage_test_{}_{}",
            name,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_extract_drive_root_windows_and_unc() {
        assert_eq!(
            extract_drive_root(Path::new(r"D:\PhotoSelect-Workspace\Shoot1")),
            Some("D:\\".to_string())
        );
        assert_eq!(
            extract_drive_root(Path::new(r"\\?\E:\DCIM\100CANON\IMG_001.CR2")),
            Some("E:\\".to_string())
        );
        assert_eq!(
            extract_drive_root(Path::new(r"f:\cards\session")),
            Some("F:\\".to_string())
        );
        assert_eq!(
            extract_drive_root(Path::new(r"\\NAS\Photos\Wedding")),
            Some(r"\\NAS\Photos".to_string())
        );
    }

    #[test]
    fn test_resolved_workspace_subdirectories_created() {
        let root = make_temp_dir("workspace_dirs");
        let custom = root.join("CustomWorkspace");
        let resolved = ResolvedWorkspaceDirs::from_root(custom.clone(), true);
        resolved.ensure_all_exist().unwrap();

        assert!(resolved.thumbnails_dir.is_dir());
        assert!(resolved.previews_dir.is_dir());
        assert!(resolved.cache_dir.is_dir());
        assert!(resolved.temp_dir.is_dir());
        assert!(resolved.sessions_dir.is_dir());
        assert!(check_directory_writable(&resolved.root_dir));

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn test_session_persistence_roundtrip() {
        let root = make_temp_dir("session_state");
        let sessions_dir = root.join("sessions");

        let state = PersistedSessionState {
            session_id: "sess-123".into(),
            source_mode: "folder".into(),
            source_folder: Some("E:\\DCIM\\100CANON".into()),
            source_drive_root: Some("E:\\".into()),
            source_drive_type: "removable".into(),
            all_source_paths: vec!["E:\\DCIM\\100CANON\\IMG_01.CR2".into()],
            completed_photos: vec![],
            remaining_paths: vec!["E:\\DCIM\\100CANON\\IMG_01.CR2".into()],
            status: "paused_drive_disconnected".into(),
            disconnected_drive: Some("E:\\".into()),
            thresholds: QualityThresholds::default(),
            updated_at_secs: 12345,
        };

        save_session_state(&sessions_dir, &state).unwrap();
        let loaded = load_session_state(&sessions_dir).unwrap();
        assert_eq!(loaded.session_id, "sess-123");
        assert_eq!(loaded.status, "paused_drive_disconnected");
        assert_eq!(loaded.remaining_paths.len(), 1);

        clear_session_state(&sessions_dir);
        assert!(load_session_state(&sessions_dir).is_none());

        let _ = fs::remove_dir_all(root);
    }
}
