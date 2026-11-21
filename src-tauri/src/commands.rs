use crate::analysis::{
    analyze_decoded_image_with_gpu, hamming_distance_hex, QualityThresholds,
};
use crate::gpu_engine::GpuEngineState;
use crate::raw_cr2::{
    decode_cr2, decode_photo, is_cr2_extension, is_supported_photo_extension, DecodeStrategy,
};
use image::{imageops::FilterType, ImageFormat};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Emitter, Manager, State};

const THUMBNAIL_MAX_PX: u32 = 400;
const PREVIEW_MAX_PX: u32 = 2048;

pub struct ScanState {
    pub cancelled: Arc<AtomicBool>,
}

impl Default for ScanState {
    fn default() -> Self {
        Self {
            cancelled: Arc::new(AtomicBool::new(false)),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoItem {
    pub id: String,
    pub file_name: String,
    pub path: String,
    pub file_size: u64,
    pub format: String,
    pub is_raw: bool,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub thumbnail_path: Option<String>,
    pub sharpness_score: Option<f64>,
    pub brightness_score: Option<f64>,
    pub quality_score: Option<f64>,
    pub is_blurry: bool,
    pub exposure_status: String,
    pub selection_status: String,
    pub dhash: Option<String>,
    pub duplicate_group: Option<String>,
    pub decode_source: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgressPayload {
    pub processed: usize,
    pub total: usize,
    pub current_file: String,
    pub failed_count: usize,
    pub cancelled: bool,
}

#[derive(Debug, Clone)]
struct DiscoveredFile {
    path: PathBuf,
    file_name: String,
    file_size: u64,
    modified_secs: u64,
    format: String,
    is_raw: bool,
}

fn discover_photos(folder_path: &Path) -> Result<Vec<DiscoveredFile>, String> {
    if !folder_path.exists() {
        return Err(format!("Folder does not exist: {}", folder_path.display()));
    }
    if !folder_path.is_dir() {
        return Err(format!("Path is not a directory: {}", folder_path.display()));
    }

    let entries = fs::read_dir(folder_path)
        .map_err(|e| format!("Failed to read folder '{}': {}", folder_path.display(), e))?;

    let mut seen_paths = HashSet::new();
    let mut files = Vec::new();

    for entry_res in entries {
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => continue,
        };
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = match path.extension().and_then(|s| s.to_str()) {
            Some(e) if is_supported_photo_extension(e) => e.to_ascii_lowercase(),
            _ => continue,
        };

        let path_str = path.to_string_lossy().into_owned();
        if !seen_paths.insert(path_str) {
            continue;
        }

        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let modified_secs = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let is_raw = is_cr2_extension(&ext);
        let file_name = entry.file_name().to_string_lossy().into_owned();

        files.push(DiscoveredFile {
            path,
            file_name,
            file_size: meta.len(),
            modified_secs,
            format: ext,
            is_raw,
        });
    }

    files.sort_by(|a, b| {
        a.file_name
            .to_ascii_lowercase()
            .cmp(&b.file_name.to_ascii_lowercase())
            .then_with(|| a.file_name.cmp(&b.file_name))
    });

    Ok(files)
}

fn fnv1a_cache_key(path: &Path, file_size: u64, modified_secs: u64, suffix: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    let prime: u64 = 0x100000001b3;
    for b in path.to_string_lossy().as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(prime);
    }
    for b in file_size.to_le_bytes() {
        hash ^= b as u64;
        hash = hash.wrapping_mul(prime);
    }
    for b in modified_secs.to_le_bytes() {
        hash ^= b as u64;
        hash = hash.wrapping_mul(prime);
    }
    format!("{:016x}{}", hash, suffix)
}

fn save_thumbnail_jpeg(img: &image::DynamicImage, dest: &Path, max_dim: u32) -> Result<(), String> {
    let thumb = if img.width() > max_dim || img.height() > max_dim {
        img.resize(max_dim, max_dim, FilterType::Triangle)
    } else {
        img.clone()
    };

    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create thumbnail cache directory: {}", e))?;
    }

    let tmp_path = dest.with_extension("jpg.tmp");
    let rgb = thumb.to_rgb8();
    rgb.save_with_format(&tmp_path, ImageFormat::Jpeg)
        .map_err(|e| format!("Failed to encode cached JPEG: {}", e))?;
    fs::rename(&tmp_path, dest)
        .map_err(|e| format!("Failed to commit cached JPEG: {}", e))?;
    Ok(())
}

fn process_single_file(
    file: &DiscoveredFile,
    thumb_cache_dir: &Path,
    thresholds: &QualityThresholds,
    gpu_state: Option<&GpuEngineState>,
) -> PhotoItem {
    let path_str = file.path.to_string_lossy().into_owned();
    let cache_name = fnv1a_cache_key(&file.path, file.file_size, file.modified_secs, ".jpg");
    let thumb_path = thumb_cache_dir.join(cache_name);
    let has_cached_thumb = thumb_path.is_file()
        && fs::metadata(&thumb_path)
            .map(|m| m.len() > 0)
            .unwrap_or(false);

    let decoded_result = decode_photo(&file.path, DecodeStrategy::FastPreviewFirst);

    match decoded_result {
        Ok(decoded) => {
            let analysis = analyze_decoded_image_with_gpu(&decoded.image, thresholds, gpu_state);
            let final_thumb_path = if has_cached_thumb {
                Some(thumb_path.to_string_lossy().into_owned())
            } else {
                match save_thumbnail_jpeg(&decoded.image, &thumb_path, THUMBNAIL_MAX_PX) {
                    Ok(()) => Some(thumb_path.to_string_lossy().into_owned()),
                    Err(_) => None,
                }
            };

            PhotoItem {
                id: path_str.clone(),
                file_name: file.file_name.clone(),
                path: path_str,
                file_size: file.file_size,
                format: file.format.clone(),
                is_raw: file.is_raw,
                width: Some(decoded.original_width),
                height: Some(decoded.original_height),
                thumbnail_path: final_thumb_path,
                sharpness_score: Some(analysis.sharpness_score),
                brightness_score: Some(analysis.brightness_score),
                quality_score: Some(analysis.quality_score),
                is_blurry: analysis.is_blurry,
                exposure_status: analysis.exposure_status,
                selection_status: analysis.selection_status,
                dhash: Some(analysis.dhash),
                duplicate_group: None,
                decode_source: Some(decoded.decode_source),
                error: None,
            }
        }
        Err(err) => {
            // If decoding failed, do not crash or stop scanning other photos
            PhotoItem {
                id: path_str.clone(),
                file_name: file.file_name.clone(),
                path: path_str,
                file_size: file.file_size,
                format: file.format.clone(),
                is_raw: file.is_raw,
                width: None,
                height: None,
                thumbnail_path: None,
                sharpness_score: None,
                brightness_score: None,
                quality_score: None,
                is_blurry: false,
                exposure_status: "Unknown".into(),
                selection_status: "Review".into(),
                dhash: None,
                duplicate_group: None,
                decode_source: Some("Error".into()),
                error: Some(err),
            }
        }
    }
}

fn assign_duplicate_groups(photos: &mut [PhotoItem]) {
    let mut group_counter = 1usize;
    let len = photos.len();

    for i in 0..len {
        if photos[i].duplicate_group.is_some() {
            continue;
        }
        let hash_i = match &photos[i].dhash {
            Some(h) => h.clone(),
            None => continue,
        };

        let mut matches = Vec::new();
        for j in (i + 1)..len {
            if photos[j].duplicate_group.is_some() {
                continue;
            }
            if let Some(hash_j) = &photos[j].dhash {
                if let Some(dist) = hamming_distance_hex(&hash_i, hash_j) {
                    if dist <= 6 {
                        matches.push(j);
                    }
                }
            }
        }

        if !matches.is_empty() {
            let group_id = format!("group-{}", group_counter);
            group_counter += 1;
            photos[i].duplicate_group = Some(group_id.clone());
            for j in matches {
                photos[j].duplicate_group = Some(group_id.clone());
            }
        }
    }
}

pub fn scan_folder_core_with_gpu<F>(
    folder_path: &Path,
    thumb_cache_dir: &Path,
    thresholds: &QualityThresholds,
    cancelled: &Arc<AtomicBool>,
    gpu_state: Option<&GpuEngineState>,
    mut on_progress: F,
) -> Result<Vec<PhotoItem>, String>
where
    F: FnMut(ScanProgressPayload) + Send,
{
    cancelled.store(false, Ordering::SeqCst);
    let files = discover_photos(folder_path)?;
    let total = files.len();

    if total == 0 {
        on_progress(ScanProgressPayload {
            processed: 0,
            total: 0,
            current_file: String::new(),
            failed_count: 0,
            cancelled: false,
        });
        return Ok(Vec::new());
    }

    fs::create_dir_all(thumb_cache_dir)
        .map_err(|e| format!("Failed to initialize thumbnail cache: {}", e))?;

    let threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 4))
        .unwrap_or(2);
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .build()
        .map_err(|e| format!("Failed to create worker pool: {}", e))?;

    let processed_count = AtomicUsize::new(0);
    let failed_count = AtomicUsize::new(0);
    let mut results = Vec::with_capacity(total);

    // Process in bounded batches so RAM remains low across thousands of RAW files
    for chunk in files.chunks(16) {
        if cancelled.load(Ordering::SeqCst) {
            on_progress(ScanProgressPayload {
                processed: processed_count.load(Ordering::SeqCst),
                total,
                current_file: "Cancelled".into(),
                failed_count: failed_count.load(Ordering::SeqCst),
                cancelled: true,
            });
            break;
        }

        let batch_items: Vec<PhotoItem> = pool.install(|| {
            chunk
                .par_iter()
                .filter_map(|file| {
                    if cancelled.load(Ordering::SeqCst) {
                        return None;
                    }
                    let item = process_single_file(file, thumb_cache_dir, thresholds, gpu_state);
                    if item.error.is_some() {
                        failed_count.fetch_add(1, Ordering::SeqCst);
                    }
                    processed_count.fetch_add(1, Ordering::SeqCst);
                    Some(item)
                })
                .collect()
        });

        let last_name = batch_items
            .last()
            .map(|p| p.file_name.clone())
            .unwrap_or_default();

        results.extend(batch_items);

        on_progress(ScanProgressPayload {
            processed: processed_count.load(Ordering::SeqCst),
            total,
            current_file: last_name,
            failed_count: failed_count.load(Ordering::SeqCst),
            cancelled: cancelled.load(Ordering::SeqCst),
        });
    }

    assign_duplicate_groups(&mut results);
    Ok(results)
}

pub fn scan_folder_core<F>(
    folder_path: &Path,
    thumb_cache_dir: &Path,
    thresholds: &QualityThresholds,
    cancelled: &Arc<AtomicBool>,
    on_progress: F,
) -> Result<Vec<PhotoItem>, String>
where
    F: FnMut(ScanProgressPayload) + Send,
{
    scan_folder_core_with_gpu(
        folder_path,
        thumb_cache_dir,
        thresholds,
        cancelled,
        None,
        on_progress,
    )
}

#[tauri::command]
pub async fn scan_and_analyze_folder(
    app: AppHandle,
    state: State<'_, ScanState>,
    gpu_state: State<'_, GpuEngineState>,
    folder_path: String,
    thresholds: Option<QualityThresholds>,
) -> Result<Vec<PhotoItem>, String> {
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Failed to resolve app cache directory: {}", e))?
        .join("thumbnails");

    let cancelled = state.cancelled.clone();
    let gpu = gpu_state.inner().clone();
    let cfg = thresholds.unwrap_or_default();
    let folder = PathBuf::from(folder_path);

    tauri::async_runtime::spawn_blocking(move || {
        scan_folder_core_with_gpu(&folder, &cache_dir, &cfg, &cancelled, Some(&gpu), |progress| {
            let _ = app.emit("scan-progress", progress);
        })
    })
    .await
    .map_err(|e| format!("Background scan worker failed: {}", e))?
}

#[tauri::command]
pub async fn get_photos(
    app: AppHandle,
    state: State<'_, ScanState>,
    gpu_state: State<'_, GpuEngineState>,
    folder_path: String,
) -> Result<Vec<PhotoItem>, String> {
    scan_and_analyze_folder(app, state, gpu_state, folder_path, None).await
}

#[tauri::command]
pub fn cancel_scan(state: State<'_, ScanState>) -> Result<(), String> {
    state.cancelled.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn get_photo_preview(
    app: AppHandle,
    path: String,
    full_raw: Option<bool>,
) -> Result<String, String> {
    let src_path = PathBuf::from(&path);
    if !src_path.is_file() {
        return Err("Photo file no longer exists on disk".into());
    }

    let ext = src_path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    // Standard browser-renderable formats can be displayed directly via convertFileSrc
    if !is_cr2_extension(&ext) && ext != "tif" && ext != "tiff" {
        return Ok(path);
    }

    let preview_cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Failed to resolve app cache directory: {}", e))?
        .join("previews");

    let use_full_raw = full_raw.unwrap_or(false);

    tauri::async_runtime::spawn_blocking(move || {
        let meta = fs::metadata(&src_path)
            .map_err(|e| format!("Cannot read photo metadata: {}", e))?;
        let modified_secs = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let mode_suffix = if use_full_raw { "_raw.jpg" } else { "_prev.jpg" };
        let cache_name = fnv1a_cache_key(&src_path, meta.len(), modified_secs, mode_suffix);
        let dest = preview_cache_dir.join(cache_name);

        if dest.is_file() && fs::metadata(&dest).map(|m| m.len() > 0).unwrap_or(false) {
            return Ok(dest.to_string_lossy().into_owned());
        }

        let strategy = if use_full_raw {
            DecodeStrategy::FullRawPreferred
        } else {
            DecodeStrategy::FastPreviewFirst
        };

        let decoded = if is_cr2_extension(&ext) {
            decode_cr2(&src_path, strategy)?
        } else {
            decode_photo(&src_path, strategy)?
        };

        save_thumbnail_jpeg(&decoded.image, &dest, PREVIEW_MAX_PX)?;
        Ok(dest.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("Preview generation worker failed: {}", e))?
}

#[tauri::command]
pub fn clear_thumbnail_cache(app: AppHandle) -> Result<u64, String> {
    let base_cache = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Failed to resolve app cache directory: {}", e))?;

    let mut removed = 0u64;
    for sub in ["thumbnails", "previews"] {
        let dir = base_cache.join(sub);
        if dir.is_dir() {
            if let Ok(entries) = fs::read_dir(&dir) {
                for entry in entries.filter_map(|e| e.ok()) {
                    if entry.path().is_file() && fs::remove_file(entry.path()).is_ok() {
                        removed += 1;
                    }
                }
            }
        }
    }
    Ok(removed)
}

pub fn escape_csv_field(value: &str) -> String {
    if value.contains(',') || value.contains('"') || value.contains('\n') || value.contains('\r') {
        let escaped = value.replace('"', "\"\"");
        format!("\"{}\"", escaped)
    } else {
        value.to_string()
    }
}

pub fn format_csv_report(photos: &[PhotoItem]) -> String {
    let mut out = String::from(
        "fileName,path,format,fileSize,width,height,sharpnessScore,brightnessScore,qualityScore,isBlurry,exposureStatus,selectionStatus,decodeSource,error\n",
    );

    for p in photos {
        let row = [
            escape_csv_field(&p.file_name),
            escape_csv_field(&p.path),
            escape_csv_field(&p.format),
            p.file_size.to_string(),
            p.width.map(|v| v.to_string()).unwrap_or_default(),
            p.height.map(|v| v.to_string()).unwrap_or_default(),
            p.sharpness_score.map(|v| format!("{:.1}", v)).unwrap_or_default(),
            p.brightness_score.map(|v| format!("{:.1}", v)).unwrap_or_default(),
            p.quality_score.map(|v| format!("{:.1}", v)).unwrap_or_default(),
            p.is_blurry.to_string(),
            escape_csv_field(&p.exposure_status),
            escape_csv_field(&p.selection_status),
            escape_csv_field(p.decode_source.as_deref().unwrap_or("")),
            escape_csv_field(p.error.as_deref().unwrap_or("")),
        ]
        .join(",");
        out.push_str(&row);
        out.push('\n');
    }

    out
}

#[tauri::command]
pub fn export_cull_csv(
    target_path: String,
    photos: Vec<PhotoItem>,
    overwrite: Option<bool>,
) -> Result<usize, String> {
    let dest = PathBuf::from(&target_path);
    if dest.exists() && !overwrite.unwrap_or(false) {
        return Err("Destination CSV file already exists".into());
    }

    let csv_content = format_csv_report(&photos);
    let mut file = File::create(&dest)
        .map_err(|e| format!("Failed to create CSV file '{}': {}", dest.display(), e))?;
    file.write_all(csv_content.as_bytes())
        .map_err(|e| format!("Failed to write CSV report: {}", e))?;

    Ok(photos.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgb};
    use std::io::Cursor;

    fn make_temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "photoselect_test_{}_{}",
            name,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn create_sharp_jpeg_bytes() -> Vec<u8> {
        let mut img: ImageBuffer<Rgb<u8>, Vec<u8>> = ImageBuffer::new(128, 128);
        for (x, y, pixel) in img.enumerate_pixels_mut() {
            // High-contrast checkerboard pattern -> high Laplacian variance (sharp)
            let v = if ((x / 4) + (y / 4)) % 2 == 0 { 235 } else { 25 };
            *pixel = Rgb([v, v, v]);
        }
        let mut buf = Vec::new();
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Jpeg)
            .unwrap();
        buf
    }

    fn create_blurry_dark_png_bytes() -> Vec<u8> {
        let img: ImageBuffer<Rgb<u8>, Vec<u8>> = ImageBuffer::from_pixel(128, 128, Rgb([12, 12, 12]));
        let mut buf = Vec::new();
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .unwrap();
        buf
    }

    /// Builds a minimal valid TIFF/CR2 little-endian container with IFD0 pointing to an embedded JPEG preview
    /// via StripOffsets (0x0111) + StripByteCounts (0x0117), matching Canon CR2 IFD0 layout.
    fn create_synthetic_cr2_with_embedded_jpeg(jpeg_bytes: &[u8]) -> Vec<u8> {
        let mut data = Vec::new();
        // TIFF header: "II", 42, IFD0 offset = 16
        data.extend_from_slice(b"II");
        data.extend_from_slice(&42u16.to_le_bytes());
        data.extend_from_slice(&16u32.to_le_bytes());
        // Canon CR2 signature at offset 8..16
        data.extend_from_slice(b"CR\x02\x00\x00\x00\x00\x00");

        // IFD0 starts at 16: 3 entries (16 + 2 + 3*12 + 4 = 58)
        let jpeg_offset = 58u32;
        let jpeg_len = jpeg_bytes.len() as u32;

        data.extend_from_slice(&3u16.to_le_bytes()); // entry count
        // Entry 1: Orientation (0x0112), SHORT (3), count 1, value 1
        data.extend_from_slice(&0x0112u16.to_le_bytes());
        data.extend_from_slice(&3u16.to_le_bytes());
        data.extend_from_slice(&1u32.to_le_bytes());
        data.extend_from_slice(&1u16.to_le_bytes());
        data.extend_from_slice(&0u16.to_le_bytes());
        // Entry 2: StripOffsets (0x0111), LONG (4), count 1, value jpeg_offset
        data.extend_from_slice(&0x0111u16.to_le_bytes());
        data.extend_from_slice(&4u16.to_le_bytes());
        data.extend_from_slice(&1u32.to_le_bytes());
        data.extend_from_slice(&jpeg_offset.to_le_bytes());
        // Entry 3: StripByteCounts (0x0117), LONG (4), count 1, value jpeg_len
        data.extend_from_slice(&0x0117u16.to_le_bytes());
        data.extend_from_slice(&4u16.to_le_bytes());
        data.extend_from_slice(&1u32.to_le_bytes());
        data.extend_from_slice(&jpeg_len.to_le_bytes());
        // Next IFD = 0
        data.extend_from_slice(&0u32.to_le_bytes());
        // Embedded JPEG payload
        data.extend_from_slice(jpeg_bytes);
        data
    }

    #[test]
    fn test_extension_recognition_case_insensitive() {
        assert!(is_supported_photo_extension("cr2"));
        assert!(is_supported_photo_extension("CR2"));
        assert!(is_supported_photo_extension("Cr2"));
        assert!(is_supported_photo_extension("jpg"));
        assert!(is_supported_photo_extension("JPEG"));
        assert!(is_supported_photo_extension("PNG"));
        assert!(is_supported_photo_extension("webp"));
        assert!(!is_supported_photo_extension("txt"));
        assert!(!is_supported_photo_extension("exe"));
    }

    #[test]
    fn test_invalid_and_empty_folders() {
        let missing = PathBuf::from("non_existent_photoselect_dir_99999");
        let cache = make_temp_dir("invalid_cache");
        let cancelled = Arc::new(AtomicBool::new(false));
        let res = scan_folder_core(&missing, &cache, &QualityThresholds::default(), &cancelled, |_| {});
        assert!(res.is_err());

        let empty_dir = make_temp_dir("empty_folder");
        fs::write(empty_dir.join("notes.txt"), b"hello").unwrap();
        let empty_res =
            scan_folder_core(&empty_dir, &cache, &QualityThresholds::default(), &cancelled, |_| {})
                .unwrap();
        assert!(empty_res.is_empty());

        let _ = fs::remove_dir_all(empty_dir);
        let _ = fs::remove_dir_all(cache);
    }

    #[test]
    fn test_mixed_jpeg_png_cr2_and_corrupted_cr2_handling() {
        let dir = make_temp_dir("mixed_cr2");
        let cache = make_temp_dir("mixed_cr2_cache");
        let cancelled = Arc::new(AtomicBool::new(false));

        let sharp_jpg = create_sharp_jpeg_bytes();
        let dark_png = create_blurry_dark_png_bytes();
        let valid_cr2 = create_synthetic_cr2_with_embedded_jpeg(&sharp_jpg);

        fs::write(dir.join("IMG_001.JPG"), &sharp_jpg).unwrap();
        fs::write(dir.join("IMG_002.png"), &dark_png).unwrap();
        fs::write(dir.join("IMG_003.CR2"), &valid_cr2).unwrap();
        fs::write(dir.join("IMG_004_CORRUPT.cr2"), b"NOT_A_VALID_CR2_FILE").unwrap();

        let original_cr2_bytes = fs::read(dir.join("IMG_003.CR2")).unwrap();

        let items = scan_folder_core(
            &dir,
            &cache,
            &QualityThresholds::default(),
            &cancelled,
            |_| {},
        )
        .unwrap();

        assert_eq!(items.len(), 4);

        let jpg_item = items.iter().find(|i| i.file_name == "IMG_001.JPG").unwrap();
        assert!(!jpg_item.is_raw);
        assert!(jpg_item.error.is_none());
        assert_eq!(jpg_item.selection_status, "Recommended");
        assert!(jpg_item.thumbnail_path.is_some());

        let png_item = items.iter().find(|i| i.file_name == "IMG_002.png").unwrap();
        assert!(png_item.is_blurry);
        assert_eq!(png_item.exposure_status, "Too Dark");
        assert_eq!(png_item.selection_status, "Rejected");

        let cr2_item = items.iter().find(|i| i.file_name == "IMG_003.CR2").unwrap();
        assert!(cr2_item.is_raw);
        assert_eq!(cr2_item.format, "cr2");
        assert!(cr2_item.error.is_none());
        assert_eq!(cr2_item.decode_source.as_deref(), Some("Embedded JPEG Preview"));
        assert_eq!(cr2_item.width, Some(128));
        assert_eq!(cr2_item.height, Some(128));
        assert!(cr2_item.thumbnail_path.as_ref().is_some_and(|p| Path::new(p).is_file()));
        assert!(!cr2_item.is_blurry);
        assert_eq!(cr2_item.selection_status, "Recommended");
        // Verify original CR2 + JPEG pair got grouped as near-duplicates via dHash
        assert!(jpg_item.duplicate_group.is_some());
        assert_eq!(jpg_item.duplicate_group, cr2_item.duplicate_group);

        let corrupt_item = items
            .iter()
            .find(|i| i.file_name == "IMG_004_CORRUPT.cr2")
            .unwrap();
        assert!(corrupt_item.is_raw);
        assert!(corrupt_item.error.is_some());
        assert!(corrupt_item.thumbnail_path.is_none());

        // Original CR2 file must remain completely untouched
        assert_eq!(fs::read(dir.join("IMG_003.CR2")).unwrap(), original_cr2_bytes);

        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir_all(cache);
    }

    #[test]
    fn test_csv_escaping() {
        assert_eq!(escape_csv_field("plain.cr2"), "plain.cr2");
        assert_eq!(
            escape_csv_field("photo, \"best\".cr2"),
            "\"photo, \"\"best\"\".cr2\""
        );
    }
}
