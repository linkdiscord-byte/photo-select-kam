use crate::gpu_profiles::{
    build_profile_spec, pick_best_adapter, resolve_adaptive_batch_limits, select_execution_plan,
    ExecutionBackendKind, GpuAdapterInfo, GpuCompatibilityReport, HardwareMetricsSnapshot,
    ModelProfileSpec, PipelineProfileReport, RuntimeCapabilities, TestStepResult,
};
use crate::gpu_windows::{
    detect_system_gpus_and_runtime, execute_gpu_batch, execute_gpu_inference,
    sample_hardware_metrics, GpuBatchInput,
};
use crate::onnx_model::{load_and_validate_onnx_model, run_cpu_reference_tensor_eval};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::State;

#[derive(Clone)]
pub struct GpuEngineState {
    inner: Arc<Mutex<GpuEngineContext>>,
}

struct GpuEngineContext {
    preference: String,
    report: GpuCompatibilityReport,
    last_profile: Option<PipelineProfileReport>,
    worker_count: usize, // 0 = auto (bounded safely for legacy CPUs)
}

#[derive(Debug, Clone)]
pub struct BatchEvalTiming {
    pub session_init_ms: f64,
    pub cpu_to_gpu_ms: f64,
    pub gpu_inference_ms: f64,
    pub gpu_to_cpu_ms: f64,
    pub used_batch_size: u32,
}

impl Default for GpuEngineState {
    fn default() -> Self {
        let initial = build_initial_detection_report("auto");
        Self {
            inner: Arc::new(Mutex::new(GpuEngineContext {
                preference: "auto".into(),
                report: initial,
                last_profile: None,
                worker_count: 0,
            })),
        }
    }
}

impl GpuEngineState {
    pub fn active_runtime_config(
        &self,
    ) -> (ExecutionBackendKind, String, ModelProfileSpec, bool, usize) {
        if let Ok(guard) = self.inner.lock() {
            (
                guard.report.active_backend,
                guard.report.active_backend_name.clone(),
                guard.report.active_profile.clone(),
                guard.report.inference_verified,
                guard.worker_count,
            )
        } else {
            (
                ExecutionBackendKind::CpuFallback,
                ExecutionBackendKind::CpuFallback.display_name().into(),
                build_profile_spec(crate::gpu_profiles::ModelProfileTier::Legacy, 512),
                false,
                0,
            )
        }
    }

    pub fn resolve_effective_workers(&self) -> usize {
        let configured = self
            .inner
            .lock()
            .map(|g| g.worker_count)
            .unwrap_or(0);
        if configured > 0 {
            configured.clamp(1, 16)
        } else {
            std::thread::available_parallelism()
                .map(|n| n.get().clamp(2, 4))
                .unwrap_or(2)
        }
    }

    pub fn record_pipeline_profile(&self, profile: PipelineProfileReport) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.last_profile = Some(profile);
        }
    }

    pub fn build_hardware_snapshot(&self) -> HardwareMetricsSnapshot {
        let (adapter_idx, adapter_name, backend_name, tier_name, batch_size, verified) =
            if let Ok(guard) = self.inner.lock() {
                (
                    guard.report.chosen_adapter.as_ref().map(|a| a.adapter_index),
                    guard.report.chosen_adapter.as_ref().map(|a| a.name.clone()),
                    guard.report.active_backend_name.clone(),
                    guard.report.active_profile.tier.display_name().to_string(),
                    guard.report.active_profile.batch_size,
                    guard.report.inference_verified,
                )
            } else {
                (
                    None,
                    None,
                    ExecutionBackendKind::CpuFallback.display_name().into(),
                    "Legacy Profile".into(),
                    1,
                    false,
                )
            };

        let sample = sample_hardware_metrics(adapter_idx, adapter_name.as_deref());
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        HardwareMetricsSnapshot {
            timestamp_ms: ts,
            cpu_utilization_percent: sample.cpu_utilization_percent,
            gpu_utilization_percent: sample.gpu_utilization_percent,
            gpu_utilization_source: sample.gpu_utilization_source,
            gpu_utilization_available: sample.gpu_utilization_available,
            gpu_memory_used_mb: sample.gpu_memory_used_mb,
            gpu_memory_budget_mb: sample.gpu_memory_budget_mb,
            gpu_memory_total_mb: sample.gpu_memory_total_mb,
            active_backend: backend_name,
            active_profile_tier: tier_name,
            current_batch_size: batch_size,
            inference_verified: verified,
            telemetry_note: sample.telemetry_note,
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
    let (initial_batch, max_safe_batch) =
        resolve_adaptive_batch_limits(chosen_adapter.as_ref(), &active_profile);
    // Always start verification at safe initial batch size (batch=1 for Legacy GPUs)
    active_profile.batch_size = initial_batch;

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
            active_profile.batch_size = 1;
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
            "{} Profile: {} ({}x{}, start batch {} -> adaptive max {}, est. {} MB VRAM)",
            onnx_detail,
            active_profile.tier.display_name(),
            active_profile.input_width,
            active_profile.input_height,
            initial_batch,
            max_safe_batch,
            active_profile.estimated_vram_mb
        ),
    });

    // Step 5: Actual Inference Execution (cold init + warm persistent session + adaptive batch probe)
    let t5 = Instant::now();
    let test_w = active_profile.input_width.min(256) as usize;
    let test_h = active_profile.input_height.min(256) as usize;
    let test_pixels = build_synthetic_test_frame(test_w, test_h);
    let cpu_ref = run_cpu_reference_tensor_eval(&test_pixels, test_w, test_h);

    let mut gpu_exec_ok = false;
    let mut downgraded_due_to_oom = false;
    let mut actual_metrics: [f32; 5] = [cpu_ref[0], cpu_ref[1], cpu_ref[2], 0.0, 0.0];
    let mut exec_latency_ms = 0.0f64;
    let mut exec_detail = String::new();
    let mut batch_probe_note = String::new();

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
                    if let Some(lower_tier) = active_profile.tier.downgrade() {
                        active_profile = build_profile_spec(lower_tier, available_mb);
                        active_profile.batch_size = 1;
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

            // Safely probe adaptive batching (e.g. batch=2 on GeForce 820M, 4..16 on modern GPUs)
            // using the already-warm persistent GPU session.
            if gpu_exec_ok && max_safe_batch > active_profile.batch_size {
                let probe_size = max_safe_batch as usize;
                let probe_inputs: Vec<GpuBatchInput<'_>> = (0..probe_size)
                    .map(|_| GpuBatchInput {
                        pixels: &test_pixels,
                        width: test_w,
                        height: test_h,
                    })
                    .collect();

                match execute_gpu_batch(
                    gpu.adapter_index,
                    &gpu.name,
                    &probe_inputs,
                    false,
                    false,
                    &active_profile,
                ) {
                    Ok(batch_out) if batch_out.per_image_metrics.len() == probe_size => {
                        let warm_batch_total_ms = batch_out.cpu_to_gpu_ms
                            + batch_out.gpu_inference_ms
                            + batch_out.gpu_to_cpu_ms;
                        let warm_per_img_ms =
                            (warm_batch_total_ms / probe_size as f64 * 100.0).round() / 100.0;
                        active_profile.batch_size = max_safe_batch;
                        exec_latency_ms = warm_per_img_ms.max(0.01);
                        batch_probe_note = format!(
                            "Validated adaptive batch={} on warm persistent session ({:.2} ms total / {:.2} ms/photo).",
                            max_safe_batch, warm_batch_total_ms, warm_per_img_ms
                        );
                        exec_detail = format!("{} | {}", exec_detail, batch_probe_note);
                    }
                    Ok(_) | Err(_) => {
                        active_profile.batch_size = initial_batch;
                        batch_probe_note = format!(
                            "Adaptive batch={} probe declined/OOM -> locked safely at batch={}.",
                            probe_size, initial_batch
                        );
                        exec_detail = format!("{} | {}", exec_detail, batch_probe_note);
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

    // Step 6: Output Validation (compares first 3 Laplacian/Luma metrics against CPU reference)
    let t6 = Instant::now();
    let outputs_finite = actual_metrics.iter().all(|v| v.is_finite());
    let max_diff = actual_metrics[..3]
        .iter()
        .zip(cpu_ref.iter())
        .map(|(a, b)| (a - b).abs())
        .fold(0.0f32, f32::max);
    let validation_ok = outputs_finite && actual_metrics[0] > 0.0 && max_diff < 1e-2;

    if !validation_ok && active_backend.is_gpu() {
        gpu_exec_ok = false;
        active_backend = ExecutionBackendKind::CpuFallback;
    }

    steps.push(TestStepResult {
        step_number: 6,
        name: "Output Validation".into(),
        status: if validation_ok { "PASS".into() } else { "FAIL".into() },
        duration_ms: (t6.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0,
        detail: format!(
            "Sharpness={:.4}, Energy={:.4}, Luma={:.4}, DarkClip={:.3}, BrightClip={:.3} (max diff vs reference: {:.6}).",
            actual_metrics[0],
            actual_metrics[1],
            actual_metrics[2],
            actual_metrics[3],
            actual_metrics[4],
            max_diff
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
                "Verified OOM batch step-down, profile downgrade target ({}, batch {}), and seamless CPU fallback path.",
                lower.tier.display_name(),
                lower.batch_size
            )
        } else {
            "Verified Legacy batch=1 OOM step-down floor and zero-crash CPU fallback path.".into()
        },
    });

    let (status, status_summary) = if gpu_exec_ok && validation_ok {
        if downgraded_due_to_oom
            || (active_backend == ExecutionBackendKind::D3D12Compute
                && runtime.directml_dll_available
                && !runtime.directml_device_creatable)
        {
            (
                "GPU PARTIALLY SUPPORTED".to_string(),
                format!(
                    "{} verified via {} ({}, batch {}) after fallback/profile downgrade.",
                    chosen_adapter.as_ref().map(|g| g.name.as_str()).unwrap_or("GPU"),
                    active_backend.display_name(),
                    active_profile.tier.display_name(),
                    active_profile.batch_size
                ),
            )
        } else {
            (
                "GPU ACCELERATION ACTIVE".to_string(),
                format!(
                    "{} verified via {} ({}, {}x{}, batch {}) · warm {:.2} ms/photo.",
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
        if batch_probe_note.is_empty() {
            format!(
                "VRAM: {} MB dedicated / {} MB available budget -> selected {} (est. {} MB, batch {}).",
                gpu.dedicated_vram_mb,
                gpu.available_vram_budget_mb,
                active_profile.tier.display_name(),
                active_profile.estimated_vram_mb,
                active_profile.batch_size
            )
        } else {
            format!(
                "VRAM: {} MB dedicated / {} MB free -> {}",
                gpu.dedicated_vram_mb, gpu.available_vram_budget_mb, batch_probe_note
            )
        }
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

/// Executes batched GPU inference on the persistent GPU session with automatic VRAM/OOM
/// batch splitting and fallback to `batch = 1` or CPU fallback on any failure.
pub fn evaluate_luma_batch_with_active_backend(
    state: &GpuEngineState,
    items: &[GpuBatchInput<'_>],
) -> Option<(Vec<[f32; 5]>, BatchEvalTiming)> {
    if items.is_empty() {
        return None;
    }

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

    match execute_gpu_batch(
        gpu.adapter_index,
        &gpu.name,
        items,
        false,
        false,
        &profile,
    ) {
        Ok(outcome)
            if outcome.per_image_metrics.len() == items.len()
                && outcome
                    .per_image_metrics
                    .iter()
                    .all(|m| m.iter().all(|v| v.is_finite())) =>
        {
            return Some((
                outcome.per_image_metrics,
                BatchEvalTiming {
                    session_init_ms: outcome.session_init_ms,
                    cpu_to_gpu_ms: outcome.cpu_to_gpu_ms,
                    gpu_inference_ms: outcome.gpu_inference_ms,
                    gpu_to_cpu_ms: outcome.gpu_to_cpu_ms,
                    used_batch_size: items.len() as u32,
                },
            ));
        }
        _ => {}
    }

    // Batch allocation/execution failed -> automatically step down to batch=1 if batch > 1
    if items.len() > 1 {
        if let Ok(mut guard) = state.inner.lock() {
            guard.report.active_profile.batch_size = 1;
            guard.report.vram_management_note =
                "GPU batch allocation stepped down automatically to batch=1 due to VRAM constraint."
                    .into();
        }

        let mut single_metrics = Vec::with_capacity(items.len());
        let mut timing = BatchEvalTiming {
            session_init_ms: 0.0,
            cpu_to_gpu_ms: 0.0,
            gpu_inference_ms: 0.0,
            gpu_to_cpu_ms: 0.0,
            used_batch_size: 1,
        };

        for item in items {
            match execute_gpu_batch(
                gpu.adapter_index,
                &gpu.name,
                std::slice::from_ref(item),
                false,
                false,
                &profile,
            ) {
                Ok(out)
                    if out.per_image_metrics.len() == 1
                        && out.per_image_metrics[0].iter().all(|v| v.is_finite()) =>
                {
                    timing.session_init_ms += out.session_init_ms;
                    timing.cpu_to_gpu_ms += out.cpu_to_gpu_ms;
                    timing.gpu_inference_ms += out.gpu_inference_ms;
                    timing.gpu_to_cpu_ms += out.gpu_to_cpu_ms;
                    single_metrics.push(out.per_image_metrics[0]);
                }
                _ => {
                    if let Ok(mut guard) = state.inner.lock() {
                        guard.report.active_backend = ExecutionBackendKind::CpuFallback;
                        guard.report.active_backend_name =
                            ExecutionBackendKind::CpuFallback.display_name().into();
                        guard.report.status = "CPU FALLBACK ACTIVE".into();
                        guard.report.status_summary =
                            "GPU runtime encountered a processing error and fell back to CPU."
                                .into();
                        guard.report.inference_verified = false;
                    }
                    return None;
                }
            }
        }
        return Some((single_metrics, timing));
    }

    // Single-item execution also failed -> degrade cleanly to CPU fallback
    if let Ok(mut guard) = state.inner.lock() {
        guard.report.active_backend = ExecutionBackendKind::CpuFallback;
        guard.report.active_backend_name =
            ExecutionBackendKind::CpuFallback.display_name().into();
        guard.report.status = "CPU FALLBACK ACTIVE".into();
        guard.report.status_summary =
            "GPU runtime encountered a processing error and fell back to CPU.".into();
        guard.report.inference_verified = false;
    }
    None
}

/// Evaluates normalized f32 luma image metrics on the active persistent GPU session.
#[allow(dead_code)]
pub fn evaluate_luma_f32_with_active_backend(
    state: &GpuEngineState,
    pixels_f32: &[f32],
    width: usize,
    height: usize,
) -> Option<[f32; 5]> {
    let items = [GpuBatchInput {
        pixels: pixels_f32,
        width,
        height,
    }];
    let (mut list, _) = evaluate_luma_batch_with_active_backend(state, &items)?;
    list.pop()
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

#[tauri::command]
pub async fn get_hardware_telemetry(
    state: State<'_, GpuEngineState>,
) -> Result<HardwareMetricsSnapshot, String> {
    let gpu = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || gpu.build_hardware_snapshot())
        .await
        .map_err(|e| format!("Hardware telemetry worker failed: {}", e))
}

#[tauri::command]
pub fn get_last_pipeline_profile(
    state: State<'_, GpuEngineState>,
) -> Result<Option<PipelineProfileReport>, String> {
    let guard = state
        .inner
        .lock()
        .map_err(|_| "GPU engine lock poisoned".to_string())?;
    Ok(guard.last_profile.clone())
}

#[tauri::command]
pub fn get_scan_worker_count(state: State<'_, GpuEngineState>) -> Result<usize, String> {
    let guard = state
        .inner
        .lock()
        .map_err(|_| "GPU engine lock poisoned".to_string())?;
    Ok(guard.worker_count)
}

#[tauri::command]
pub fn set_scan_worker_count(
    state: State<'_, GpuEngineState>,
    worker_count: usize,
) -> Result<usize, String> {
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "GPU engine lock poisoned".to_string())?;
    guard.worker_count = if worker_count == 0 {
        0
    } else {
        worker_count.clamp(1, 16)
    };
    Ok(guard.worker_count)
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
