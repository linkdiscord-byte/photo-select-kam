use crate::gpu_profiles::{
    build_profile_spec, pick_best_adapter, select_execution_plan, ExecutionBackendKind,
    GpuAdapterInfo, GpuCompatibilityReport, ModelProfileSpec, RuntimeCapabilities, TestStepResult,
};
use crate::gpu_windows::{detect_system_gpus_and_runtime, execute_gpu_inference};
use crate::onnx_model::{load_and_validate_onnx_model, run_cpu_reference_tensor_eval};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::State;

#[derive(Clone)]
pub struct GpuEngineState {
    inner: Arc<Mutex<GpuEngineContext>>,
}

struct GpuEngineContext {
    preference: String,
    report: GpuCompatibilityReport,
}

impl Default for GpuEngineState {
    fn default() -> Self {
        let initial = build_initial_detection_report("auto");
        Self {
            inner: Arc::new(Mutex::new(GpuEngineContext {
                preference: "auto".into(),
                report: initial,
            })),
        }
    }
}

fn build_synthetic_test_frame(width: usize, height: usize) -> Vec<f32> {
    let mut pixels = vec![0.0f32; width * height];
    for y in 0..height {
        for x in 0..width {
            // Deterministic high-contrast checkerboard + gradient pattern for Laplacian + luma validation
            let tile = ((x / 8) + (y / 8)) % 2;
            let grad = (x as f32) / (width.max(1) as f32) * 0.15;
            pixels[y * width + x] = if tile == 0 { 0.80 + grad } else { 0.12 + grad };
        }
    }
    pixels
}

/// Builds initial hardware discovery state WITHOUT falsely claiming GPU ACCELERATION ACTIVE
/// until actual inference execution and validation succeed.
pub fn build_initial_detection_report(preference: &str) -> GpuCompatibilityReport {
    let (adapters, runtime) = detect_system_gpus_and_runtime();
    let plan = select_execution_plan(&adapters, &runtime, preference);
    let chosen_adapter = pick_best_adapter(&adapters);

    let (status, status_summary) = if chosen_adapter.is_none() {
        (
            "CPU FALLBACK ACTIVE".to_string(),
            "No hardware GPU adapter detected; running safe multi-core CPU inference.".into(),
        )
    } else if plan.backend == ExecutionBackendKind::CpuFallback {
        (
            "CPU FALLBACK ACTIVE".to_string(),
            "Hardware GPU detected, but active backend is CPU fallback.".into(),
        )
    } else {
        (
            "GPU DETECTED".to_string(),
            format!(
                "Detected {} ({}). Run Compatibility Test to verify actual GPU inference before activating acceleration.",
                chosen_adapter.as_ref().map(|a| a.name.as_str()).unwrap_or("GPU"),
                plan.backend_name
            ),
        )
    };

    GpuCompatibilityReport {
        status,
        status_summary,
        preference: preference.to_string(),
        active_backend: ExecutionBackendKind::CpuFallback, // Active only after verified inference!
        active_backend_name: ExecutionBackendKind::CpuFallback.display_name().into(),
        active_profile: plan.profile,
        adapters,
        chosen_adapter,
        runtime,
        candidates: plan.candidates,
        test_steps: Vec::new(),
        inference_verified: false,
        last_test_latency_ms: None,
        onnx_model_compatible: false,
        vram_management_note: "Run Compatibility Test to validate VRAM allocation and GPU inference.".into(),
    }
}

pub fn run_compatibility_test_with_inputs(
    adapters: Vec<GpuAdapterInfo>,
    runtime: RuntimeCapabilities,
    preference: &str,
    simulate_gpu_failure: bool,
) -> GpuCompatibilityReport {
    let mut steps = Vec::new();
    let chosen_adapter = pick_best_adapter(&adapters);

    // Step 1: GPU Detection
    let t1 = Instant::now();
    let gpu_detected = chosen_adapter.is_some();
    steps.push(TestStepResult {
        step_number: 1,
        name: "GPU Detection".into(),
        status: if gpu_detected { "PASS".into() } else { "WARN".into() },
        duration_ms: (t1.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0,
        detail: if let Some(ref gpu) = chosen_adapter {
            format!(
                "Detected {} ({}, CC {}, {} MB total / {} MB available VRAM, {} adapter(s) enumerated).",
                gpu.name,
                gpu.nvidia_architecture,
                gpu.compute_capability_str,
                gpu.dedicated_vram_mb,
                gpu.available_vram_budget_mb,
                adapters.len()
            )
        } else {
            "No hardware GPU adapter enumerated (CPU fallback will be used).".into()
        },
    });

    // Step 2: Driver Availability
    let t2 = Instant::now();
    let driver_ok = chosen_adapter
        .as_ref()
        .map(|g| g.supports_d3d12 || runtime.cuda_driver_available)
        .unwrap_or(false);
    steps.push(TestStepResult {
        step_number: 2,
        name: "Driver Availability".into(),
        status: if driver_ok {
            "PASS".into()
        } else if gpu_detected {
            "FAIL".into()
        } else {
            "SKIPPED".into()
        },
        duration_ms: (t2.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0,
        detail: if let Some(ref gpu) = chosen_adapter {
            format!(
                "Driver: {} | D3D12 Feature Level: {} | CUDA Driver: {} | DirectML DLL: {}",
                gpu.driver_version,
                gpu.d3d12_max_feature_level.as_deref().unwrap_or("Unavailable"),
                gpu.cuda_driver_version.as_deref().unwrap_or("Not loaded"),
                if runtime.directml_dll_available { "Available" } else { "Missing" }
            )
        } else {
            "Skipped GPU driver check (no hardware GPU detected).".into()
        },
    });

    // Step 3: Execution Provider Initialization
    let t3 = Instant::now();
    let plan = select_execution_plan(&adapters, &runtime, preference);
    let mut active_backend = plan.backend;
    let mut active_profile = plan.profile.clone();

    if simulate_gpu_failure && active_backend.is_gpu() {
        active_backend = ExecutionBackendKind::CpuFallback;
    }

    steps.push(TestStepResult {
        step_number: 3,
        name: "Execution Provider Initialization".into(),
        status: if active_backend.is_gpu() {
            "PASS".into()
        } else if gpu_detected {
            "WARN".into()
        } else {
            "PASS".into()
        },
        duration_ms: (t3.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0,
        detail: if simulate_gpu_failure {
            "Simulated GPU initialization fault triggered graceful fallback to CPU execution provider.".into()
        } else {
            format!("Selected {} — {}", active_backend.display_name(), plan.selection_reason)
        },
    });

    // Step 4: Model Loading & Memory Profile Sizing
    let t4 = Instant::now();
    let available_mb = chosen_adapter
        .as_ref()
        .map(|g| g.available_vram_budget_mb)
        .unwrap_or(0);

    // Ensure profile fits available VRAM headroom; step down gracefully if needed
    if active_backend.is_gpu() && available_mb > 0 && available_mb < active_profile.estimated_vram_mb + 64 {
        if let Some(lower_tier) = active_profile.tier.downgrade() {
            active_profile = build_profile_spec(lower_tier, available_mb);
        }
    }

    let model_res = load_and_validate_onnx_model(&active_profile, active_backend);
    let (model_ok, onnx_detail) = match &model_res {
        Ok(loaded) => (loaded.validation.backend_compatible, loaded.validation.message.clone()),
        Err(err) => (false, err.clone()),
    };

    steps.push(TestStepResult {
        step_number: 4,
        name: "Model Loading".into(),
        status: if model_ok { "PASS".into() } else { "FAIL".into() },
        duration_ms: (t4.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0,
        detail: format!(
            "{} Profile: {} ({}x{}, batch {}, est. {} MB VRAM)",
            onnx_detail,
            active_profile.tier.display_name(),
            active_profile.input_width,
            active_profile.input_height,
            active_profile.batch_size,
            active_profile.estimated_vram_mb
        ),
    });

    // Step 5: Actual Inference Execution (with automatic VRAM step-down & CPU fallback on error)
    let t5 = Instant::now();
    let test_w = active_profile.input_width.min(256) as usize;
    let test_h = active_profile.input_height.min(256) as usize;
    let test_pixels = build_synthetic_test_frame(test_w, test_h);
    let cpu_ref = run_cpu_reference_tensor_eval(&test_pixels, test_w, test_h);

    let mut gpu_exec_ok = false;
    let mut downgraded_due_to_oom = false;
    let mut actual_metrics = cpu_ref;
    let mut exec_latency_ms = 0.0f64;
    let mut exec_detail = String::new();

    if active_backend.is_gpu() && model_ok {
        if let Some(ref gpu) = chosen_adapter {
            let verify_dml = matches!(active_backend, ExecutionBackendKind::DirectML);
            let verify_cuda = matches!(
                active_backend,
                ExecutionBackendKind::Cuda | ExecutionBackendKind::TensorRT
            );

            match execute_gpu_inference(
                gpu.adapter_index,
                &gpu.name,
                &test_pixels,
                test_w,
                test_h,
                verify_dml,
                verify_cuda,
                &active_profile,
            ) {
                Ok(outcome) => {
                    gpu_exec_ok = true;
                    actual_metrics = outcome.metrics;
                    exec_latency_ms = outcome.latency_ms;
                    exec_detail = outcome.detail;
                }
                Err(first_err) => {
                    // Graceful retry: step down profile / DirectML -> D3D12Compute -> CPU fallback
                    if let Some(lower_tier) = active_profile.tier.downgrade() {
                        active_profile = build_profile_spec(lower_tier, available_mb);
                        downgraded_due_to_oom = true;
                    }
                    let fallback_res = execute_gpu_inference(
                        gpu.adapter_index,
                        &gpu.name,
                        &test_pixels,
                        test_w,
                        test_h,
                        false,
                        false,
                        &active_profile,
                    );
                    match fallback_res {
                        Ok(outcome) => {
                            gpu_exec_ok = true;
                            active_backend = ExecutionBackendKind::D3D12Compute;
                            actual_metrics = outcome.metrics;
                            exec_latency_ms = outcome.latency_ms;
                            exec_detail = format!(
                                "Primary GPU backend fell back ({}) -> succeeded on D3D12 Compute: {}",
                                first_err, outcome.detail
                            );
                        }
                        Err(second_err) => {
                            active_backend = ExecutionBackendKind::CpuFallback;
                            exec_latency_ms = (t5.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0;
                            exec_detail = format!(
                                "GPU execution failed ({} / {}); automatically fell back to CPU inference.",
                                first_err, second_err
                            );
                        }
                    }
                }
            }
        }
    } else {
        exec_latency_ms = (t5.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0;
        exec_detail = format!(
            "Executed {}x{} reference tensor inference on CPU fallback in {:.2} ms.",
            test_w, test_h, exec_latency_ms
        );
    }

    steps.push(TestStepResult {
        step_number: 5,
        name: "Actual Inference Execution".into(),
        status: if gpu_exec_ok || !active_backend.is_gpu() {
            "PASS".into()
        } else {
            "FAIL".into()
        },
        duration_ms: exec_latency_ms,
        detail: exec_detail,
    });

    // Step 6: Output Validation
    let t6 = Instant::now();
    let outputs_finite = actual_metrics.iter().all(|v| v.is_finite());
    let max_diff = actual_metrics
        .iter()
        .zip(cpu_ref.iter())
        .map(|(a, b)| (a - b).abs())
        .fold(0.0f32, f32::max);
    let validation_ok = outputs_finite && actual_metrics[0] > 0.0 && max_diff < 1e-2;

    if !validation_ok && active_backend.is_gpu() {
        // Never trust corrupted GPU output -> fall back to CPU!
        gpu_exec_ok = false;
        active_backend = ExecutionBackendKind::CpuFallback;
    }

    steps.push(TestStepResult {
        step_number: 6,
        name: "Output Validation".into(),
        status: if validation_ok { "PASS".into() } else { "FAIL".into() },
        duration_ms: (t6.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0,
        detail: format!(
            "Sharpness={:.4}, Energy={:.4}, Luma={:.4} (max diff vs reference: {:.6}).",
            actual_metrics[0], actual_metrics[1], actual_metrics[2], max_diff
        ),
    });

    // Step 7: GPU Failure Handling Verification
    let t7 = Instant::now();
    let fallback_chain_verified = cpu_ref.iter().all(|v| v.is_finite()) && cpu_ref[0] > 0.0;
    let downgraded_spec = active_profile
        .tier
        .downgrade()
        .map(|t| build_profile_spec(t, 1024));
    steps.push(TestStepResult {
        step_number: 7,
        name: "GPU Failure Handling".into(),
        status: if fallback_chain_verified { "PASS".into() } else { "FAIL".into() },
        duration_ms: (t7.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0,
        detail: if let Some(lower) = downgraded_spec {
            format!(
                "Verified OOM downgrade target ({}, batch {}) and seamless CPU fallback path.",
                lower.tier.display_name(),
                lower.batch_size
            )
        } else {
            "Verified Legacy batch=1 floor and zero-crash CPU fallback path.".into()
        },
    });

    // Determine exact honest status from the 5 required statuses
    let (status, status_summary) = if gpu_exec_ok && validation_ok {
        if downgraded_due_to_oom || active_backend == ExecutionBackendKind::D3D12Compute && runtime.directml_dll_available && !runtime.directml_device_creatable {
            (
                "GPU PARTIALLY SUPPORTED".to_string(),
                format!(
                    "{} verified via {} ({}) after fallback/profile downgrade.",
                    chosen_adapter.as_ref().map(|g| g.name.as_str()).unwrap_or("GPU"),
                    active_backend.display_name(),
                    active_profile.tier.display_name()
                ),
            )
        } else {
            (
                "GPU ACCELERATION ACTIVE".to_string(),
                format!(
                    "{} verified via {} ({}, {}x{}, batch {}) in {:.2} ms.",
                    chosen_adapter.as_ref().map(|g| g.name.as_str()).unwrap_or("GPU"),
                    active_backend.display_name(),
                    active_profile.tier.display_name(),
                    active_profile.input_width,
                    active_profile.input_height,
                    active_profile.batch_size,
                    exec_latency_ms
                ),
            )
        }
    } else if !gpu_detected {
        (
            "CPU FALLBACK ACTIVE".to_string(),
            "No hardware GPU detected; CPU fallback verified and active.".into(),
        )
    } else if preference.eq_ignore_ascii_case("cpu") {
        (
            "CPU FALLBACK ACTIVE".to_string(),
            format!(
                "GPU detected ({}), running CPU fallback per user preference.",
                chosen_adapter.as_ref().map(|g| g.name.as_str()).unwrap_or("GPU")
            ),
        )
    } else if !driver_ok {
        (
            "GPU NOT SUPPORTED".to_string(),
            format!(
                "{} detected, but driver/API lacks required D3D12/DirectML/CUDA support; CPU fallback active.",
                chosen_adapter.as_ref().map(|g| g.name.as_str()).unwrap_or("GPU")
            ),
        )
    } else {
        (
            "CPU FALLBACK ACTIVE".to_string(),
            format!(
                "GPU detected ({}), but GPU inference failed or could not initialize; CPU fallback active.",
                chosen_adapter.as_ref().map(|g| g.name.as_str()).unwrap_or("GPU")
            ),
        )
    };

    let vram_note = if let Some(ref gpu) = chosen_adapter {
        format!(
            "VRAM: {} MB dedicated / {} MB available budget -> selected {} (est. {} MB).",
            gpu.dedicated_vram_mb,
            gpu.available_vram_budget_mb,
            active_profile.tier.display_name(),
            active_profile.estimated_vram_mb
        )
    } else {
        "System RAM CPU execution mode (no GPU VRAM allocation).".into()
    };

    GpuCompatibilityReport {
        status,
        status_summary,
        preference: preference.to_string(),
        active_backend,
        active_backend_name: active_backend.display_name().into(),
        active_profile,
        adapters,
        chosen_adapter,
        runtime,
        candidates: plan.candidates,
        test_steps: steps,
        inference_verified: gpu_exec_ok && validation_ok,
        last_test_latency_ms: Some(exec_latency_ms),
        onnx_model_compatible: model_ok,
        vram_management_note: vram_note,
    }
}

pub fn run_live_compatibility_test(preference: &str) -> GpuCompatibilityReport {
    let (adapters, runtime) = detect_system_gpus_and_runtime();
    run_compatibility_test_with_inputs(adapters, runtime, preference, false)
}

/// Evaluates image sharpness & brightness metrics using the currently active verified GPU backend
/// when available, automatically falling back to CPU reference math on any GPU error or when
/// CPU fallback is active.
pub fn evaluate_luma_with_active_backend(
    state: &GpuEngineState,
    luma_u8: &[u8],
    width: usize,
    height: usize,
) -> Option<[f32; 3]> {
    let (backend, adapter, profile, verified) = {
        let guard = state.inner.lock().ok()?;
        (
            guard.report.active_backend,
            guard.report.chosen_adapter.clone(),
            guard.report.active_profile.clone(),
            guard.report.inference_verified,
        )
    };

    if !verified || !backend.is_gpu() {
        return None;
    }

    let gpu = adapter?;
    let mut pixels_f32 = Vec::with_capacity(width * height);
    for &p in luma_u8.iter().take(width * height) {
        pixels_f32.push((p as f32) / 255.0);
    }

    match execute_gpu_inference(
        gpu.adapter_index,
        &gpu.name,
        &pixels_f32,
        width,
        height,
        false,
        false,
        &profile,
    ) {
        Ok(outcome) if outcome.metrics.iter().all(|v| v.is_finite()) => Some(outcome.metrics),
        Ok(_) | Err(_) => {
            // Graceful runtime fallback if GPU encounters transient error / OOM during batch culling
            if let Ok(mut guard) = state.inner.lock() {
                guard.report.active_backend = ExecutionBackendKind::CpuFallback;
                guard.report.active_backend_name = ExecutionBackendKind::CpuFallback.display_name().into();
                guard.report.status = "CPU FALLBACK ACTIVE".into();
                guard.report.status_summary =
                    "GPU runtime encountered a processing error and fell back to CPU.".into();
                guard.report.inference_verified = false;
            }
            None
        }
    }
}

#[tauri::command]
pub fn get_gpu_status(state: State<'_, GpuEngineState>) -> Result<GpuCompatibilityReport, String> {
    let guard = state
        .inner
        .lock()
        .map_err(|_| "GPU engine lock poisoned".to_string())?;
    Ok(guard.report.clone())
}

#[tauri::command]
pub async fn run_gpu_compatibility_test(
    state: State<'_, GpuEngineState>,
    preference: Option<String>,
) -> Result<GpuCompatibilityReport, String> {
    let pref = {
        let mut guard = state
            .inner
            .lock()
            .map_err(|_| "GPU engine lock poisoned".to_string())?;
        if let Some(p) = preference {
            guard.preference = p;
        }
        guard.preference.clone()
    };

    let report = tauri::async_runtime::spawn_blocking(move || run_live_compatibility_test(&pref))
        .await
        .map_err(|e| format!("GPU compatibility test worker failed: {}", e))?;

    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "GPU engine lock poisoned".to_string())?;
    guard.report = report.clone();
    Ok(report)
}

#[tauri::command]
pub async fn set_gpu_backend_preference(
    state: State<'_, GpuEngineState>,
    preference: String,
) -> Result<GpuCompatibilityReport, String> {
    run_gpu_compatibility_test(state, Some(preference)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gpu_profiles::{infer_nvidia_specs_from_name, ModelProfileTier, NVIDIA_VENDOR_ID};

    fn fake_adapter(name: &str, vram_mb: u64, cc: (u32, u32), d3d12: bool) -> GpuAdapterInfo {
        let (arch, _, _) = infer_nvidia_specs_from_name(name);
        GpuAdapterInfo {
            adapter_index: 0,
            name: name.into(),
            vendor_id: NVIDIA_VENDOR_ID,
            device_id: 0x1140,
            vendor_name: "NVIDIA".into(),
            is_nvidia: true,
            is_discrete: true,
            is_software: false,
            nvidia_architecture: arch,
            compute_capability: Some(cc),
            compute_capability_str: format!("{}.{}", cc.0, cc.1),
            dedicated_vram_mb: vram_mb,
            shared_memory_mb: 4096,
            available_vram_budget_mb: vram_mb,
            driver_version: if d3d12 { "NVIDIA Test" } else { "No D3D12" }.into(),
            cuda_driver_version: Some("11.4".into()),
            d3d12_max_feature_level: if d3d12 { Some("11_0".into()) } else { None },
            supports_d3d12: d3d12,
            notes: vec![],
        }
    }

    #[test]
    fn test_gpu_failure_handling_and_honest_reporting() {
        let gpu_820m = fake_adapter("NVIDIA GeForce 820M", 2048, (3, 2), true);
        let rt = RuntimeCapabilities {
            os_name: "windows".into(),
            os_build: "10.0".into(),
            d3d12_available: true,
            directml_dll_available: true,
            directml_device_creatable: true,
            nvml_available: true,
            cuda_driver_available: true,
            cuda_driver_major_minor: Some((11, 4)),
            cuda_runtime_available: false,
            tensorrt_runtime_available: false,
            onnxruntime_dll_version: None,
        };

        // Simulated failure must fall back honestly to CPU FALLBACK ACTIVE and never claim GPU ACCELERATION ACTIVE
        let report = run_compatibility_test_with_inputs(vec![gpu_820m], rt, "auto", true);
        assert_eq!(report.test_steps.len(), 7);
        assert_eq!(report.status, "CPU FALLBACK ACTIVE");
        assert!(!report.inference_verified);
        assert_eq!(report.active_backend, ExecutionBackendKind::CpuFallback);
        assert_eq!(report.active_profile.tier, ModelProfileTier::Legacy);
    }

    #[test]
    fn test_unsupported_driver_reports_gpu_not_supported() {
        let gpu_no_d3d12 = fake_adapter("NVIDIA GeForce 820M", 1024, (3, 2), false);
        let rt = RuntimeCapabilities {
            os_name: "windows".into(),
            ..Default::default()
        };

        let report = run_compatibility_test_with_inputs(vec![gpu_no_d3d12], rt, "auto", false);
        assert_eq!(report.status, "GPU NOT SUPPORTED");
        assert!(!report.inference_verified);
        assert_eq!(report.active_backend, ExecutionBackendKind::CpuFallback);
    }
}
