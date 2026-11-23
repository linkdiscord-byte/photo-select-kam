use crate::gpu_engine::{evaluate_luma_f32_with_active_backend, GpuEngineState};
use image::{imageops::FilterType, DynamicImage};
use serde::{Deserialize, Serialize};
use std::time::Instant;

fn default_true() -> bool {
    true
}

fn default_similarity_threshold() -> u32 {
    6
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QualityThresholds {
    pub blur_sharpness_threshold: f64,
    pub recommended_score_threshold: f64,
    pub dark_brightness_threshold: f64,
    pub bright_brightness_threshold: f64,
    #[serde(default = "default_true")]
    pub enable_blur_detection: bool,
    #[serde(default = "default_true")]
    pub enable_exposure_analysis: bool,
    #[serde(default = "default_true")]
    pub detect_underexposed: bool,
    #[serde(default = "default_true")]
    pub detect_overexposed: bool,
    #[serde(default = "default_true")]
    pub enable_sharpness_evaluation: bool,
    #[serde(default = "default_true")]
    pub enable_similarity_detection: bool,
    #[serde(default = "default_similarity_threshold")]
    pub similarity_threshold: u32,
    #[serde(default = "default_true")]
    pub group_similar_photos: bool,
    #[serde(default = "default_true")]
    pub detect_raw_plus_jpeg_pairs: bool,
}

impl Default for QualityThresholds {
    fn default() -> Self {
        Self {
            blur_sharpness_threshold: 25.0,
            recommended_score_threshold: 60.0,
            dark_brightness_threshold: 22.0,
            bright_brightness_threshold: 82.0,
            enable_blur_detection: true,
            enable_exposure_analysis: true,
            detect_underexposed: true,
            detect_overexposed: true,
            enable_sharpness_evaluation: true,
            enable_similarity_detection: true,
            similarity_threshold: 6,
            group_similar_photos: true,
            detect_raw_plus_jpeg_pairs: true,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ImageAnalysisResult {
    pub sharpness_score: f64,
    pub brightness_score: f64,
    pub quality_score: f64,
    pub is_blurry: bool,
    pub exposure_status: String,
    pub selection_status: String,
    pub dhash: String,
}

#[derive(Debug, Clone)]
pub struct PreparedAnalysisFrame {
    pub pixels_f32: Vec<f32>,
    pub width: usize,
    pub height: usize,
    pub dhash: String,
    pub thumbnail_source: DynamicImage,
    pub preprocess_resize_ms: f64,
    pub tensor_create_ms: f64,
}

/// Downsamples a decoded image ONCE so thumbnail generation and GPU/CPU tensor evaluation
/// share work instead of resizing 24MP+ frames twice. Reuses `pooled_buf` when supplied.
pub fn prepare_analysis_frame(
    img: &DynamicImage,
    target_analysis_dim: u32,
    thumbnail_max_dim: u32,
    pooled_buf: Option<Vec<f32>>,
) -> PreparedAnalysisFrame {
    let t_resize = Instant::now();
    let stage_dim = target_analysis_dim.max(thumbnail_max_dim).max(64);
    let stage_img = if img.width() > stage_dim || img.height() > stage_dim {
        img.resize(stage_dim, stage_dim, FilterType::Triangle)
    } else {
        img.clone()
    };

    let thumbnail_source = if stage_img.width() > thumbnail_max_dim || stage_img.height() > thumbnail_max_dim {
        stage_img.resize(thumbnail_max_dim, thumbnail_max_dim, FilterType::Triangle)
    } else {
        stage_img.clone()
    };

    let analysis_img = if stage_img.width() > target_analysis_dim || stage_img.height() > target_analysis_dim {
        stage_img.resize(target_analysis_dim, target_analysis_dim, FilterType::Triangle)
    } else {
        stage_img
    };

    let dhash = compute_dhash(&thumbnail_source);
    let preprocess_resize_ms = t_resize.elapsed().as_secs_f64() * 1000.0;

    let t_tensor = Instant::now();
    let gray = analysis_img.to_luma8();
    let width = gray.width() as usize;
    let height = gray.height() as usize;
    let raw = gray.as_raw();
    let total = width * height;

    let mut pixels_f32 = pooled_buf.unwrap_or_else(|| Vec::with_capacity(total));
    pixels_f32.clear();
    if pixels_f32.capacity() < total {
        pixels_f32.reserve(total - pixels_f32.capacity());
    }
    const INV_255: f32 = 1.0 / 255.0;
    for &p in raw.iter().take(total) {
        pixels_f32.push((p as f32) * INV_255);
    }
    let tensor_create_ms = t_tensor.elapsed().as_secs_f64() * 1000.0;

    PreparedAnalysisFrame {
        pixels_f32,
        width,
        height,
        dhash,
        thumbnail_source,
        preprocess_resize_ms,
        tensor_create_ms,
    }
}

/// CPU reference implementation returning the exact same 5-element tensor metric layout as GPU:
/// `[mean_abs_lap, mean_sq_lap, mean_luma_0_to_1, dark_clipped_ratio, bright_clipped_ratio]`.
pub fn analyze_luma_cpu_metrics(pixels: &[f32], width: usize, height: usize) -> [f32; 5] {
    let total = width * height;
    if total == 0 || pixels.len() < total {
        return [0.0, 0.0, 0.0, 1.0, 0.0];
    }

    let mut sum_luma = 0.0f64;
    let mut dark_clipped = 0u64;
    let mut bright_clipped = 0u64;

    for &px in &pixels[..total] {
        sum_luma += px as f64;
        if px <= 0.0588236 {
            dark_clipped += 1;
        } else if px >= 0.960784 {
            bright_clipped += 1;
        }
    }

    let total_f = total as f64;
    let mean_luma = (sum_luma / total_f) as f32;
    let dark_ratio = (dark_clipped as f64 / total_f) as f32;
    let bright_ratio = (bright_clipped as f64 / total_f) as f32;

    if width < 3 || height < 3 {
        return [0.0, 0.0, mean_luma, dark_ratio, bright_ratio];
    }

    let mut sum_abs = 0.0f64;
    let mut sum_sq = 0.0f64;
    let mut count = 0usize;

    for y in 1..(height - 1) {
        let row_prev = (y - 1) * width;
        let row_curr = y * width;
        let row_next = (y + 1) * width;
        for x in 1..(width - 1) {
            let lap = (pixels[row_prev + x] as f64)
                + (pixels[row_next + x] as f64)
                + (pixels[row_curr + x - 1] as f64)
                + (pixels[row_curr + x + 1] as f64)
                - 4.0 * (pixels[row_curr + x] as f64);
            sum_abs += lap.abs();
            sum_sq += lap * lap;
            count += 1;
        }
    }

    if count == 0 {
        return [0.0, 0.0, mean_luma, dark_ratio, bright_ratio];
    }

    [
        (sum_abs / count as f64) as f32,
        (sum_sq / count as f64) as f32,
        mean_luma,
        dark_ratio,
        bright_ratio,
    ]
}

/// Converts the 5-metric vector produced by either GPU compute batch or CPU fallback
/// into user-facing quality scores & culling recommendations with zero redundant pixel loops.
pub fn score_from_metrics(
    metrics: [f32; 5],
    dhash: String,
    thresholds: &QualityThresholds,
) -> ImageAnalysisResult {
    // metrics[1] = mean_sq_lap on 0..1 pixel scale -> multiply by 255^2 to match 0..255 variance scale
    let laplacian_var = ((metrics[1] as f64).max(0.0)) * 255.0 * 255.0;
    let sharpness_score = ((laplacian_var.sqrt() / 22.0) * 100.0).clamp(0.0, 100.0);

    let mean_brightness = ((metrics[2] as f64) * 100.0).clamp(0.0, 100.0);
    let clipped_dark_ratio = (metrics[3] as f64).clamp(0.0, 1.0);
    let clipped_bright_ratio = (metrics[4] as f64).clamp(0.0, 1.0);

    let exposure_status = if !thresholds.enable_exposure_analysis {
        "Normal".to_string()
    } else if thresholds.detect_underexposed
        && (mean_brightness < thresholds.dark_brightness_threshold || clipped_dark_ratio > 0.65)
    {
        "Too Dark".to_string()
    } else if thresholds.detect_overexposed
        && (mean_brightness > thresholds.bright_brightness_threshold || clipped_bright_ratio > 0.55)
    {
        "Too Bright".to_string()
    } else {
        "Normal".to_string()
    };

    let is_blurry = if thresholds.enable_blur_detection {
        sharpness_score < thresholds.blur_sharpness_threshold
    } else {
        false
    };

    let dist_from_mid = (mean_brightness - 50.0).abs();
    let base_exposure_score = (100.0 - dist_from_mid * 1.4).clamp(0.0, 100.0);
    let clip_penalty = (clipped_dark_ratio.max(clipped_bright_ratio) * 40.0).clamp(0.0, 40.0);
    let exposure_score = (base_exposure_score - clip_penalty).clamp(0.0, 100.0);

    let quality_score = match (
        thresholds.enable_sharpness_evaluation,
        thresholds.enable_exposure_analysis,
    ) {
        (true, true) => (sharpness_score * 0.70 + exposure_score * 0.30).clamp(0.0, 100.0),
        (true, false) => sharpness_score.clamp(0.0, 100.0),
        (false, true) => exposure_score.clamp(0.0, 100.0),
        (false, false) => 75.0,
    };
    let selection_status =
        classify_selection(quality_score, is_blurry, &exposure_status, thresholds);

    ImageAnalysisResult {
        sharpness_score: round_1(sharpness_score),
        brightness_score: round_1(mean_brightness),
        quality_score: round_1(quality_score),
        is_blurry,
        exposure_status,
        selection_status,
        dhash,
    }
}

/// Convenience single-image entry point (uses active GPU backend if available, else CPU).
#[allow(dead_code)]
pub fn analyze_decoded_image_with_gpu(
    img: &DynamicImage,
    thresholds: &QualityThresholds,
    gpu_state: Option<&GpuEngineState>,
) -> ImageAnalysisResult {
    let frame = prepare_analysis_frame(img, 512, 400, None);
    let metrics = if let Some(gpu) = gpu_state {
        evaluate_luma_f32_with_active_backend(gpu, &frame.pixels_f32, frame.width, frame.height)
            .unwrap_or_else(|| {
                analyze_luma_cpu_metrics(&frame.pixels_f32, frame.width, frame.height)
            })
    } else {
        analyze_luma_cpu_metrics(&frame.pixels_f32, frame.width, frame.height)
    };
    score_from_metrics(metrics, frame.dhash, thresholds)
}

#[allow(dead_code)]
pub fn analyze_decoded_image(
    img: &DynamicImage,
    thresholds: &QualityThresholds,
) -> ImageAnalysisResult {
    analyze_decoded_image_with_gpu(img, thresholds, None)
}

pub fn classify_selection(
    quality_score: f64,
    is_blurry: bool,
    exposure_status: &str,
    thresholds: &QualityThresholds,
) -> String {
    if !is_blurry
        && exposure_status == "Normal"
        && quality_score >= thresholds.recommended_score_threshold
    {
        "Recommended".to_string()
    } else if is_blurry && quality_score < (thresholds.recommended_score_threshold * 0.6) {
        "Rejected".to_string()
    } else if quality_score < 32.0 {
        "Rejected".to_string()
    } else {
        "Review".to_string()
    }
}

fn compute_dhash(img: &DynamicImage) -> String {
    let small = img.resize_exact(9, 8, FilterType::Triangle).to_luma8();
    let raw = small.as_raw();
    let mut hash: u64 = 0;
    let mut bit = 0u32;

    for y in 0..8 {
        for x in 0..8 {
            let left = raw[y * 9 + x];
            let right = raw[y * 9 + x + 1];
            if left > right {
                hash |= 1u64 << bit;
            }
            bit += 1;
        }
    }

    format!("{:016x}", hash)
}

pub fn hamming_distance_hex(a: &str, b: &str) -> Option<u32> {
    let ha = u64::from_str_radix(a, 16).ok()?;
    let hb = u64::from_str_radix(b, 16).ok()?;
    Some((ha ^ hb).count_ones())
}

fn round_1(val: f64) -> f64 {
    (val * 10.0).round() / 10.0
}
