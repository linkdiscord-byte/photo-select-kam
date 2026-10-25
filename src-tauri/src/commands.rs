use serde::{Serialize};
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoItem {
    pub id: String,
    pub file_name: String,
    pub path: String,
    pub file_size: u64,
}

#[tauri::command]
pub fn get_photos(folder_path: String) -> Result<Vec<PhotoItem>, String> {
    let path = Path::new(&folder_path);
    if !path.is_dir() { return Err("Invalid directory".into()); }

    let mut photos = Vec::new();
    let entries = std::fs::read_dir(path).map_err(|e| e.to_string())?;

    for entry in entries.filter_map(|e| e.ok()) {
        let path = entry.path();
        if path.is_file() {
            if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
                let lower_ext = ext.to_lowercase();
                if ["jpg", "jpeg", "png", "webp"].contains(&lower_ext.as_str()) {
                    let metadata = entry.metadata().ok();
                    photos.push(PhotoItem {
                        id: path.to_string_lossy().into_owned(),
                        file_name: entry.file_name().to_string_lossy().into_owned(),
                        path: path.to_string_lossy().into_owned(),
                        file_size: metadata.map(|m| m.len()).unwrap_or(0),
                    });
                }
            }
        }
    }
    photos.sort_by(|a, b| a.file_name.cmp(&b.file_name));
    Ok(photos)
}
