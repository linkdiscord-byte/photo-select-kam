use crate::analysis::{
    analyze_luma_cpu_metrics, hamming_distance_hex, prepare_analysis_frame, score_from_metrics,
    PreparedAnalysisFrame, QualityThresholds,
};
use crate::gpu_engine::{evaluate_luma_batch_with_active_backend, GpuEngineState};
use crate::gpu_profiles::{
    BenchmarkBatchResult, BenchmarkSuiteReport, ExecutionBackendKind, PipelineProfileReport,
    PipelineStageTimings,
};
use crate::gpu_windows::GpuBatchInput;
use crate::raw_cr2::{
    decode_cr2, decode_photo, is_cr2_extension, is_supported_photo_extension, DecodeStrategy,
};
use image::{imageops::FilterType, DynamicImage, ImageBuffer, ImageFormat, Rgb};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Instant, UNIX_EPOCH};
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
    pub photos_per_sec: f64,
    pub active_backend: String,
    pub batch_size: u32,
    pub cr2_decode_ms: f64,
    pub gpu_inference_ms: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFileSummary {
    pub file_name: String,
    pub path: String,
    pub format: String,
    pub is_raw: bool,
    pub file_size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportInspectionReport {
    pub source_mode: String,
    pub source_label: String,
    pub total_files: usize,
    pub cr2_count: usize,
    pub jpeg_count: usize,
    pub other_count: usize,
    pub total_size_bytes: u64,
    pub duplicate_name_count: usize,
    pub sample_files: Vec<ImportFileSummary>,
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

struct PreparedFileStage {
    file: DiscoveredFile,
    original_width: u32,
    original_height: u32,
    decode_source: String,
    thumbnail_path: Option<String>,
    frame: PreparedAnalysisFrame,
    cr2_decode_ms: f64,
    jpeg_decode_ms: f64,
    thumbnail_encode_ms: f64,
}

enum ChunkDecodeOutcome {
    Ready(PreparedFileStage),
    Failed {
        item: PhotoItem,
        cr2_decode_ms: f64,
        jpeg_decode_ms: f64,
    },
}

fn round_2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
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

fn discover_selected_files(file_paths: &[String]) -> Result<Vec<DiscoveredFile>, String> {
    let mut seen_paths = HashSet::new();
    let mut files = Vec::new();

    for raw in file_paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let path = PathBuf::from(trimmed);
        if path.is_dir() {
            if let Ok(folder_files) = discover_photos(&path) {
                for f in folder_files {
                    let key = f.path.to_string_lossy().into_owned();
                    if seen_paths.insert(key) {
                        files.push(f);
                    }
                }
            }
            continue;
        }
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
        let meta = match fs::metadata(&path) {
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
        let file_name = path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "unknown".into());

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

fn build_import_inspection(
    source_mode: &str,
    source_label: String,
    files: &[DiscoveredFile],
) -> ImportInspectionReport {
    let mut cr2_count = 0usize;
    let mut jpeg_count = 0usize;
    let mut other_count = 0usize;
    let mut total_size_bytes = 0u64;
    let mut stem_counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();

    for f in files {
        total_size_bytes = total_size_bytes.saturating_add(f.file_size);
        if f.is_raw {
            cr2_count += 1;
        } else if f.format == "jpg" || f.format == "jpeg" {
            jpeg_count += 1;
        } else {
            other_count += 1;
        }
        let stem = Path::new(&f.file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&f.file_name)
            .to_ascii_lowercase();
        *stem_counts.entry(stem).or_insert(0) += 1;
    }

    let duplicate_name_count = stem_counts.values().filter(|&&count| count > 1).count();
    let sample_files = files
        .iter()
        .take(50)
        .map(|f| ImportFileSummary {
            file_name: f.file_name.clone(),
            path: f.path.to_string_lossy().into_owned(),
            format: f.format.clone(),
            is_raw: f.is_raw,
            file_size: f.file_size,
        })
        .collect();

    ImportInspectionReport {
        source_mode: source_mode.to_string(),
        source_label,
        total_files: files.len(),
        cr2_count,
        jpeg_count,
        other_count,
        total_size_bytes,
        duplicate_name_count,
        sample_files,
    }
}

#[tauri::command]
pub async fn inspect_import_folder(folder_path: String) -> Result<ImportInspectionReport, String> {
    let trimmed = folder_path.trim().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let folder = PathBuf::from(&trimmed);
        let files = discover_photos(&folder)?;
        Ok(build_import_inspection("folder", trimmed, &files))
    })
    .await
    .map_err(|e| format!("Failed inspecting import folder: {}", e))?
}

#[tauri::command]
pub async fn inspect_import_files(
    file_paths: Vec<String>,
) -> Result<ImportInspectionReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let files = discover_selected_files(&file_paths)?;
        let label = if files.is_empty() {
            "No supported image files selected".into()
        } else {
            format!("{} selected file(s)", files.len())
        };
        Ok(build_import_inspection("files", label, &files))
    })
    .await
    .map_err(|e| format!("Failed inspecting selected files: {}", e))?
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

fn save_pre_resized_thumbnail_jpeg(img: &DynamicImage, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create thumbnail cache directory: {}", e))?;
    }

    let tmp_path = dest.with_extension("jpg.tmp");
    let rgb = img.to_rgb8();
    rgb.save_with_format(&tmp_path, ImageFormat::Jpeg)
        .map_err(|e| format!("Failed to encode cached JPEG: {}", e))?;
    fs::rename(&tmp_path, dest)
        .map_err(|e| format!("Failed to commit cached JPEG: {}", e))?;
    Ok(())
}

fn save_thumbnail_jpeg(img: &DynamicImage, dest: &Path, max_dim: u32) -> Result<(), String> {
    let thumb = if img.width() > max_dim || img.height() > max_dim {
        img.resize(max_dim, max_dim, FilterType::Triangle)
    } else {
        img.clone()
    };
    save_pre_resized_thumbnail_jpeg(&thumb, dest)
}

fn decode_and_prepare_file(
    file: &DiscoveredFile,
    thumb_cache_dir: &Path,
    target_analysis_dim: u32,
    buffer_pool: &Mutex<Vec<Vec<f32>>>,
) -> ChunkDecodeOutcome {
    let path_str = file.path.to_string_lossy().into_owned();
    let cache_name = fnv1a_cache_key(&file.path, file.file_size, file.modified_secs, ".jpg");
    let thumb_path = thumb_cache_dir.join(cache_name);
    let has_cached_thumb = thumb_path.is_file()
        && fs::metadata(&thumb_path)
            .map(|m| m.len() > 0)
            .unwrap_or(false);

    let t_decode = Instant::now();
    let decoded_result = decode_photo(&file.path, DecodeStrategy::FastPreviewFirst);
    let decode_ms = t_decode.elapsed().as_secs_f64() * 1000.0;
    let (cr2_decode_ms, jpeg_decode_ms) = if file.is_raw {
        (decode_ms, 0.0)
    } else {
        (0.0, decode_ms)
    };

    match decoded_result {
        Ok(decoded) => {
            let pooled = buffer_pool.lock().ok().and_then(|mut p| p.pop());
            let frame = prepare_analysis_frame(
                &decoded.image,
                target_analysis_dim,
                THUMBNAIL_MAX_PX,
                pooled,
            );
            let orig_w = decoded.original_width;
            let orig_h = decoded.original_height;
            let decode_source = decoded.decode_source;
            // Release full-resolution decoded frame immediately before thumbnail encoding / GPU upload
            drop(decoded.image);

            let t_thumb = Instant::now();
            let final_thumb_path = if has_cached_thumb {
                Some(thumb_path.to_string_lossy().into_owned())
            } else {
                match save_pre_resized_thumbnail_jpeg(&frame.thumbnail_source, &thumb_path) {
                    Ok(()) => Some(thumb_path.to_string_lossy().into_owned()),
                    Err(_) => None,
                }
            };
            let thumbnail_encode_ms = t_thumb.elapsed().as_secs_f64() * 1000.0;

            ChunkDecodeOutcome::Ready(PreparedFileStage {
                file: file.clone(),
                original_width: orig_w,
                original_height: orig_h,
                decode_source,
                thumbnail_path: final_thumb_path,
                frame,
                cr2_decode_ms,
                jpeg_decode_ms,
                thumbnail_encode_ms,
            })
        }
        Err(err) => ChunkDecodeOutcome::Failed {
            item: PhotoItem {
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
            },
            cr2_decode_ms,
            jpeg_decode_ms,
        },
    }
}

fn is_same_stem_raw_jpeg_pair(a: &PhotoItem, b: &PhotoItem) -> bool {
    if a.is_raw == b.is_raw {
        return false;
    }
    let pa = Path::new(&a.path);
    let pb = Path::new(&b.path);
    let stem_a = pa.file_stem().and_then(|s| s.to_str()).unwrap_or("");
    let stem_b = pb.file_stem().and_then(|s| s.to_str()).unwrap_or("");
    !stem_a.is_empty()
        && stem_a.eq_ignore_ascii_case(stem_b)
        && pa.parent() == pb.parent()
}

fn assign_duplicate_groups_with_options(
    photos: &mut [PhotoItem],
    max_hamming: u32,
    detect_raw_plus_jpeg_pairs: bool,
) {
    let mut group_counter = 1usize;
    let len = photos.len();

    for i in 0..len {
        if photos[i].duplicate_group.is_some() {
            continue;
        }
        let hash_i = photos[i].dhash.clone();

        let mut matches = Vec::new();
        for j in (i + 1)..len {
            if photos[j].duplicate_group.is_some() {
                continue;
            }

            let raw_pair = is_same_stem_raw_jpeg_pair(&photos[i], &photos[j]);
            if raw_pair && !detect_raw_plus_jpeg_pairs {
                continue;
            }

            let visually_similar = match (&hash_i, &photos[j].dhash) {
                (Some(h1), Some(h2)) => {
                    hamming_distance_hex(h1, h2).is_some_and(|dist| dist <= max_hamming)
                }
                _ => false,
            };

            if (raw_pair && detect_raw_plus_jpeg_pairs) || visually_similar {
                matches.push(j);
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

#[allow(dead_code)]
fn assign_duplicate_groups_with_threshold(photos: &mut [PhotoItem], max_hamming: u32) {
    assign_duplicate_groups_with_options(photos, max_hamming, true);
}

fn identify_bottleneck(stages: &PipelineStageTimings) -> (String, f64) {
    let candidates = [
        ("CR2 Decoding", stages.cr2_decode_ms),
        ("JPEG/Standard Decoding", stages.jpeg_decode_ms),
        ("Image Preprocessing & Resize", stages.preprocess_resize_ms),
        ("Tensor Creation", stages.tensor_create_ms),
        ("CPU-to-GPU Transfer", stages.cpu_to_gpu_transfer_ms),
        ("GPU Inference Kernel", stages.gpu_inference_ms),
        ("GPU-to-CPU Transfer", stages.gpu_to_cpu_transfer_ms),
        ("Blur Detection (CPU/Verify)", stages.blur_detection_ms),
        ("Quality Scoring", stages.quality_scoring_ms),
        ("Thumbnail JPEG Encoding", stages.thumbnail_encode_ms),
        ("Similarity Detection (dHash)", stages.similarity_detection_ms),
        ("Result Aggregation", stages.result_aggregation_ms),
        ("UI Progress Events", stages.ui_update_ms),
    ];

    let total: f64 = candidates.iter().map(|(_, ms)| *ms).sum();
    let (name, max_ms) = candidates
        .iter()
        .copied()
        .max_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
        .unwrap_or(("None", 0.0));

    let share = if total > 0.0 {
        round_2((max_ms / total) * 100.0)
    } else {
        0.0
    };
    (name.to_string(), share)
}

fn build_profile_report(
    total_photos: usize,
    cr2_count: usize,
    standard_count: usize,
    failed_count: usize,
    total_wall_ms: f64,
    active_backend: &str,
    active_profile: &str,
    batch_size: u32,
    worker_threads: usize,
    gpu_batches_executed: usize,
    gpu_photos_processed: usize,
    cpu_fallback_photos_processed: usize,
    stages: PipelineStageTimings,
) -> PipelineProfileReport {
    let avg_ms_per_photo = if total_photos > 0 {
        round_2(total_wall_ms / total_photos as f64)
    } else {
        0.0
    };
    let photos_per_sec = if total_wall_ms > 0.0 {
        round_2((total_photos as f64) / (total_wall_ms / 1000.0))
    } else {
        0.0
    };

    let cpu_processing_ms = round_2(
        stages.cr2_decode_ms
            + stages.jpeg_decode_ms
            + stages.preprocess_resize_ms
            + stages.tensor_create_ms
            + stages.blur_detection_ms
            + stages.quality_scoring_ms
            + stages.thumbnail_encode_ms
            + stages.similarity_detection_ms
            + stages.result_aggregation_ms,
    );
    let gpu_inference_total_ms = round_2(
        stages.cpu_to_gpu_transfer_ms + stages.gpu_inference_ms + stages.gpu_to_cpu_transfer_ms,
    );
    let image_decoding_total_ms = round_2(stages.cr2_decode_ms + stages.jpeg_decode_ms);

    let rounded_stages = PipelineStageTimings {
        cr2_decode_ms: round_2(stages.cr2_decode_ms),
        jpeg_decode_ms: round_2(stages.jpeg_decode_ms),
        preprocess_resize_ms: round_2(stages.preprocess_resize_ms),
        tensor_create_ms: round_2(stages.tensor_create_ms),
        cpu_to_gpu_transfer_ms: round_2(stages.cpu_to_gpu_transfer_ms),
        gpu_inference_ms: round_2(stages.gpu_inference_ms),
        gpu_to_cpu_transfer_ms: round_2(stages.gpu_to_cpu_transfer_ms),
        blur_detection_ms: round_2(stages.blur_detection_ms),
        quality_scoring_ms: round_2(stages.quality_scoring_ms),
        thumbnail_encode_ms: round_2(stages.thumbnail_encode_ms),
        similarity_detection_ms: round_2(stages.similarity_detection_ms),
        result_aggregation_ms: round_2(stages.result_aggregation_ms),
        ui_update_ms: round_2(stages.ui_update_ms),
    };

    let (bottleneck_stage, bottleneck_share_percent) = identify_bottleneck(&rounded_stages);

    PipelineProfileReport {
        total_photos,
        cr2_count,
        standard_count,
        failed_count,
        total_wall_ms: round_2(total_wall_ms),
        avg_ms_per_photo,
        photos_per_sec,
        cpu_processing_ms,
        gpu_inference_total_ms,
        image_decoding_total_ms,
        active_backend: active_backend.to_string(),
        active_profile: active_profile.to_string(),
        batch_size,
        worker_threads,
        gpu_batches_executed,
        gpu_photos_processed,
        cpu_fallback_photos_processed,
        bottleneck_stage,
        bottleneck_share_percent,
        stages: rounded_stages,
    }
}

pub fn scan_folder_core_profiled<F>(
    folder_path: &Path,
    thumb_cache_dir: &Path,
    thresholds: &QualityThresholds,
    cancelled: &Arc<AtomicBool>,
    gpu_state: Option<&GpuEngineState>,
    worker_override: Option<usize>,
    on_progress: F,
) -> Result<(Vec<PhotoItem>, PipelineProfileReport), String>
where
    F: FnMut(ScanProgressPayload) + Send,
{
    let files = discover_photos(folder_path)?;
    scan_discovered_files_core_profiled(
        files,
        thumb_cache_dir,
        thresholds,
        cancelled,
        gpu_state,
        worker_override,
        on_progress,
    )
}

fn scan_discovered_files_core_profiled<F>(
    files: Vec<DiscoveredFile>,
    thumb_cache_dir: &Path,
    thresholds: &QualityThresholds,
    cancelled: &Arc<AtomicBool>,
    gpu_state: Option<&GpuEngineState>,
    worker_override: Option<usize>,
    mut on_progress: F,
) -> Result<(Vec<PhotoItem>, PipelineProfileReport), String>
where
    F: FnMut(ScanProgressPayload) + Send,
{
    let t_scan_start = Instant::now();
    cancelled.store(false, Ordering::SeqCst);
    let total = files.len();

    let (initial_backend, initial_backend_name, initial_profile, gpu_verified, resolved_workers) =
        if let Some(gpu) = gpu_state {
            let (bk, bk_name, prof, verified, _) = gpu.active_runtime_config();
            let w = worker_override.unwrap_or_else(|| gpu.resolve_effective_workers());
            (bk, bk_name, prof, verified, w.clamp(1, 16))
        } else {
            let w = worker_override.unwrap_or_else(|| {
                std::thread::available_parallelism()
                    .map(|n| n.get().clamp(2, 4))
                    .unwrap_or(2)
            });
            (
                ExecutionBackendKind::CpuFallback,
                ExecutionBackendKind::CpuFallback.display_name().to_string(),
                crate::gpu_profiles::build_profile_spec(
                    crate::gpu_profiles::ModelProfileTier::Legacy,
                    512,
                ),
                false,
                w.clamp(1, 16),
            )
        };

    let cr2_count = files.iter().filter(|f| f.is_raw).count();
    let standard_count = total.saturating_sub(cr2_count);

    if total == 0 {
        let empty_report = build_profile_report(
            0,
            0,
            0,
            0,
            0.0,
            &initial_backend_name,
            initial_profile.tier.display_name(),
            initial_profile.batch_size,
            resolved_workers,
            0,
            0,
            0,
            PipelineStageTimings::default(),
        );
        on_progress(ScanProgressPayload {
            processed: 0,
            total: 0,
            current_file: String::new(),
            failed_count: 0,
            cancelled: false,
            photos_per_sec: 0.0,
            active_backend: initial_backend_name,
            batch_size: initial_profile.batch_size,
            cr2_decode_ms: 0.0,
            gpu_inference_ms: 0.0,
        });
        return Ok((Vec::new(), empty_report));
    }

    fs::create_dir_all(thumb_cache_dir)
        .map_err(|e| format!("Failed to initialize thumbnail cache: {}", e))?;

    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(resolved_workers)
        .build()
        .map_err(|e| format!("Failed to create worker pool: {}", e))?;

    let target_analysis_dim = initial_profile.input_width.clamp(224, 512);
    let use_gpu = gpu_verified && initial_backend.is_gpu();
    let chunk_size = if use_gpu {
        (initial_profile.batch_size.max(1) as usize * 4).clamp(8, 32)
    } else {
        16usize
    };

    let processed_count = AtomicUsize::new(0);
    let failed_count = AtomicUsize::new(0);
    let buffer_pool: Mutex<Vec<Vec<f32>>> = Mutex::new(Vec::with_capacity(chunk_size));

    let mut results = Vec::with_capacity(total);
    let mut stages = PipelineStageTimings::default();
    let mut gpu_batches_executed = 0usize;
    let mut gpu_photos_processed = 0usize;
    let mut cpu_fallback_photos_processed = 0usize;
    let mut active_batch_size = initial_profile.batch_size.max(1);
    let mut active_backend_label = initial_backend_name.clone();

    for chunk in files.chunks(chunk_size) {
        if cancelled.load(Ordering::SeqCst) {
            let t_ui = Instant::now();
            on_progress(ScanProgressPayload {
                processed: processed_count.load(Ordering::SeqCst),
                total,
                current_file: "Cancelled".into(),
                failed_count: failed_count.load(Ordering::SeqCst),
                cancelled: true,
                photos_per_sec: 0.0,
                active_backend: active_backend_label.clone(),
                batch_size: active_batch_size,
                cr2_decode_ms: round_2(stages.cr2_decode_ms),
                gpu_inference_ms: round_2(stages.gpu_inference_ms),
            });
            stages.ui_update_ms += t_ui.elapsed().as_secs_f64() * 1000.0;
            break;
        }

        // Stage 1: Bounded parallel decode, single-pass resize, thumbnail encode, pooled tensor creation
        let decoded_chunk: Vec<ChunkDecodeOutcome> = pool.install(|| {
            chunk
                .par_iter()
                .filter_map(|file| {
                    if cancelled.load(Ordering::SeqCst) {
                        return None;
                    }
                    let outcome = decode_and_prepare_file(
                        file,
                        thumb_cache_dir,
                        target_analysis_dim,
                        &buffer_pool,
                    );
                    if matches!(outcome, ChunkDecodeOutcome::Failed { .. }) {
                        failed_count.fetch_add(1, Ordering::SeqCst);
                    }
                    processed_count.fetch_add(1, Ordering::SeqCst);
                    Some(outcome)
                })
                .collect()
        });

        let mut ready_frames: Vec<PreparedFileStage> = Vec::with_capacity(decoded_chunk.len());
        let mut last_name = String::new();

        for outcome in decoded_chunk {
            match outcome {
                ChunkDecodeOutcome::Ready(stage) => {
                    stages.cr2_decode_ms += stage.cr2_decode_ms;
                    stages.jpeg_decode_ms += stage.jpeg_decode_ms;
                    stages.preprocess_resize_ms += stage.frame.preprocess_resize_ms;
                    stages.tensor_create_ms += stage.frame.tensor_create_ms;
                    stages.thumbnail_encode_ms += stage.thumbnail_encode_ms;
                    last_name = stage.file.file_name.clone();
                    ready_frames.push(stage);
                }
                ChunkDecodeOutcome::Failed {
                    item,
                    cr2_decode_ms,
                    jpeg_decode_ms,
                } => {
                    stages.cr2_decode_ms += cr2_decode_ms;
                    stages.jpeg_decode_ms += jpeg_decode_ms;
                    last_name = item.file_name.clone();
                    results.push(item);
                }
            }
        }

        // Stage 2: Batched GPU Inference (with automatic OOM step-down & CPU fallback)
        if !ready_frames.is_empty() {
            // Re-read current batch size / backend in case previous batch stepped down
            if let Some(gpu) = gpu_state {
                let (bk, bk_name, prof, verified, _) = gpu.active_runtime_config();
                active_backend_label = bk_name;
                active_batch_size = if verified && bk.is_gpu() {
                    prof.batch_size.max(1)
                } else {
                    1
                };
            }

            let step = active_batch_size as usize;
            let mut offset = 0usize;

            while offset < ready_frames.len() {
                let end = (offset + step).min(ready_frames.len());
                let slice = &ready_frames[offset..end];

                let gpu_metrics_opt = if let Some(gpu) = gpu_state {
                    let gpu_inputs: Vec<GpuBatchInput<'_>> = slice
                        .iter()
                        .map(|s| GpuBatchInput {
                            pixels: &s.frame.pixels_f32,
                            width: s.frame.width,
                            height: s.frame.height,
                        })
                        .collect();
                    evaluate_luma_batch_with_active_backend(gpu, &gpu_inputs)
                } else {
                    None
                };

                let computed_metrics: Vec<[f32; 5]> = match gpu_metrics_opt {
                    Some((metrics_list, timing)) => {
                        stages.cpu_to_gpu_transfer_ms += timing.cpu_to_gpu_ms;
                        stages.gpu_inference_ms +=
                            timing.gpu_inference_ms + timing.session_init_ms;
                        stages.gpu_to_cpu_transfer_ms += timing.gpu_to_cpu_ms;
                        gpu_batches_executed += 1;
                        gpu_photos_processed += metrics_list.len();
                        active_batch_size = timing.used_batch_size.max(1);
                        metrics_list
                    }
                    None => {
                        let t_cpu_blur = Instant::now();
                        let cpu_metrics: Vec<[f32; 5]> = pool.install(|| {
                            slice
                                .par_iter()
                                .map(|s| {
                                    analyze_luma_cpu_metrics(
                                        &s.frame.pixels_f32,
                                        s.frame.width,
                                        s.frame.height,
                                    )
                                })
                                .collect()
                        });
                        stages.blur_detection_ms += t_cpu_blur.elapsed().as_secs_f64() * 1000.0;
                        cpu_fallback_photos_processed += cpu_metrics.len();
                        cpu_metrics
                    }
                };

                let t_score = Instant::now();
                let mut agg_elapsed_ms = 0.0f64;
                for (stage_item, metrics) in slice.iter().zip(computed_metrics.into_iter()) {
                    let analysis =
                        score_from_metrics(metrics, stage_item.frame.dhash.clone(), thresholds);
                    let t_agg = Instant::now();
                    let path_str = stage_item.file.path.to_string_lossy().into_owned();
                    results.push(PhotoItem {
                        id: path_str.clone(),
                        file_name: stage_item.file.file_name.clone(),
                        path: path_str,
                        file_size: stage_item.file.file_size,
                        format: stage_item.file.format.clone(),
                        is_raw: stage_item.file.is_raw,
                        width: Some(stage_item.original_width),
                        height: Some(stage_item.original_height),
                        thumbnail_path: stage_item.thumbnail_path.clone(),
                        sharpness_score: Some(analysis.sharpness_score),
                        brightness_score: Some(analysis.brightness_score),
                        quality_score: Some(analysis.quality_score),
                        is_blurry: analysis.is_blurry,
                        exposure_status: analysis.exposure_status,
                        selection_status: analysis.selection_status,
                        dhash: Some(analysis.dhash),
                        duplicate_group: None,
                        decode_source: Some(stage_item.decode_source.clone()),
                        error: None,
                    });
                    agg_elapsed_ms += t_agg.elapsed().as_secs_f64() * 1000.0;
                }
                let score_total = t_score.elapsed().as_secs_f64() * 1000.0;
                stages.quality_scoring_ms += (score_total - agg_elapsed_ms).max(0.0);
                stages.result_aggregation_ms += agg_elapsed_ms;

                offset = end;
            }

            // Return tensor buffers to reusable memory pool
            if let Ok(mut pool_guard) = buffer_pool.lock() {
                for mut stage_item in ready_frames {
                    if pool_guard.len() < 32 {
                        stage_item.frame.pixels_f32.clear();
                        pool_guard.push(stage_item.frame.pixels_f32);
                    }
                }
            }
        }

        let processed_so_far = processed_count.load(Ordering::SeqCst);
        let elapsed_s = t_scan_start.elapsed().as_secs_f64();
        let photos_per_sec = if elapsed_s > 0.0 {
            round_2(processed_so_far as f64 / elapsed_s)
        } else {
            0.0
        };

        let t_ui = Instant::now();
        on_progress(ScanProgressPayload {
            processed: processed_so_far,
            total,
            current_file: last_name,
            failed_count: failed_count.load(Ordering::SeqCst),
            cancelled: cancelled.load(Ordering::SeqCst),
            photos_per_sec,
            active_backend: active_backend_label.clone(),
            batch_size: active_batch_size,
            cr2_decode_ms: round_2(stages.cr2_decode_ms),
            gpu_inference_ms: round_2(stages.gpu_inference_ms),
        });
        stages.ui_update_ms += t_ui.elapsed().as_secs_f64() * 1000.0;
    }

    // Stage 3: Similarity detection (dHash clustering & RAW+JPEG pairing)
    let t_sim = Instant::now();
    if thresholds.enable_similarity_detection && thresholds.group_similar_photos {
        assign_duplicate_groups_with_options(
            &mut results,
            thresholds.similarity_threshold.clamp(1, 24),
            thresholds.detect_raw_plus_jpeg_pairs,
        );
    }
    stages.similarity_detection_ms += t_sim.elapsed().as_secs_f64() * 1000.0;

    let total_wall_ms = t_scan_start.elapsed().as_secs_f64() * 1000.0;
    let final_failed = failed_count.load(Ordering::SeqCst);

    let report = build_profile_report(
        total,
        cr2_count,
        standard_count,
        final_failed,
        total_wall_ms,
        &active_backend_label,
        initial_profile.tier.display_name(),
        active_batch_size,
        resolved_workers,
        gpu_batches_executed,
        gpu_photos_processed,
        cpu_fallback_photos_processed,
        stages,
    );

    if let Some(gpu) = gpu_state {
        gpu.record_pipeline_profile(report.clone());
    }

    Ok((results, report))
}

#[allow(dead_code)]
pub fn scan_folder_core_with_gpu<F>(
    folder_path: &Path,
    thumb_cache_dir: &Path,
    thresholds: &QualityThresholds,
    cancelled: &Arc<AtomicBool>,
    gpu_state: Option<&GpuEngineState>,
    on_progress: F,
) -> Result<Vec<PhotoItem>, String>
where
    F: FnMut(ScanProgressPayload) + Send,
{
    let (items, _) = scan_folder_core_profiled(
        folder_path,
        thumb_cache_dir,
        thresholds,
        cancelled,
        gpu_state,
        None,
        on_progress,
    )?;
    Ok(items)
}

#[allow(dead_code)]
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

    let app_clone = app.clone();
    let (items, profile_report) = tauri::async_runtime::spawn_blocking(move || {
        scan_folder_core_profiled(
            &folder,
            &cache_dir,
            &cfg,
            &cancelled,
            Some(&gpu),
            None,
            |progress| {
                let _ = app_clone.emit("scan-progress", progress);
            },
        )
    })
    .await
    .map_err(|e| format!("Background scan worker failed: {}", e))??;

    let _ = app.emit("pipeline-profile-update", &profile_report);
    Ok(items)
}

#[tauri::command]
pub async fn scan_selected_files(
    app: AppHandle,
    state: State<'_, ScanState>,
    gpu_state: State<'_, GpuEngineState>,
    file_paths: Vec<String>,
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

    let app_clone = app.clone();
    let (items, profile_report) = tauri::async_runtime::spawn_blocking(move || {
        let files = discover_selected_files(&file_paths)?;
        scan_discovered_files_core_profiled(
            files,
            &cache_dir,
            &cfg,
            &cancelled,
            Some(&gpu),
            None,
            |progress| {
                let _ = app_clone.emit("scan-progress", progress);
            },
        )
    })
    .await
    .map_err(|e| format!("Background file scan worker failed: {}", e))??;

    let _ = app.emit("pipeline-profile-update", &profile_report);
    Ok(items)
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

// --- Multi-size (10 / 100 / 300 mixed CR2+JPEG) CPU vs GPU Pipeline Benchmark ---

fn build_synthetic_jpeg_sample(width: u32, height: u32, sharp: bool) -> Vec<u8> {
    let mut img: ImageBuffer<Rgb<u8>, Vec<u8>> = ImageBuffer::new(width, height);
    for (x, y, pixel) in img.enumerate_pixels_mut() {
        let v = if sharp {
            if ((x / 6) + (y / 6)) % 2 == 0 {
                232u8
            } else {
                28u8
            }
        } else {
            (95 + ((x + y) % 25)) as u8
        };
        *pixel = Rgb([v, v.saturating_sub(4), v.saturating_sub(8)]);
    }
    let mut buf = Vec::new();
    DynamicImage::ImageRgb8(img)
        .write_to(&mut Cursor::new(&mut buf), ImageFormat::Jpeg)
        .unwrap_or(());
    buf
}

pub fn build_synthetic_cr2_container(jpeg_bytes: &[u8]) -> Vec<u8> {
    let mut data = Vec::with_capacity(58 + jpeg_bytes.len());
    data.extend_from_slice(b"II");
    data.extend_from_slice(&42u16.to_le_bytes());
    data.extend_from_slice(&16u32.to_le_bytes());
    data.extend_from_slice(b"CR\x02\x00\x00\x00\x00\x00");

    let jpeg_offset = 58u32;
    let jpeg_len = jpeg_bytes.len() as u32;

    data.extend_from_slice(&3u16.to_le_bytes());
    data.extend_from_slice(&0x0112u16.to_le_bytes());
    data.extend_from_slice(&3u16.to_le_bytes());
    data.extend_from_slice(&1u32.to_le_bytes());
    data.extend_from_slice(&1u16.to_le_bytes());
    data.extend_from_slice(&0u16.to_le_bytes());
    data.extend_from_slice(&0x0111u16.to_le_bytes());
    data.extend_from_slice(&4u16.to_le_bytes());
    data.extend_from_slice(&1u32.to_le_bytes());
    data.extend_from_slice(&jpeg_offset.to_le_bytes());
    data.extend_from_slice(&0x0117u16.to_le_bytes());
    data.extend_from_slice(&4u16.to_le_bytes());
    data.extend_from_slice(&1u32.to_le_bytes());
    data.extend_from_slice(&jpeg_len.to_le_bytes());
    data.extend_from_slice(&0u32.to_le_bytes());
    data.extend_from_slice(jpeg_bytes);
    data
}

fn prepare_benchmark_dataset(
    dest_dir: &Path,
    count: usize,
    source_folder: Option<&Path>,
) -> Result<(usize, usize, String), String> {
    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Failed creating benchmark directory: {}", e))?;

    if let Some(src) = source_folder {
        if let Ok(real_files) = discover_photos(src) {
            if !real_files.is_empty() {
                let mut cr2_n = 0usize;
                let mut std_n = 0usize;
                for idx in 0..count {
                    let src_file = &real_files[idx % real_files.len()];
                    let out_name = format!("BENCH_{:04}.{}", idx + 1, src_file.format);
                    let out_path = dest_dir.join(out_name);
                    fs::copy(&src_file.path, &out_path)
                        .map_err(|e| format!("Failed copying benchmark photo: {}", e))?;
                    if src_file.is_raw {
                        cr2_n += 1;
                    } else {
                        std_n += 1;
                    }
                }
                return Ok((
                    cr2_n,
                    std_n,
                    format!("Sampled {} photos from {}", count, src.display()),
                ));
            }
        }
    }

    // Generate deterministic mixed 50% Canon CR2 (embedded 640x480 JPEG) + 50% 640x480 JPEG set
    let sharp_jpg = build_synthetic_jpeg_sample(640, 480, true);
    let soft_jpg = build_synthetic_jpeg_sample(640, 480, false);
    let sharp_cr2 = build_synthetic_cr2_container(&sharp_jpg);
    let soft_cr2 = build_synthetic_cr2_container(&soft_jpg);

    let mut cr2_n = 0usize;
    let mut jpg_n = 0usize;
    for idx in 0..count {
        let is_sharp = idx % 3 != 0;
        if idx % 2 == 0 {
            let payload = if is_sharp { &sharp_cr2 } else { &soft_cr2 };
            fs::write(dest_dir.join(format!("IMG_{:04}.CR2", idx + 1)), payload)
                .map_err(|e| format!("Failed writing benchmark CR2: {}", e))?;
            cr2_n += 1;
        } else {
            let payload = if is_sharp { &sharp_jpg } else { &soft_jpg };
            fs::write(dest_dir.join(format!("IMG_{:04}.JPG", idx + 1)), payload)
                .map_err(|e| format!("Failed writing benchmark JPG: {}", e))?;
            jpg_n += 1;
        }
    }

    Ok((
        cr2_n,
        jpg_n,
        "Synthetic mixed Canon CR2 + JPEG camera preview suite (640x480)".into(),
    ))
}

#[tauri::command]
pub async fn run_pipeline_benchmark(
    gpu_state: State<'_, GpuEngineState>,
    source_folder: Option<String>,
    counts: Option<Vec<usize>>,
) -> Result<BenchmarkSuiteReport, String> {
    let gpu = gpu_state.inner().clone();
    let batch_counts = counts.unwrap_or_else(|| vec![10, 100, 300]);
    let src_path = source_folder
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    tauri::async_runtime::spawn_blocking(move || {
        let workers = gpu.resolve_effective_workers();
        let (_, backend_name, profile, gpu_verified, _) = gpu.active_runtime_config();
        let thresholds = QualityThresholds::default();
        let cancel_flag = Arc::new(AtomicBool::new(false));
        let pid = std::process::id();
        let mut results = Vec::with_capacity(batch_counts.len());
        let mut final_source_label = String::new();

        for count in batch_counts {
            let safe_count = count.clamp(1, 500);
            let run_root = std::env::temp_dir().join(format!(
                "photoselect_bench_{}_{}",
                pid, safe_count
            ));
            let _ = fs::remove_dir_all(&run_root);
            let dataset_dir = run_root.join("photos");
            let cpu_cache = run_root.join("cache_cpu");
            let gpu_cache = run_root.join("cache_gpu");

            let (cr2_n, jpg_n, src_lbl) =
                prepare_benchmark_dataset(&dataset_dir, safe_count, src_path.as_deref())?;
            final_source_label = src_lbl;

            let (_, cpu_profile) = scan_folder_core_profiled(
                &dataset_dir,
                &cpu_cache,
                &thresholds,
                &cancel_flag,
                None,
                Some(workers),
                |_| {},
            )?;

            let (_, gpu_profile) = scan_folder_core_profiled(
                &dataset_dir,
                &gpu_cache,
                &thresholds,
                &cancel_flag,
                Some(&gpu),
                Some(workers),
                |_| {},
            )?;

            let _ = fs::remove_dir_all(&run_root);

            let speedup = if gpu_profile.total_wall_ms > 0.0 {
                round_2(cpu_profile.total_wall_ms / gpu_profile.total_wall_ms)
            } else {
                1.0
            };

            results.push(BenchmarkBatchResult {
                photo_count: safe_count,
                cr2_count: cr2_n,
                jpeg_count: jpg_n,
                cpu_wall_ms: cpu_profile.total_wall_ms,
                cpu_photos_per_sec: cpu_profile.photos_per_sec,
                gpu_wall_ms: gpu_profile.total_wall_ms,
                gpu_photos_per_sec: gpu_profile.photos_per_sec,
                speedup_factor: speedup,
                gpu_backend_used: gpu_profile.active_backend.clone(),
                gpu_batch_size: gpu_profile.batch_size,
                cpu_profile,
                gpu_profile,
            });
        }

        let hardware_summary = if gpu_verified {
            format!(
                "{} · {} (batch {}, {} workers)",
                backend_name,
                profile.tier.display_name(),
                profile.batch_size,
                workers
            )
        } else {
            format!(
                "CPU Fallback active ({} workers) — GPU acceleration not currently verified",
                workers
            )
        };

        let notes = "Each batch clears its thumbnail cache before both CPU-only and GPU-enabled runs so cold decode + resize + inference throughput is measured fairly across identical mixed CR2 + JPEG files.".to_string();

        Ok(BenchmarkSuiteReport {
            source_label: if final_source_label.is_empty() {
                "Mixed CR2 + JPEG Benchmark".into()
            } else {
                final_source_label
            },
            hardware_summary,
            results,
            notes,
        })
    })
    .await
    .map_err(|e| format!("Benchmark worker failed: {}", e))?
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

#[cfg(test)]
mod tests {
    use super::*;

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
            let v = if ((x / 4) + (y / 4)) % 2 == 0 { 235 } else { 25 };
            *pixel = Rgb([v, v, v]);
        }
        let mut buf = Vec::new();
        DynamicImage::ImageRgb8(img)
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Jpeg)
            .unwrap();
        buf
    }

    fn create_blurry_dark_png_bytes() -> Vec<u8> {
        let img: ImageBuffer<Rgb<u8>, Vec<u8>> = ImageBuffer::from_pixel(128, 128, Rgb([12, 12, 12]));
        let mut buf = Vec::new();
        DynamicImage::ImageRgb8(img)
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .unwrap();
        buf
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
        let valid_cr2 = build_synthetic_cr2_container(&sharp_jpg);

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
        assert!(jpg_item.duplicate_group.is_some());
        assert_eq!(jpg_item.duplicate_group, cr2_item.duplicate_group);

        let corrupt_item = items
            .iter()
            .find(|i| i.file_name == "IMG_004_CORRUPT.cr2")
            .unwrap();
        assert!(corrupt_item.is_raw);
        assert!(corrupt_item.error.is_some());
        assert!(corrupt_item.thumbnail_path.is_none());

        assert_eq!(fs::read(dir.join("IMG_003.CR2")).unwrap(), original_cr2_bytes);

        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir_all(cache);
    }

    #[test]
    fn test_profiled_pipeline_10_100_300_mixed_cr2_and_jpeg() {
        let cancelled = Arc::new(AtomicBool::new(false));
        for count in [10usize, 100, 300] {
            let dir = make_temp_dir(&format!("prof_{}", count));
            let cache = make_temp_dir(&format!("prof_cache_{}", count));
            let (cr2_n, jpg_n, _) = prepare_benchmark_dataset(&dir, count, None).unwrap();
            assert_eq!(cr2_n + jpg_n, count);

            let (items, report) = scan_folder_core_profiled(
                &dir,
                &cache,
                &QualityThresholds::default(),
                &cancelled,
                None,
                Some(2),
                |_| {},
            )
            .unwrap();

            assert_eq!(items.len(), count);
            assert_eq!(report.total_photos, count);
            assert_eq!(report.cr2_count, cr2_n);
            assert_eq!(report.standard_count, jpg_n);
            assert!(report.total_wall_ms > 0.0);
            assert!(report.photos_per_sec > 0.0);
            assert!(!report.bottleneck_stage.is_empty());

            let _ = fs::remove_dir_all(dir);
            let _ = fs::remove_dir_all(cache);
        }
    }
}
