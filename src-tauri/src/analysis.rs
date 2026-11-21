use image::{imageops::FilterType, DynamicImage};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QualityThresholds {
    pub blur_sharpness_threshold: f64,
    pub recommended_score_threshold: f64,
    pub dark_brightness_threshold: f64,
    pub bright_brightness_threshold: f64,
}

impl Default for QualityThresholds {
    fn default() -> Self {
        Self {
            blur_sharpness_threshold: 25.0,
            recommended_score_threshold: 60.0,
            dark_brightness_threshold: 22.0,
            bright_brightness_threshold: 82.0,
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

use crate::gpu_engine::{evaluate_luma_with_active_backend, GpuEngineState};

/// Analyzes a decoded photograph (JPEG, PNG, WebP, or decoded CR2 preview) for sharpness (blur detection),
/// brightness/exposure, perceptual dHash, and overall quality score for best-photo selection.
/// When verified GPU acceleration is active, offloads Laplacian/luminance evaluation to the active GPU backend
/// with automatic per-image fallback to CPU.
pub fn analyze_decoded_image_with_gpu(
    img: &DynamicImage,
    thresholds: &QualityThresholds,
    gpu_state: Option<&GpuEngineState>,
) -> ImageAnalysisResult {
    if let Some(gpu) = gpu_state {
        let analysis_img = if img.width() > 512 || img.height() > 512 {
            img.resize(512, 512, FilterType::Triangle)
        } else {
            img.clone()
        };
        let gray = analysis_img.to_luma8();
        let w = gray.width() as usize;
        let h = gray.height() as usize;
        let pixels = gray.as_raw();

        if let Some(gpu_metrics) = evaluate_luma_with_active_backend(gpu, pixels, w, h) {
            // gpu_metrics = [mean_abs_lap, mean_sq_lap, mean_luma_0_to_1]
            // Laplacian variance on 0..255 pixel scale = (mean_sq_lap * 255^2)
            let laplacian_var = (gpu_metrics[1] as f64) * 255.0 * 255.0;
            let sharpness_score = ((laplacian_var.sqrt() / 22.0) * 100.0).clamp(0.0, 100.0);
            let (mean_brightness, clipped_dark_ratio, clipped_bright_ratio) =
                compute_exposure_metrics(pixels);

            let exposure_status = if mean_brightness < thresholds.dark_brightness_threshold
                || clipped_dark_ratio > 0.65
            {
                "Too Dark".to_string()
            } else if mean_brightness > thresholds.bright_brightness_threshold
                || clipped_bright_ratio > 0.55
            {
                "Too Bright".to_string()
            } else {
                "Normal".to_string()
            };

            let is_blurry = sharpness_score < thresholds.blur_sharpness_threshold;
            let dist_from_mid = (mean_brightness - 50.0).abs();
            let base_exposure_score = (100.0 - dist_from_mid * 1.4).clamp(0.0, 100.0);
            let clip_penalty =
                (clipped_dark_ratio.max(clipped_bright_ratio) * 40.0).clamp(0.0, 40.0);
            let exposure_score = (base_exposure_score - clip_penalty).clamp(0.0, 100.0);
            let quality_score = (sharpness_score * 0.70 + exposure_score * 0.30).clamp(0.0, 100.0);
            let selection_status =
                classify_selection(quality_score, is_blurry, &exposure_status, thresholds);
            let dhash = compute_dhash(&analysis_img);

            return ImageAnalysisResult {
                sharpness_score: round_1(sharpness_score),
                brightness_score: round_1(mean_brightness),
                quality_score: round_1(quality_score),
                is_blurry,
                exposure_status,
                selection_status,
                dhash,
            };
        }
    }

    analyze_decoded_image(img, thresholds)
}

/// Analyzes a decoded photograph (JPEG, PNG, WebP, or decoded CR2 preview) for sharpness (blur detection),
/// brightness/exposure, perceptual dHash, and overall quality score for best-photo selection.
pub fn analyze_decoded_image(
    img: &DynamicImage,
    thresholds: &QualityThresholds,
) -> ImageAnalysisResult {
    // Downsample to a consistent max 512px frame so scoring is fast, low-RAM, and fair across resolutions
    let analysis_img = if img.width() > 512 || img.height() > 512 {
        img.resize(512, 512, FilterType::Triangle)
    } else {
        img.clone()
    };

    let gray = analysis_img.to_luma8();
    let w = gray.width() as usize;
    let h = gray.height() as usize;
    let pixels = gray.as_raw();

    let laplacian_var = compute_laplacian_variance(pixels, w, h);
    // Map Laplacian variance onto a transparent 0..100 scale:
    // ~0..40 very blurry, ~80..250 moderate, ~400+ crisp/sharp.
    let sharpness_score = ((laplacian_var.sqrt() / 22.0) * 100.0).clamp(0.0, 100.0);

    let (mean_brightness, clipped_dark_ratio, clipped_bright_ratio) =
        compute_exposure_metrics(pixels);

    let exposure_status = if mean_brightness < thresholds.dark_brightness_threshold
        || clipped_dark_ratio > 0.65
    {
        "Too Dark".to_string()
    } else if mean_brightness > thresholds.bright_brightness_threshold
        || clipped_bright_ratio > 0.55
    {
        "Too Bright".to_string()
    } else {
        "Normal".to_string()
    };

    let is_blurry = sharpness_score < thresholds.blur_sharpness_threshold;

    // Exposure score peaks near balanced midtone brightness (~50), penalizes extreme clipping
    let dist_from_mid = (mean_brightness - 50.0).abs();
    let base_exposure_score = (100.0 - dist_from_mid * 1.4).clamp(0.0, 100.0);
    let clip_penalty = (clipped_dark_ratio.max(clipped_bright_ratio) * 40.0).clamp(0.0, 40.0);
    let exposure_score = (base_exposure_score - clip_penalty).clamp(0.0, 100.0);

    // Weighted overall technical quality score (sharpness 70%, exposure 30%)
    let quality_score = (sharpness_score * 0.70 + exposure_score * 0.30).clamp(0.0, 100.0);

    let selection_status = classify_selection(
        quality_score,
        is_blurry,
        &exposure_status,
        thresholds,
    );

    let dhash = compute_dhash(&analysis_img);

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

fn compute_laplacian_variance(pixels: &[u8], width: usize, height: usize) -> f64 {
    if width < 3 || height < 3 || pixels.len() < width * height {
        return 0.0;
    }

    let mut sum = 0.0f64;
    let mut sum_sq = 0.0f64;
    let mut count = 0usize;

    for y in 1..(height - 1) {
        let row_prev = (y - 1) * width;
        let row_curr = y * width;
        let row_next = (y + 1) * width;
        for x in 1..(width - 1) {
            let top = pixels[row_prev + x] as f64;
            let bottom = pixels[row_next + x] as f64;
            let left = pixels[row_curr + x - 1] as f64;
            let right = pixels[row_curr + x + 1] as f64;
            let center = pixels[row_curr + x] as f64;

            let lap = top + bottom + left + right - 4.0 * center;
            sum += lap;
            sum_sq += lap * lap;
            count += 1;
        }
    }

    if count == 0 {
        return 0.0;
    }

    let mean = sum / (count as f64);
    (sum_sq / (count as f64) - mean * mean).max(0.0)
}

fn compute_exposure_metrics(pixels: &[u8]) -> (f64, f64, f64) {
    if pixels.is_empty() {
        return (0.0, 1.0, 0.0);
    }

    let mut sum = 0u64;
    let mut dark_clipped = 0u64;
    let mut bright_clipped = 0u64;

    for &p in pixels {
        sum += p as u64;
        if p <= 15 {
            dark_clipped += 1;
        } else if p >= 245 {
            bright_clipped += 1;
        }
    }

    let total = pixels.len() as f64;
    let mean_pct = ((sum as f64 / total) / 255.0) * 100.0;
    let dark_ratio = dark_clipped as f64 / total;
    let bright_ratio = bright_clipped as f64 / total;

    (mean_pct, dark_ratio, bright_ratio)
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
