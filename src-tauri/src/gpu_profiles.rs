use serde::{Deserialize, Serialize};

pub const NVIDIA_VENDOR_ID: u32 = 0x10DE;
pub const INTEL_VENDOR_ID: u32 = 0x8086;
pub const AMD_VENDOR_ID: u32 = 0x1002;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ExecutionBackendKind {
    TensorRT,
    Cuda,
    DirectML,
    D3D12Compute,
    CpuFallback,
}

impl ExecutionBackendKind {
    pub fn display_name(&self) -> &'static str {
        match self {
            Self::TensorRT => "NVIDIA TensorRT",
            Self::Cuda => "NVIDIA CUDA",
            Self::DirectML => "Windows DirectML",
            Self::D3D12Compute => "Direct3D 12 Compute",
            Self::CpuFallback => "CPU Fallback",
        }
    }

    pub fn is_gpu(&self) -> bool {
        !matches!(self, Self::CpuFallback)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ModelProfileTier {
    Legacy,
    Standard,
    HighPerformance,
}

impl ModelProfileTier {
    pub fn display_name(&self) -> &'static str {
        match self {
            Self::Legacy => "Legacy Profile",
            Self::Standard => "Standard Profile",
            Self::HighPerformance => "High Performance Profile",
        }
    }

    pub fn downgrade(&self) -> Option<Self> {
        match self {
            Self::HighPerformance => Some(Self::Standard),
            Self::Standard => Some(Self::Legacy),
            Self::Legacy => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProfileSpec {
    pub tier: ModelProfileTier,
    pub label: String,
    pub model_id: String,
    pub opset_version: u32,
    pub input_width: u32,
    pub input_height: u32,
    pub batch_size: u32,
    pub estimated_vram_mb: u64,
    pub min_compute_capability: String,
    pub precision: String,
    pub description: String,
}

pub fn build_profile_spec(tier: ModelProfileTier, available_vram_mb: u64) -> ModelProfileSpec {
    match tier {
        ModelProfileTier::Legacy => {
            let batch_size = if available_vram_mb >= 1800 { 2 } else { 1 };
            ModelProfileSpec {
                tier,
                label: "Legacy Profile (Low-VRAM / Legacy GPU)".into(),
                model_id: "photoselect-legacy-luma-v1.onnx".into(),
                opset_version: 13,
                input_width: 224,
                input_height: 224,
                batch_size,
                estimated_vram_mb: 48,
                min_compute_capability: "3.2 / D3D12 FL 11_0".into(),
                precision: "FP32".into(),
                description: "Lightweight single-channel 224x224 Laplacian + exposure graph using basic operators for 1-2 GB legacy GPUs (GeForce 820M–GTX 1050) and low-memory fallbacks.".into(),
            }
        }
        ModelProfileTier::Standard => {
            let batch_size = if available_vram_mb >= 4096 { 4 } else { 2 };
            ModelProfileSpec {
                tier,
                label: "Standard Profile (Balanced Quality & VRAM)".into(),
                model_id: "photoselect-standard-quality-v1.onnx".into(),
                opset_version: 13,
                input_width: 384,
                input_height: 384,
                batch_size,
                estimated_vram_mb: 192,
                min_compute_capability: "5.2 / D3D12 FL 11_0".into(),
                precision: "FP32 / FP16".into(),
                description: "Balanced 384x384 multi-scale edge sharpness and highlight/shadow analysis graph for 3-6 GB GPUs (GTX 1050 Ti, GTX 1650/1660, RTX 2060).".into(),
            }
        }
        ModelProfileTier::HighPerformance => {
            let high_vram = available_vram_mb >= 14000;
            ModelProfileSpec {
                tier,
                label: if high_vram {
                    "High Performance Profile (Ultra / 16GB+ VRAM)".into()
                } else {
                    "High Performance Profile (8GB+ VRAM)".into()
                },
                model_id: "photoselect-highperf-perceptual-v1.onnx".into(),
                opset_version: 15,
                input_width: if high_vram { 768 } else { 512 },
                input_height: if high_vram { 768 } else { 512 },
                batch_size: if high_vram { 16 } else { 8 },
                estimated_vram_mb: if high_vram { 896 } else { 448 },
                min_compute_capability: "7.5 / D3D12 FL 12_0".into(),
                precision: "FP16 / FP32".into(),
                description: "High-resolution 512px–768px perceptual sharpness and dynamic-range scoring graph for RTX 3060 12GB through RTX 5090.".into(),
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuAdapterInfo {
    pub adapter_index: u32,
    pub name: String,
    pub vendor_id: u32,
    pub device_id: u32,
    pub vendor_name: String,
    pub is_nvidia: bool,
    pub is_discrete: bool,
    pub is_software: bool,
    pub nvidia_architecture: String,
    pub compute_capability: Option<(u32, u32)>,
    pub compute_capability_str: String,
    pub dedicated_vram_mb: u64,
    pub shared_memory_mb: u64,
    pub available_vram_budget_mb: u64,
    pub driver_version: String,
    pub cuda_driver_version: Option<String>,
    pub d3d12_max_feature_level: Option<String>,
    pub supports_d3d12: bool,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeCapabilities {
    pub os_name: String,
    pub os_build: String,
    pub d3d12_available: bool,
    pub directml_dll_available: bool,
    pub directml_device_creatable: bool,
    pub nvml_available: bool,
    pub cuda_driver_available: bool,
    pub cuda_driver_major_minor: Option<(u32, u32)>,
    pub cuda_runtime_available: bool,
    pub tensorrt_runtime_available: bool,
    pub onnxruntime_dll_version: Option<String>,
}

impl Default for RuntimeCapabilities {
    fn default() -> Self {
        Self {
            os_name: std::env::consts::OS.to_string(),
            os_build: String::new(),
            d3d12_available: false,
            directml_dll_available: false,
            directml_device_creatable: false,
            nvml_available: false,
            cuda_driver_available: false,
            cuda_driver_major_minor: None,
            cuda_runtime_available: false,
            tensorrt_runtime_available: false,
            onnxruntime_dll_version: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendCandidateReport {
    pub backend: ExecutionBackendKind,
    pub backend_name: String,
    pub priority: u8,
    pub eligible: bool,
    pub selected: bool,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionPlan {
    pub chosen_adapter_index: Option<u32>,
    pub chosen_adapter_name: Option<String>,
    pub backend: ExecutionBackendKind,
    pub backend_name: String,
    pub profile: ModelProfileSpec,
    pub selection_reason: String,
    pub candidates: Vec<BackendCandidateReport>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestStepResult {
    pub step_number: u8,
    pub name: String,
    pub status: String, // "PASS" | "WARN" | "FAIL" | "SKIPPED"
    pub duration_ms: f64,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuCompatibilityReport {
    /// Honest status from required vocabulary:
    /// "GPU DETECTED" | "GPU ACCELERATION ACTIVE" | "GPU PARTIALLY SUPPORTED" | "GPU NOT SUPPORTED" | "CPU FALLBACK ACTIVE"
    pub status: String,
    pub status_summary: String,
    pub preference: String,
    pub active_backend: ExecutionBackendKind,
    pub active_backend_name: String,
    pub active_profile: ModelProfileSpec,
    pub adapters: Vec<GpuAdapterInfo>,
    pub chosen_adapter: Option<GpuAdapterInfo>,
    pub runtime: RuntimeCapabilities,
    pub candidates: Vec<BackendCandidateReport>,
    pub test_steps: Vec<TestStepResult>,
    pub inference_verified: bool,
    pub last_test_latency_ms: Option<f64>,
    pub onnx_model_compatible: bool,
    pub vram_management_note: String,
}

/// Known NVIDIA GeForce / Quadro / RTX GPU classification spanning GeForce 820M (CC 3.2) through RTX 5090 (CC 12.0).
/// Used alongside live driver/NVML/CUDA queries so hardware limits are respected even when CUDA driver APIs are absent or restricted.
pub fn infer_nvidia_specs_from_name(name: &str) -> (String, Option<(u32, u32)>, &'static str) {
    let lower = name.to_ascii_lowercase();

    // Blackwell (RTX 50xx) -> Compute Capability 12.0
    if lower.contains("rtx 5090")
        || lower.contains("rtx 5080")
        || lower.contains("rtx 5070")
        || lower.contains("rtx 5060")
        || lower.contains("rtx 5050")
    {
        return ("Blackwell".into(), Some((12, 0)), "12.8");
    }

    // Ada Lovelace (RTX 40xx) -> Compute Capability 8.9
    if lower.contains("rtx 4090")
        || lower.contains("rtx 4080")
        || lower.contains("rtx 4070")
        || lower.contains("rtx 4060")
        || lower.contains("rtx 4050")
    {
        return ("Ada Lovelace".into(), Some((8, 9)), "11.8");
    }

    // Ampere (RTX 30xx) -> Compute Capability 8.6
    if lower.contains("rtx 3090")
        || lower.contains("rtx 3080")
        || lower.contains("rtx 3070")
        || lower.contains("rtx 3060")
        || lower.contains("rtx 3050")
    {
        return ("Ampere".into(), Some((8, 6)), "11.1");
    }

    // Turing (RTX 20xx / GTX 16xx) -> Compute Capability 7.5
    if lower.contains("rtx 2080")
        || lower.contains("rtx 2070")
        || lower.contains("rtx 2060")
        || lower.contains("gtx 1660")
        || lower.contains("gtx 1650")
        || lower.contains("gtx 1630")
    {
        return ("Turing".into(), Some((7, 5)), "10.0");
    }

    // Pascal (GTX 10xx / GT 1030 / MX150/250/350) -> Compute Capability 6.1
    if lower.contains("gtx 1080")
        || lower.contains("gtx 1070")
        || lower.contains("gtx 1060")
        || lower.contains("gtx 1050")
        || lower.contains("gt 1030")
        || lower.contains("mx150")
        || lower.contains("mx250")
        || lower.contains("mx350")
    {
        return ("Pascal".into(), Some((6, 1)), "8.0");
    }

    // Maxwell 2.0 (GTX 950–980 Ti, 940MX/945M) -> Compute Capability 5.2
    if lower.contains("gtx 980")
        || lower.contains("gtx 970")
        || lower.contains("gtx 960")
        || lower.contains("gtx 950")
        || lower.contains("gtx 965m")
        || lower.contains("gtx 960m")
        || lower.contains("gtx 950m")
    {
        return ("Maxwell 2.0".into(), Some((5, 2)), "7.5");
    }

    // Maxwell 1.0 (GTX 750 / 750 Ti / 850M / 860M / 920MX / 930M / 940M / 840M) -> Compute Capability 5.0
    if lower.contains("gtx 750")
        || lower.contains("gtx 745")
        || lower.contains("gtx 850m")
        || lower.contains("gtx 860m")
        || lower.contains("940m")
        || lower.contains("930m")
        || lower.contains("920mx")
        || lower.contains("840m")
        || lower.contains("830m")
    {
        return ("Maxwell 1.0".into(), Some((5, 0)), "6.5");
    }

    // Kepler Legacy (GeForce 820M, 920M, GT 710/720/730/740, GTX 6xx/760/770/780)
    // Note: GeForce 820M exists in Kepler/Fermi mobile SKUs; treated explicitly as Legacy CC 3.2 per hardware baseline.
    if lower.contains("820m") || lower.contains("920m") || lower.contains("825m") {
        return ("Kepler (Legacy Mobile)".into(), Some((3, 2)), "5.0");
    }
    if lower.contains("gt 710")
        || lower.contains("gt 720")
        || lower.contains("gt 730")
        || lower.contains("gt 740")
        || lower.contains("gtx 760")
        || lower.contains("gtx 770")
        || lower.contains("gtx 780")
        || lower.contains("gtx 6")
    {
        return ("Kepler (Legacy)".into(), Some((3, 5)), "5.0");
    }

    ("NVIDIA Unknown Generation".into(), None, "11.0")
}

pub fn vendor_name_from_id(vendor_id: u32) -> String {
    match vendor_id {
        NVIDIA_VENDOR_ID => "NVIDIA".into(),
        INTEL_VENDOR_ID => "Intel".into(),
        AMD_VENDOR_ID => "AMD".into(),
        0x1414 => "Microsoft Basic Render".into(),
        _ => format!("Vendor 0x{:04X}", vendor_id),
    }
}

pub fn pick_best_adapter(adapters: &[GpuAdapterInfo]) -> Option<GpuAdapterInfo> {
    adapters
        .iter()
        .filter(|a| !a.is_software)
        .max_by_key(|a| {
            let nvidia_bonus: u64 = if a.is_nvidia { 10_000_000 } else { 0 };
            let discrete_bonus: u64 = if a.is_discrete { 5_000_000 } else { 0 };
            let dx12_bonus: u64 = if a.supports_d3d12 { 1_000_000 } else { 0 };
            nvidia_bonus + discrete_bonus + dx12_bonus + a.dedicated_vram_mb
        })
        .cloned()
}

pub fn resolve_profile_for_adapter(
    adapter: Option<&GpuAdapterInfo>,
    vram_override_mb: Option<u64>,
) -> ModelProfileSpec {
    let Some(gpu) = adapter else {
        return build_profile_spec(ModelProfileTier::Legacy, 512);
    };

    let budget_mb = vram_override_mb.unwrap_or_else(|| {
        if gpu.available_vram_budget_mb > 0 {
            gpu.available_vram_budget_mb.min(gpu.dedicated_vram_mb.max(gpu.available_vram_budget_mb))
        } else {
            gpu.dedicated_vram_mb
        }
    });

    let cc = gpu.compute_capability.unwrap_or((0, 0));

    // Legacy GPUs (820M CC 3.2, 920M-940M, GTX 750 2GB, GTX 1050 2GB) or <= 2.5 GB VRAM
    if budget_mb <= 2600 || (gpu.is_nvidia && cc < (5, 2)) {
        return build_profile_spec(ModelProfileTier::Legacy, budget_mb);
    }

    // High Performance: modern GPUs (CC >= 7.5 or non-NVIDIA discrete >= 8 GB) with >= 7.5 GB VRAM
    if budget_mb >= 7500 && (!gpu.is_nvidia || cc >= (7, 5)) {
        return build_profile_spec(ModelProfileTier::HighPerformance, budget_mb);
    }

    // Standard Profile: GTX 1050 Ti 4GB, GTX 1650/1660, RTX 2060 6GB, etc.
    build_profile_spec(ModelProfileTier::Standard, budget_mb)
}

fn check_cuda_version_compatible(
    cc: (u32, u32),
    cuda_driver: Option<(u32, u32)>,
) -> (bool, String) {
    // Modern CUDA 12+ dropped Kepler (CC 3.x) completely. Legacy Kepler uses CUDA <= 11.4 via R470.
    if cc < (5, 0) {
        return (
            false,
            format!(
                "Compute Capability {}.{} is legacy Kepler; modern CUDA runtimes dropped CC < 5.0. Use DirectML instead of forcing CUDA.",
                cc.0, cc.1
            ),
        );
    }

    let Some((drv_maj, drv_min)) = cuda_driver else {
        return (false, "NVIDIA CUDA driver (nvcuda.dll) not detected.".into());
    };

    // Blackwell (CC 12.0 / RTX 50xx) requires CUDA 12.8+
    if cc >= (12, 0) && (drv_maj, drv_min) < (12, 8) {
        return (
            false,
            format!(
                "Blackwell CC {}.{} requires CUDA 12.8+, found driver CUDA {}.{}.",
                cc.0, cc.1, drv_maj, drv_min
            ),
        );
    }

    // Ada Lovelace (CC 8.9 / RTX 40xx) requires CUDA 11.8+
    if cc >= (8, 9) && (drv_maj, drv_min) < (11, 8) {
        return (
            false,
            format!(
                "Ada Lovelace CC {}.{} requires CUDA 11.8+, found driver CUDA {}.{}.",
                cc.0, cc.1, drv_maj, drv_min
            ),
        );
    }

    // Ampere (CC 8.6 / RTX 30xx) requires CUDA 11.1+
    if cc >= (8, 6) && (drv_maj, drv_min) < (11, 1) {
        return (
            false,
            format!(
                "Ampere CC {}.{} requires CUDA 11.1+, found driver CUDA {}.{}.",
                cc.0, cc.1, drv_maj, drv_min
            ),
        );
    }

    (
        true,
        format!(
            "CUDA driver {}.{} is compatible with Compute Capability {}.{}.",
            drv_maj, drv_min, cc.0, cc.1
        ),
    )
}

/// Multi-backend selection engine.
/// Evaluates GPU model, Compute Capability, driver version, OS, available VRAM, runtime availability, and ONNX compatibility.
/// Never picks a backend solely by GPU manufacturer, and never forces modern CUDA onto legacy CC 3.2 hardware.
pub fn select_execution_plan(
    adapters: &[GpuAdapterInfo],
    runtime: &RuntimeCapabilities,
    preference: &str,
) -> ExecutionPlan {
    let chosen = pick_best_adapter(adapters);
    let profile = resolve_profile_for_adapter(chosen.as_ref(), None);
    let pref = preference.trim().to_ascii_lowercase();

    let mut candidates = Vec::new();

    let Some(gpu) = chosen.as_ref() else {
        candidates.push(BackendCandidateReport {
            backend: ExecutionBackendKind::CpuFallback,
            backend_name: ExecutionBackendKind::CpuFallback.display_name().into(),
            priority: 4,
            eligible: true,
            selected: true,
            reason: "No hardware GPU adapter detected; CPU fallback active.".into(),
        });
        return ExecutionPlan {
            chosen_adapter_index: None,
            chosen_adapter_name: None,
            backend: ExecutionBackendKind::CpuFallback,
            backend_name: ExecutionBackendKind::CpuFallback.display_name().into(),
            profile,
            selection_reason: "No compatible hardware GPU detected; running CPU fallback.".into(),
            candidates,
        };
    };

    let cc = gpu.compute_capability.unwrap_or((0, 0));
    let is_legacy_nvidia = gpu.is_nvidia && (cc < (5, 2) || gpu.dedicated_vram_mb <= 2048);

    // 1. Evaluate TensorRT (Turing CC >= 7.5 + TensorRT runtime + CUDA driver + sufficient VRAM)
    let (trt_ok, trt_reason) = if !gpu.is_nvidia {
        (false, "TensorRT requires an NVIDIA GPU.".into())
    } else if cc < (7, 5) {
        (
            false,
            format!(
                "GPU Compute Capability {} is below Turing (7.5); TensorRT skipped.",
                gpu.compute_capability_str
            ),
        )
    } else if !runtime.tensorrt_runtime_available {
        (false, "TensorRT runtime (nvinfer*.dll / ORT TensorRT EP) not installed on system.".into())
    } else {
        let (cuda_ok, cuda_msg) = check_cuda_version_compatible(cc, runtime.cuda_driver_major_minor);
        if !cuda_ok {
            (false, cuda_msg)
        } else if gpu.available_vram_budget_mb < profile.estimated_vram_mb + 256 {
            (false, "Insufficient free VRAM headroom for TensorRT engine cache.".into())
        } else {
            (true, format!("TensorRT ready for {} (CC {}).", gpu.name, gpu.compute_capability_str))
        }
    };

    // 2. Evaluate CUDA (Maxwell 2.0+ CC >= 5.2 + compatible CUDA driver + CUDA runtime DLLs)
    let (cuda_ok, cuda_reason) = if !gpu.is_nvidia {
        (false, "CUDA requires an NVIDIA GPU.".into())
    } else {
        let (ver_ok, ver_msg) = check_cuda_version_compatible(cc, runtime.cuda_driver_major_minor);
        if !ver_ok {
            (false, ver_msg)
        } else if !runtime.cuda_runtime_available {
            (
                false,
                format!(
                    "{} CUDA toolkit runtime DLLs (cudart64/ORT CUDA EP) not installed; prioritizing DirectML.",
                    ver_msg
                ),
            )
        } else {
            (true, ver_msg)
        }
    };

    // 3. Evaluate DirectML (Windows DX12 FL 11_0+ + DirectML.dll)
    let (dml_ok, dml_reason) = if !cfg!(target_os = "windows") && runtime.os_name != "windows" {
        (false, "DirectML is a Windows-only execution backend.".into())
    } else if !gpu.supports_d3d12 {
        (false, "GPU/driver does not support Direct3D 12 Feature Level 11_0+.".into())
    } else if !runtime.directml_dll_available || !runtime.directml_device_creatable {
        (false, "DirectML.dll runtime unavailable or IDMLDevice initialization failed.".into())
    } else if is_legacy_nvidia {
        (
            true,
            format!(
                "DirectML prioritizes legacy GPU {} ({}, CC {}, FL {}) without requiring modern CUDA.",
                gpu.name,
                gpu.nvidia_architecture,
                gpu.compute_capability_str,
                gpu.d3d12_max_feature_level.as_deref().unwrap_or("11_0")
            ),
        )
    } else {
        (
            true,
            format!(
                "DirectML ready via D3D12 ({}) with {} MB VRAM budget.",
                gpu.d3d12_max_feature_level.as_deref().unwrap_or("11_0"),
                gpu.available_vram_budget_mb
            ),
        )
    };

    // 4. Evaluate Direct3D 12 Compute fallback (when DirectML.dll is unavailable on older Windows 10 builds)
    let (d3d12_ok, d3d12_reason) = if !gpu.supports_d3d12 || !runtime.d3d12_available {
        (false, "Direct3D 12 device creation unavailable on current GPU/driver.".into())
    } else {
        (
            true,
            format!(
                "Direct3D 12 HLSL Compute (Shader Model 5.0, FL {}) available without external runtimes.",
                gpu.d3d12_max_feature_level.as_deref().unwrap_or("11_0")
            ),
        )
    };

    // Determine winning backend according to preference + hardware priority rules
    let chosen_backend = if pref == "cpu" {
        ExecutionBackendKind::CpuFallback
    } else if pref == "directml" {
        if dml_ok {
            ExecutionBackendKind::DirectML
        } else if d3d12_ok {
            ExecutionBackendKind::D3D12Compute
        } else {
            ExecutionBackendKind::CpuFallback
        }
    } else if pref == "cuda" {
        if cuda_ok {
            ExecutionBackendKind::Cuda
        } else if dml_ok {
            ExecutionBackendKind::DirectML
        } else if d3d12_ok {
            ExecutionBackendKind::D3D12Compute
        } else {
            ExecutionBackendKind::CpuFallback
        }
    } else if is_legacy_nvidia {
        // Legacy priority: DirectML -> D3D12 Compute -> CPU (never force modern CUDA onto CC 3.2!)
        if dml_ok {
            ExecutionBackendKind::DirectML
        } else if d3d12_ok {
            ExecutionBackendKind::D3D12Compute
        } else {
            ExecutionBackendKind::CpuFallback
        }
    } else if trt_ok {
        ExecutionBackendKind::TensorRT
    } else if dml_ok && !cuda_ok {
        ExecutionBackendKind::DirectML
    } else if cuda_ok {
        ExecutionBackendKind::Cuda
    } else if dml_ok {
        ExecutionBackendKind::DirectML
    } else if d3d12_ok {
        ExecutionBackendKind::D3D12Compute
    } else {
        ExecutionBackendKind::CpuFallback
    };

    candidates.push(BackendCandidateReport {
        backend: ExecutionBackendKind::TensorRT,
        backend_name: ExecutionBackendKind::TensorRT.display_name().into(),
        priority: 1,
        eligible: trt_ok,
        selected: chosen_backend == ExecutionBackendKind::TensorRT,
        reason: trt_reason,
    });
    candidates.push(BackendCandidateReport {
        backend: ExecutionBackendKind::DirectML,
        backend_name: ExecutionBackendKind::DirectML.display_name().into(),
        priority: if is_legacy_nvidia { 1 } else { 2 },
        eligible: dml_ok,
        selected: chosen_backend == ExecutionBackendKind::DirectML,
        reason: dml_reason,
    });
    candidates.push(BackendCandidateReport {
        backend: ExecutionBackendKind::Cuda,
        backend_name: ExecutionBackendKind::Cuda.display_name().into(),
        priority: if is_legacy_nvidia { 4 } else { 2 },
        eligible: cuda_ok,
        selected: chosen_backend == ExecutionBackendKind::Cuda,
        reason: cuda_reason,
    });
    candidates.push(BackendCandidateReport {
        backend: ExecutionBackendKind::D3D12Compute,
        backend_name: ExecutionBackendKind::D3D12Compute.display_name().into(),
        priority: 3,
        eligible: d3d12_ok,
        selected: chosen_backend == ExecutionBackendKind::D3D12Compute,
        reason: d3d12_reason,
    });
    candidates.push(BackendCandidateReport {
        backend: ExecutionBackendKind::CpuFallback,
        backend_name: ExecutionBackendKind::CpuFallback.display_name().into(),
        priority: 5,
        eligible: true,
        selected: chosen_backend == ExecutionBackendKind::CpuFallback,
        reason: "Always available multi-core CPU inference fallback.".into(),
    });

    let selection_reason = candidates
        .iter()
        .find(|c| c.selected)
        .map(|c| c.reason.clone())
        .unwrap_or_else(|| "CPU fallback selected.".into());

    ExecutionPlan {
        chosen_adapter_index: Some(gpu.adapter_index),
        chosen_adapter_name: Some(gpu.name.clone()),
        backend: chosen_backend,
        backend_name: chosen_backend.display_name().into(),
        profile,
        selection_reason,
        candidates,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareMetricsSnapshot {
    pub timestamp_ms: u64,
    pub cpu_utilization_percent: f64,
    pub gpu_utilization_percent: Option<f64>,
    pub gpu_utilization_source: String,
    pub gpu_utilization_available: bool,
    pub gpu_memory_used_mb: Option<u64>,
    pub gpu_memory_budget_mb: Option<u64>,
    pub gpu_memory_total_mb: Option<u64>,
    pub active_backend: String,
    pub active_profile_tier: String,
    pub current_batch_size: u32,
    pub inference_verified: bool,
    pub telemetry_note: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineStageTimings {
    pub cr2_decode_ms: f64,
    pub jpeg_decode_ms: f64,
    pub preprocess_resize_ms: f64,
    pub tensor_create_ms: f64,
    pub cpu_to_gpu_transfer_ms: f64,
    pub gpu_inference_ms: f64,
    pub gpu_to_cpu_transfer_ms: f64,
    pub blur_detection_ms: f64,
    pub quality_scoring_ms: f64,
    pub thumbnail_encode_ms: f64,
    pub similarity_detection_ms: f64,
    pub result_aggregation_ms: f64,
    pub ui_update_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineProfileReport {
    pub total_photos: usize,
    pub cr2_count: usize,
    pub standard_count: usize,
    pub failed_count: usize,
    pub total_wall_ms: f64,
    pub avg_ms_per_photo: f64,
    pub photos_per_sec: f64,
    pub cpu_processing_ms: f64,
    pub gpu_inference_total_ms: f64,
    pub image_decoding_total_ms: f64,
    pub active_backend: String,
    pub active_profile: String,
    pub batch_size: u32,
    pub worker_threads: usize,
    pub gpu_batches_executed: usize,
    pub gpu_photos_processed: usize,
    pub cpu_fallback_photos_processed: usize,
    pub bottleneck_stage: String,
    pub bottleneck_share_percent: f64,
    pub stages: PipelineStageTimings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkBatchResult {
    pub photo_count: usize,
    pub cr2_count: usize,
    pub jpeg_count: usize,
    pub cpu_wall_ms: f64,
    pub cpu_photos_per_sec: f64,
    pub gpu_wall_ms: f64,
    pub gpu_photos_per_sec: f64,
    pub speedup_factor: f64,
    pub gpu_backend_used: String,
    pub gpu_batch_size: u32,
    pub cpu_profile: PipelineProfileReport,
    pub gpu_profile: PipelineProfileReport,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkSuiteReport {
    pub source_label: String,
    pub hardware_summary: String,
    pub results: Vec<BenchmarkBatchResult>,
    pub notes: String,
}

/// Computes `(initial_batch_size, max_safe_batch_size)` based on profile tier and available VRAM.
/// Legacy GPUs (e.g. GeForce 820M) start safely at 1 and probe up to 2 when VRAM permits.
pub fn resolve_adaptive_batch_limits(
    adapter: Option<&GpuAdapterInfo>,
    profile: &ModelProfileSpec,
) -> (u32, u32) {
    let available_mb = adapter
        .map(|g| g.available_vram_budget_mb.max(g.dedicated_vram_mb))
        .unwrap_or(0);

    match profile.tier {
        ModelProfileTier::Legacy => {
            if available_mb >= 1024 {
                (1, 2)
            } else {
                (1, 1)
            }
        }
        ModelProfileTier::Standard => {
            if available_mb >= 4096 {
                (4, 6)
            } else {
                (2, 4)
            }
        }
        ModelProfileTier::HighPerformance => {
            if available_mb >= 14000 {
                (12, 16)
            } else {
                (8, 12)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_runtime_windows_inbox_only() -> RuntimeCapabilities {
        RuntimeCapabilities {
            os_name: "windows".into(),
            os_build: "10.0.22631".into(),
            d3d12_available: true,
            directml_dll_available: true,
            directml_device_creatable: true,
            nvml_available: true,
            cuda_driver_available: true,
            cuda_driver_major_minor: Some((11, 4)),
            cuda_runtime_available: false,
            tensorrt_runtime_available: false,
            onnxruntime_dll_version: None,
        }
    }

    fn mock_nvidia_gpu(name: &str, vram_mb: u64, cc: (u32, u32), fl: &str) -> GpuAdapterInfo {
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
            available_vram_budget_mb: vram_mb.saturating_sub(128),
            driver_version: "475.14".into(),
            cuda_driver_version: Some("11.4".into()),
            d3d12_max_feature_level: Some(fl.into()),
            supports_d3d12: true,
            notes: vec![],
        }
    }

    #[test]
    fn test_geforce_820m_uses_directml_legacy_and_never_forces_cuda() {
        let gpu_820m = mock_nvidia_gpu("NVIDIA GeForce 820M", 2048, (3, 2), "11_0");
        let mut rt = mock_runtime_windows_inbox_only();
        // Even if modern CUDA runtime DLLs exist on disk, CC 3.2 must NEVER select CUDA!
        rt.cuda_runtime_available = true;
        rt.cuda_driver_major_minor = Some((12, 4));

        let plan = select_execution_plan(&[gpu_820m], &rt, "auto");
        assert_eq!(plan.backend, ExecutionBackendKind::DirectML);
        assert_eq!(plan.profile.tier, ModelProfileTier::Legacy);
        assert_eq!(plan.profile.input_width, 224);
        assert!(plan.profile.batch_size <= 2);

        let cuda_candidate = plan
            .candidates
            .iter()
            .find(|c| c.backend == ExecutionBackendKind::Cuda)
            .unwrap();
        assert!(!cuda_candidate.eligible);
    }

    #[test]
    fn test_gtx_1050_2gb_selects_legacy_profile_and_rtx_3060_12gb_selects_high_perf() {
        let gtx_1050 = mock_nvidia_gpu("NVIDIA GeForce GTX 1050", 2048, (6, 1), "12_1");
        let rt = mock_runtime_windows_inbox_only();
        let plan_1050 = select_execution_plan(&[gtx_1050], &rt, "auto");
        assert_eq!(plan_1050.profile.tier, ModelProfileTier::Legacy);

        let rtx_3060 = mock_nvidia_gpu("NVIDIA GeForce RTX 3060", 12288, (8, 6), "12_2");
        let mut rt_modern = mock_runtime_windows_inbox_only();
        rt_modern.cuda_driver_major_minor = Some((12, 4));
        rt_modern.cuda_runtime_available = true;
        let plan_3060 = select_execution_plan(&[rtx_3060], &rt_modern, "auto");
        assert_eq!(plan_3060.backend, ExecutionBackendKind::Cuda);
        assert_eq!(plan_3060.profile.tier, ModelProfileTier::HighPerformance);
        assert_eq!(plan_3060.profile.input_width, 512);
    }

    #[test]
    fn test_rtx_5090_blackwell_requires_cuda_12_8_or_falls_back_to_directml() {
        let rtx_5090 = mock_nvidia_gpu("NVIDIA GeForce RTX 5090", 32768, (12, 0), "12_2");

        // Old CUDA 12.4 driver cannot run Blackwell CUDA -> safely picks DirectML
        let mut rt_old_drv = mock_runtime_windows_inbox_only();
        rt_old_drv.cuda_driver_major_minor = Some((12, 4));
        rt_old_drv.cuda_runtime_available = true;
        let plan_fallback = select_execution_plan(std::slice::from_ref(&rtx_5090), &rt_old_drv, "auto");
        assert_eq!(plan_fallback.backend, ExecutionBackendKind::DirectML);

        // Modern CUDA 12.8 + TensorRT selects TensorRT HighPerformance 768px
        let mut rt_blackwell = mock_runtime_windows_inbox_only();
        rt_blackwell.cuda_driver_major_minor = Some((12, 8));
        rt_blackwell.cuda_runtime_available = true;
        rt_blackwell.tensorrt_runtime_available = true;
        let plan_5090 = select_execution_plan(&[rtx_5090], &rt_blackwell, "auto");
        assert_eq!(plan_5090.backend, ExecutionBackendKind::TensorRT);
        assert_eq!(plan_5090.profile.tier, ModelProfileTier::HighPerformance);
        assert_eq!(plan_5090.profile.input_width, 768);
        assert_eq!(plan_5090.profile.batch_size, 16);
    }

    #[test]
    fn test_cpu_fallback_when_no_gpu_or_d3d12_fails() {
        let rt = RuntimeCapabilities::default();
        let plan = select_execution_plan(&[], &rt, "auto");
        assert_eq!(plan.backend, ExecutionBackendKind::CpuFallback);
    }
}
