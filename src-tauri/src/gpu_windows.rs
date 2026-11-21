use crate::gpu_profiles::{
    GpuAdapterInfo, ModelProfileSpec, RuntimeCapabilities,
};

#[derive(Debug, Clone)]
pub struct GpuExecutionOutcome {
    pub metrics: [f32; 5], // [mean_abs_lap, mean_sq_lap, mean_luma, dark_clipped_ratio, bright_clipped_ratio]
    pub latency_ms: f64,
    pub dml_device_verified: bool,
    pub cuda_verified: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Copy)]
pub struct GpuBatchInput<'a> {
    pub pixels: &'a [f32],
    pub width: usize,
    pub height: usize,
}

#[derive(Debug, Clone)]
pub struct BatchGpuOutcome {
    pub per_image_metrics: Vec<[f32; 5]>,
    pub session_init_ms: f64,
    pub cpu_to_gpu_ms: f64,
    pub gpu_inference_ms: f64,
    pub gpu_to_cpu_ms: f64,
    pub dml_device_verified: bool,
    pub cuda_verified: bool,
    pub detail: String,
}

#[derive(Debug, Clone)]
pub struct SystemTelemetrySample {
    pub cpu_utilization_percent: f64,
    pub gpu_utilization_percent: Option<f64>,
    pub gpu_utilization_source: String,
    pub gpu_utilization_available: bool,
    pub gpu_memory_used_mb: Option<u64>,
    pub gpu_memory_budget_mb: Option<u64>,
    pub gpu_memory_total_mb: Option<u64>,
    pub telemetry_note: String,
}

#[cfg(target_os = "windows")]
mod imp {
    use super::*;
    use crate::gpu_profiles::{
        infer_nvidia_specs_from_name, vendor_name_from_id, NVIDIA_VENDOR_ID,
    };
    use std::ffi::{c_char, c_int, c_uint, c_void, CStr};
    use std::mem::ManuallyDrop;
    use std::sync::{Mutex, OnceLock};
    use std::time::Instant;
    use windows::core::{Interface, GUID, HRESULT, HSTRING, PCSTR, PCWSTR};
    use windows::Win32::Foundation::{CloseHandle, FreeLibrary, FILETIME, HANDLE, HMODULE, WAIT_OBJECT_0};
    use windows::Win32::Graphics::Direct3D::Fxc::D3DCompile;
    use windows::Win32::Graphics::Direct3D::{
        ID3DBlob, D3D_FEATURE_LEVEL, D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_11_1,
        D3D_FEATURE_LEVEL_12_0, D3D_FEATURE_LEVEL_12_1, D3D_FEATURE_LEVEL_12_2,
    };
    use windows::Win32::Graphics::Direct3D12::{
        D3D12CreateDevice, D3D12SerializeRootSignature, ID3D12CommandAllocator,
        ID3D12CommandList, ID3D12CommandQueue, ID3D12Device, ID3D12Fence,
        ID3D12GraphicsCommandList, ID3D12PipelineState, ID3D12Resource, ID3D12RootSignature,
        D3D12_COMMAND_LIST_TYPE_DIRECT, D3D12_COMMAND_QUEUE_DESC,
        D3D12_COMMAND_QUEUE_FLAG_NONE, D3D12_COMPUTE_PIPELINE_STATE_DESC, D3D12_FENCE_FLAG_NONE,
        D3D12_HEAP_FLAG_NONE, D3D12_HEAP_PROPERTIES, D3D12_HEAP_TYPE_DEFAULT,
        D3D12_HEAP_TYPE_READBACK, D3D12_HEAP_TYPE_UPLOAD, D3D12_RESOURCE_BARRIER,
        D3D12_RESOURCE_BARRIER_0, D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES,
        D3D12_RESOURCE_BARRIER_FLAG_NONE, D3D12_RESOURCE_BARRIER_TYPE_TRANSITION,
        D3D12_RESOURCE_DESC, D3D12_RESOURCE_DIMENSION_BUFFER, D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS,
        D3D12_RESOURCE_FLAG_NONE, D3D12_RESOURCE_STATES, D3D12_RESOURCE_STATE_COMMON,
        D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_STATE_COPY_SOURCE,
        D3D12_RESOURCE_STATE_GENERIC_READ, D3D12_RESOURCE_STATE_UNORDERED_ACCESS,
        D3D12_RESOURCE_TRANSITION_BARRIER, D3D12_ROOT_DESCRIPTOR, D3D12_ROOT_PARAMETER,
        D3D12_ROOT_PARAMETER_0, D3D12_ROOT_PARAMETER_TYPE_UAV, D3D12_ROOT_SIGNATURE_DESC,
        D3D12_ROOT_SIGNATURE_FLAG_NONE, D3D12_SHADER_BYTECODE, D3D12_SHADER_VISIBILITY_ALL,
        D3D12_TEXTURE_LAYOUT_ROW_MAJOR, D3D_ROOT_SIGNATURE_VERSION_1,
    };
    use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_UNKNOWN, DXGI_SAMPLE_DESC};
    use windows::Win32::Graphics::Dxgi::{
        CreateDXGIFactory1, IDXGIAdapter1, IDXGIAdapter3, IDXGIFactory4,
        DXGI_ADAPTER_DESC1, DXGI_ADAPTER_FLAG_SOFTWARE, DXGI_ERROR_NOT_FOUND,
        DXGI_MEMORY_SEGMENT_GROUP_LOCAL, DXGI_QUERY_VIDEO_MEMORY_INFO,
    };
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    use windows::Win32::System::Threading::{
        CreateEventW, GetSystemTimes, WaitForSingleObject, INFINITE,
    };

    struct DynamicDll(HMODULE);

    impl DynamicDll {
        unsafe fn load(candidates: &[&str]) -> Option<Self> {
            for name in candidates {
                let wide = HSTRING::from(*name);
                if let Ok(hmod) = LoadLibraryW(PCWSTR(wide.as_ptr())) {
                    if !hmod.is_invalid() {
                        return Some(Self(hmod));
                    }
                }
            }
            None
        }

        unsafe fn get_proc<T>(&self, symbol: &CStr) -> Option<T> {
            let proc_addr = GetProcAddress(self.0, PCSTR(symbol.as_ptr() as *const u8))?;
            Some(std::mem::transmute_copy(&proc_addr))
        }
    }

    impl Drop for DynamicDll {
        fn drop(&mut self) {
            unsafe {
                let _ = FreeLibrary(self.0);
            }
        }
    }

    #[repr(C)]
    struct NvmlMemory {
        total: u64,
        free: u64,
        used: u64,
    }

    struct NvmlProbe {
        driver_version: Option<String>,
        devices: Vec<NvmlDeviceData>,
    }

    struct NvmlDeviceData {
        name: String,
        total_vram_mb: u64,
        free_vram_mb: u64,
        compute_capability: Option<(u32, u32)>,
    }

    fn probe_nvml() -> Option<NvmlProbe> {
        unsafe {
            let dll = DynamicDll::load(&[
                "nvml.dll",
                r"C:\Windows\System32\nvml.dll",
                r"C:\Program Files\NVIDIA Corporation\NVSMI\nvml.dll",
            ])?;

            type FnInit = unsafe extern "C" fn() -> c_int;
            type FnShutdown = unsafe extern "C" fn() -> c_int;
            type FnDriverVer = unsafe extern "C" fn(*mut c_char, c_uint) -> c_int;
            type FnDevCount = unsafe extern "C" fn(*mut c_uint) -> c_int;
            type FnDevHandle = unsafe extern "C" fn(c_uint, *mut *mut c_void) -> c_int;
            type FnDevName = unsafe extern "C" fn(*mut c_void, *mut c_char, c_uint) -> c_int;
            type FnDevMem = unsafe extern "C" fn(*mut c_void, *mut NvmlMemory) -> c_int;
            type FnDevCC = unsafe extern "C" fn(*mut c_void, *mut c_int, *mut c_int) -> c_int;

            let init: FnInit = dll.get_proc(c"nvmlInit_v2")?;
            let shutdown: FnShutdown = dll.get_proc(c"nvmlShutdown")?;
            if init() != 0 {
                return None;
            }

            let mut driver_version = None;
            if let Some(get_drv) = dll.get_proc::<FnDriverVer>(c"nvmlSystemGetDriverVersion") {
                let mut buf = [0u8; 96];
                if get_drv(buf.as_mut_ptr() as *mut c_char, buf.len() as c_uint) == 0 {
                    if let Ok(s) = CStr::from_ptr(buf.as_ptr() as *const c_char).to_str() {
                        driver_version = Some(s.trim().to_string());
                    }
                }
            }

            let mut devices = Vec::new();
            let mut count: c_uint = 0;
            if let (Some(get_count), Some(get_handle)) = (
                dll.get_proc::<FnDevCount>(c"nvmlDeviceGetCount_v2"),
                dll.get_proc::<FnDevHandle>(c"nvmlDeviceGetHandleByIndex_v2"),
            ) {
                if get_count(&mut count) == 0 {
                    let get_name = dll.get_proc::<FnDevName>(c"nvmlDeviceGetName");
                    let get_mem = dll.get_proc::<FnDevMem>(c"nvmlDeviceGetMemoryInfo");
                    let get_cc = dll.get_proc::<FnDevCC>(c"nvmlDeviceGetCudaComputeCapability");

                    for i in 0..count {
                        let mut handle: *mut c_void = std::ptr::null_mut();
                        if get_handle(i, &mut handle) != 0 || handle.is_null() {
                            continue;
                        }

                        let mut name = String::new();
                        if let Some(f) = get_name {
                            let mut buf = [0u8; 128];
                            if f(handle, buf.as_mut_ptr() as *mut c_char, buf.len() as c_uint) == 0 {
                                if let Ok(s) = CStr::from_ptr(buf.as_ptr() as *const c_char).to_str() {
                                    name = s.trim().to_string();
                                }
                            }
                        }

                        let mut total_vram_mb = 0;
                        let mut free_vram_mb = 0;
                        if let Some(f) = get_mem {
                            let mut mem = NvmlMemory { total: 0, free: 0, used: 0 };
                            if f(handle, &mut mem) == 0 {
                                total_vram_mb = mem.total / (1024 * 1024);
                                free_vram_mb = mem.free / (1024 * 1024);
                            }
                        }

                        let mut compute_capability = None;
                        if let Some(f) = get_cc {
                            let mut maj: c_int = 0;
                            let mut min: c_int = 0;
                            if f(handle, &mut maj, &mut min) == 0 && maj > 0 {
                                compute_capability = Some((maj as u32, min.max(0) as u32));
                            }
                        }

                        devices.push(NvmlDeviceData {
                            name,
                            total_vram_mb,
                            free_vram_mb,
                            compute_capability,
                        });
                    }
                }
            }

            let _ = shutdown();
            Some(NvmlProbe {
                driver_version,
                devices,
            })
        }
    }

    struct CudaDriverProbe {
        cuda_driver_major_minor: (u32, u32),
        devices: Vec<(String, Option<(u32, u32)>, u64)>,
    }

    fn probe_cuda_driver() -> Option<CudaDriverProbe> {
        unsafe {
            let dll = DynamicDll::load(&["nvcuda.dll", r"C:\Windows\System32\nvcuda.dll"])?;

            type FnCuInit = unsafe extern "system" fn(c_uint) -> c_int;
            type FnCuDriverGetVersion = unsafe extern "system" fn(*mut c_int) -> c_int;
            type FnCuDeviceGetCount = unsafe extern "system" fn(*mut c_int) -> c_int;
            type FnCuDeviceGet = unsafe extern "system" fn(*mut c_int, c_int) -> c_int;
            type FnCuDeviceGetName = unsafe extern "system" fn(*mut c_char, c_int, c_int) -> c_int;
            type FnCuDeviceGetAttribute =
                unsafe extern "system" fn(*mut c_int, c_int, c_int) -> c_int;
            type FnCuDeviceTotalMem = unsafe extern "system" fn(*mut usize, c_int) -> c_int;

            let cu_init: FnCuInit = dll.get_proc(c"cuInit")?;
            if cu_init(0) != 0 {
                return None;
            }

            let mut raw_ver: c_int = 0;
            if let Some(get_ver) = dll.get_proc::<FnCuDriverGetVersion>(c"cuDriverGetVersion") {
                let _ = get_ver(&mut raw_ver);
            }
            if raw_ver <= 0 {
                return None;
            }
            let maj = (raw_ver / 1000) as u32;
            let min = ((raw_ver % 1000) / 10) as u32;

            let mut devices = Vec::new();
            let mut count: c_int = 0;
            if let (Some(get_count), Some(get_dev)) = (
                dll.get_proc::<FnCuDeviceGetCount>(c"cuDeviceGetCount"),
                dll.get_proc::<FnCuDeviceGet>(c"cuDeviceGet"),
            ) {
                if get_count(&mut count) == 0 {
                    let get_name = dll.get_proc::<FnCuDeviceGetName>(c"cuDeviceGetName");
                    let get_attr = dll.get_proc::<FnCuDeviceGetAttribute>(c"cuDeviceGetAttribute");
                    let get_mem = dll.get_proc::<FnCuDeviceTotalMem>(c"cuDeviceTotalMem_v2");

                    for i in 0..count {
                        let mut dev: c_int = 0;
                        if get_dev(&mut dev, i) != 0 {
                            continue;
                        }
                        let mut name = String::new();
                        if let Some(f) = get_name {
                            let mut buf = [0u8; 128];
                            if f(buf.as_mut_ptr() as *mut c_char, buf.len() as c_int, dev) == 0 {
                                if let Ok(s) = CStr::from_ptr(buf.as_ptr() as *const c_char).to_str() {
                                    name = s.trim().to_string();
                                }
                            }
                        }

                        // CU_DEVICE_ATTRIBUTE_COMPUTE_CAPABILITY_MAJOR = 75, MINOR = 76
                        let mut cc = None;
                        if let Some(f) = get_attr {
                            let mut cmaj: c_int = 0;
                            let mut cmin: c_int = 0;
                            if f(&mut cmaj, 75, dev) == 0 && f(&mut cmin, 76, dev) == 0 && cmaj > 0 {
                                cc = Some((cmaj as u32, cmin.max(0) as u32));
                            }
                        }

                        let mut total_mb = 0u64;
                        if let Some(f) = get_mem {
                            let mut bytes: usize = 0;
                            if f(&mut bytes, dev) == 0 {
                                total_mb = (bytes as u64) / (1024 * 1024);
                            }
                        }

                        devices.push((name, cc, total_mb));
                    }
                }
            }

            Some(CudaDriverProbe {
                cuda_driver_major_minor: (maj, min),
                devices,
            })
        }
    }

    fn probe_directml_on_device(d3d12_device: &ID3D12Device) -> (bool, bool) {
        unsafe {
            let Some(dll) =
                DynamicDll::load(&["DirectML.dll", r"C:\Windows\System32\DirectML.dll"])
            else {
                return (false, false);
            };

            type FnDmlCreateDevice = unsafe extern "system" fn(
                *mut c_void,
                u32,
                *const GUID,
                *mut *mut c_void,
            ) -> HRESULT;

            let Some(create_fn) = dll.get_proc::<FnDmlCreateDevice>(c"DMLCreateDevice") else {
                return (true, false);
            };

            let mut unk_ptr: *mut c_void = std::ptr::null_mut();
            let hr = create_fn(
                d3d12_device.as_raw(),
                0,
                &windows::core::IUnknown::IID,
                &mut unk_ptr,
            );
            if hr.is_ok() && !unk_ptr.is_null() {
                let _owned = windows::core::IUnknown::from_raw(unk_ptr);
                (true, true)
            } else {
                (true, false)
            }
        }
    }

    fn probe_d3d12_max_feature_level(adapter: &IDXGIAdapter1) -> Option<String> {
        let levels: [(D3D_FEATURE_LEVEL, &str); 5] = [
            (D3D_FEATURE_LEVEL_12_2, "12_2"),
            (D3D_FEATURE_LEVEL_12_1, "12_1"),
            (D3D_FEATURE_LEVEL_12_0, "12_0"),
            (D3D_FEATURE_LEVEL_11_1, "11_1"),
            (D3D_FEATURE_LEVEL_11_0, "11_0"),
        ];

        unsafe {
            for (lvl, label) in levels {
                let hr = D3D12CreateDevice(
                    adapter,
                    lvl,
                    std::ptr::null_mut::<Option<ID3D12Device>>(),
                );
                if hr.is_ok() {
                    return Some(label.to_string());
                }
            }
        }
        None
    }

    fn probe_onnx_runtime_dll() -> Option<String> {
        unsafe {
            let dll = DynamicDll::load(&["onnxruntime.dll"])?;
            #[repr(C)]
            struct OrtApiBase {
                get_api: *const c_void,
                get_version_string: unsafe extern "system" fn() -> *const c_char,
            }
            type FnOrtGetApiBase = unsafe extern "system" fn() -> *const OrtApiBase;
            let get_base: FnOrtGetApiBase = dll.get_proc(c"OrtGetApiBase")?;
            let base = get_base();
            if base.is_null() {
                return Some("Detected (unknown version)".into());
            }
            let ver_ptr = ((*base).get_version_string)();
            if ver_ptr.is_null() {
                return Some("Detected".into());
            }
            Some(CStr::from_ptr(ver_ptr).to_string_lossy().into_owned())
        }
    }

    pub fn detect_system_gpus_and_runtime() -> (Vec<GpuAdapterInfo>, RuntimeCapabilities) {
        let nvml = probe_nvml();
        let cuda_drv = probe_cuda_driver();

        let cuda_runtime_available = unsafe {
            DynamicDll::load(&[
                "onnxruntime_providers_cuda.dll",
                "cudart64_12.dll",
                "cudart64_110.dll",
            ])
            .is_some()
        };
        let tensorrt_runtime_available = unsafe {
            DynamicDll::load(&[
                "onnxruntime_providers_tensorrt.dll",
                "nvinfer_10.dll",
                "nvinfer.dll",
            ])
            .is_some()
        };
        let ort_version = probe_onnx_runtime_dll();

        let mut adapters = Vec::new();
        let mut any_d3d12 = false;
        let mut dml_dll_ok = unsafe {
            DynamicDll::load(&["DirectML.dll", r"C:\Windows\System32\DirectML.dll"]).is_some()
        };
        let mut dml_dev_ok = false;

        unsafe {
            if let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory4>() {
                let mut idx = 0u32;
                loop {
                    let adapter = match factory.EnumAdapters1(idx) {
                        Ok(a) => a,
                        Err(e) if e.code() == DXGI_ERROR_NOT_FOUND => break,
                        Err(_) => break,
                    };

                    if let Ok(desc) = adapter.GetDesc1() {
                        let name_len = desc
                            .Description
                            .iter()
                            .position(|&c| c == 0)
                            .unwrap_or(desc.Description.len());
                        let name = String::from_utf16_lossy(&desc.Description[..name_len])
                            .trim()
                            .to_string();

                        let is_software = (desc.Flags & (DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32)) != 0
                            || desc.VendorId == 0x1414;
                        let is_nvidia = desc.VendorId == NVIDIA_VENDOR_ID;
                        let dedicated_vram_mb = (desc.DedicatedVideoMemory as u64) / (1024 * 1024);
                        let shared_memory_mb = (desc.SharedSystemMemory as u64) / (1024 * 1024);
                        let is_discrete = !is_software && dedicated_vram_mb >= 512;

                        let mut available_vram_budget_mb = dedicated_vram_mb;
                        if let Ok(adapter3) = adapter.cast::<IDXGIAdapter3>() {
                            let mut mem_info = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
                            if adapter3
                                .QueryVideoMemoryInfo(
                                    0,
                                    DXGI_MEMORY_SEGMENT_GROUP_LOCAL,
                                    &mut mem_info,
                                )
                                .is_ok()
                                && mem_info.Budget > 0
                            {
                                let budget_mb = mem_info.Budget / (1024 * 1024);
                                let used_mb = mem_info.CurrentUsage / (1024 * 1024);
                                available_vram_budget_mb = budget_mb.saturating_sub(used_mb);
                            }
                        }

                        let d3d12_fl = if !is_software {
                            probe_d3d12_max_feature_level(&adapter)
                        } else {
                            None
                        };
                        let supports_d3d12 = d3d12_fl.is_some();

                        if supports_d3d12 && !is_software {
                            any_d3d12 = true;
                            let mut probe_dev: Option<ID3D12Device> = None;
                            if D3D12CreateDevice(&adapter, D3D_FEATURE_LEVEL_11_0, &mut probe_dev)
                                .is_ok()
                            {
                                if let Some(dev) = probe_dev {
                                    let (dll_found, dev_created) = probe_directml_on_device(&dev);
                                    dml_dll_ok |= dll_found;
                                    dml_dev_ok |= dev_created;
                                }
                            }
                        }

                        let (mut arch, mut cc, _) = if is_nvidia {
                            infer_nvidia_specs_from_name(&name)
                        } else {
                            (vendor_name_from_id(desc.VendorId), None, "")
                        };

                        let mut driver_version = if supports_d3d12 {
                            "Windows WDDM D3D12 Ready".to_string()
                        } else {
                            "No D3D12 FL 11_0+ driver".to_string()
                        };
                        let mut notes = Vec::new();

                        if is_nvidia {
                            if let Some(ref nv) = nvml {
                                if let Some(drv) = &nv.driver_version {
                                    driver_version = format!("NVIDIA {}", drv);
                                }
                                if let Some(nv_dev) = nv.devices.iter().find(|d| {
                                    d.name.eq_ignore_ascii_case(&name)
                                        || name.to_ascii_lowercase().contains(&d.name.to_ascii_lowercase())
                                }) {
                                    if let Some(real_cc) = nv_dev.compute_capability {
                                        cc = Some(real_cc);
                                    }
                                    if nv_dev.free_vram_mb > 0 {
                                        available_vram_budget_mb =
                                            available_vram_budget_mb.min(nv_dev.free_vram_mb);
                                    }
                                }
                            }
                            if let Some(ref cd) = cuda_drv {
                                if let Some(cd_dev) = cd.devices.iter().find(|d| {
                                    d.0.eq_ignore_ascii_case(&name)
                                        || name.to_ascii_lowercase().contains(&d.0.to_ascii_lowercase())
                                }) {
                                    if cc.is_none() {
                                        cc = cd_dev.1;
                                    }
                                }
                            }
                            if let Some((maj, min)) = cc {
                                if maj == 3 && min <= 2 && arch.contains("Unknown") {
                                    arch = "Kepler (Legacy)".into();
                                }
                                if (maj, min) < (5, 0) {
                                    notes.push(
                                        "Legacy Compute Capability < 5.0: modern CUDA 12+ unsupported; DirectML prioritized."
                                            .into(),
                                    );
                                }
                            }
                        }

                        let compute_capability_str = cc
                            .map(|(a, b)| format!("{}.{}", a, b))
                            .unwrap_or_else(|| "N/A".into());

                        adapters.push(GpuAdapterInfo {
                            adapter_index: idx,
                            name,
                            vendor_id: desc.VendorId,
                            device_id: desc.DeviceId,
                            vendor_name: vendor_name_from_id(desc.VendorId),
                            is_nvidia,
                            is_discrete,
                            is_software,
                            nvidia_architecture: arch,
                            compute_capability: cc,
                            compute_capability_str,
                            dedicated_vram_mb,
                            shared_memory_mb,
                            available_vram_budget_mb,
                            driver_version,
                            cuda_driver_version: cuda_drv
                                .as_ref()
                                .map(|c| format!("{}.{}", c.cuda_driver_major_minor.0, c.cuda_driver_major_minor.1)),
                            d3d12_max_feature_level: d3d12_fl,
                            supports_d3d12,
                            notes,
                        });
                    }

                    idx += 1;
                }
            }
        }

        let runtime = RuntimeCapabilities {
            os_name: "windows".into(),
            os_build: "Windows Desktop (DXGI/WDDM)".into(),
            d3d12_available: any_d3d12,
            directml_dll_available: dml_dll_ok,
            directml_device_creatable: dml_dev_ok,
            nvml_available: nvml.is_some(),
            cuda_driver_available: cuda_drv.is_some(),
            cuda_driver_major_minor: cuda_drv.map(|c| c.cuda_driver_major_minor),
            cuda_runtime_available,
            tensorrt_runtime_available,
            onnxruntime_dll_version: ort_version,
        };

        (adapters, runtime)
    }

    const LAPLACIAN_BATCH_HLSL: &str = r#"
RWStructuredBuffer<float> InputBuf : register(u0);
RWStructuredBuffer<float> OutputBuf : register(u1);

[numthreads(64, 1, 1)]
void CSMain(uint3 DTid : SV_DispatchThreadID) {
    uint batch_count = (uint)InputBuf[0];
    uint max_h = (uint)InputBuf[1];
    uint y = DTid.x;
    uint batch_idx = DTid.y;

    if (batch_idx >= batch_count) return;

    uint meta_base = 4 + batch_idx * 4;
    uint width = (uint)InputBuf[meta_base + 0];
    uint height = (uint)InputBuf[meta_base + 1];
    uint pixel_base = (uint)InputBuf[meta_base + 2];

    if (y >= height) return;

    float row_luma = 0.0;
    float row_dark_clip = 0.0;
    float row_bright_clip = 0.0;
    for (uint lx = 0; lx < width; lx++) {
        float px = InputBuf[pixel_base + y * width + lx];
        row_luma += px;
        if (px <= 0.0588236) {
            row_dark_clip += 1.0;
        } else if (px >= 0.960784) {
            row_bright_clip += 1.0;
        }
    }

    float row_abs_lap = 0.0;
    float row_sq_lap = 0.0;
    if (y >= 1 && y + 1 < height && width >= 3) {
        for (uint x = 1; x + 1 < width; x++) {
            float top = InputBuf[pixel_base + (y - 1) * width + x];
            float bottom = InputBuf[pixel_base + (y + 1) * width + x];
            float left = InputBuf[pixel_base + y * width + (x - 1)];
            float right = InputBuf[pixel_base + y * width + (x + 1)];
            float center = InputBuf[pixel_base + y * width + x];
            float lap = top + bottom + left + right - 4.0 * center;
            row_abs_lap += abs(lap);
            row_sq_lap += lap * lap;
        }
    }

    uint out_idx = (batch_idx * max_h + y) * 5;
    OutputBuf[out_idx + 0] = row_abs_lap;
    OutputBuf[out_idx + 1] = row_sq_lap;
    OutputBuf[out_idx + 2] = row_luma;
    OutputBuf[out_idx + 3] = row_dark_clip;
    OutputBuf[out_idx + 4] = row_bright_clip;
}
"#;

    fn make_buffer_resource(
        device: &ID3D12Device,
        heap_type: windows::Win32::Graphics::Direct3D12::D3D12_HEAP_TYPE,
        size_bytes: u64,
        initial_state: D3D12_RESOURCE_STATES,
        flags: windows::Win32::Graphics::Direct3D12::D3D12_RESOURCE_FLAGS,
    ) -> Result<ID3D12Resource, String> {
        let heap_props = D3D12_HEAP_PROPERTIES {
            Type: heap_type,
            ..Default::default()
        };
        let desc = D3D12_RESOURCE_DESC {
            Dimension: D3D12_RESOURCE_DIMENSION_BUFFER,
            Alignment: 0,
            Width: size_bytes.max(256),
            Height: 1,
            DepthOrArraySize: 1,
            MipLevels: 1,
            Format: DXGI_FORMAT_UNKNOWN,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Layout: D3D12_TEXTURE_LAYOUT_ROW_MAJOR,
            Flags: flags,
        };

        let mut res: Option<ID3D12Resource> = None;
        unsafe {
            device
                .CreateCommittedResource(
                    &heap_props,
                    D3D12_HEAP_FLAG_NONE,
                    &desc,
                    initial_state,
                    None,
                    &mut res,
                )
                .map_err(|e| format!("GPU memory allocation failed ({} bytes): {}", size_bytes, e))?;
        }
        res.ok_or_else(|| "D3D12 CreateCommittedResource returned None".to_string())
    }

    fn transition_resource(
        cmd_list: &ID3D12GraphicsCommandList,
        resource: &ID3D12Resource,
        before: D3D12_RESOURCE_STATES,
        after: D3D12_RESOURCE_STATES,
    ) {
        let mut barriers = [D3D12_RESOURCE_BARRIER {
            Type: D3D12_RESOURCE_BARRIER_TYPE_TRANSITION,
            Flags: D3D12_RESOURCE_BARRIER_FLAG_NONE,
            Anonymous: D3D12_RESOURCE_BARRIER_0 {
                Transition: ManuallyDrop::new(D3D12_RESOURCE_TRANSITION_BARRIER {
                    pResource: ManuallyDrop::new(Some(resource.clone())),
                    StateBefore: before,
                    StateAfter: after,
                    Subresource: D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES,
                }),
            },
        }];
        unsafe {
            cmd_list.ResourceBarrier(&barriers);
            let inner = ManuallyDrop::take(&mut barriers[0].Anonymous.Transition);
            drop(ManuallyDrop::into_inner(inner.pResource));
        }
    }

    struct FenceEventHandle(HANDLE);
    unsafe impl Send for FenceEventHandle {}
    unsafe impl Sync for FenceEventHandle {}

    impl Drop for FenceEventHandle {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }

    struct PersistentGpuSession {
        adapter_index: u32,
        adapter_name: String,
        device: ID3D12Device,
        root_sig: ID3D12RootSignature,
        pso: ID3D12PipelineState,
        cmd_queue: ID3D12CommandQueue,
        cmd_alloc: ID3D12CommandAllocator,
        cmd_list: ID3D12GraphicsCommandList,
        fence: ID3D12Fence,
        fence_value: u64,
        event: FenceEventHandle,
        dml_verified: bool,
        cuda_verified: bool,
        upload_buf: ID3D12Resource,
        gpu_in_buf: ID3D12Resource,
        gpu_out_buf: ID3D12Resource,
        readback_buf: ID3D12Resource,
        in_capacity_bytes: u64,
        out_capacity_bytes: u64,
    }

    static PERSISTENT_GPU_SESSION: OnceLock<Mutex<Option<PersistentGpuSession>>> = OnceLock::new();

    impl PersistentGpuSession {
        fn create(
            adapter_index: u32,
            adapter_name: &str,
            verify_dml: bool,
            verify_cuda: bool,
            initial_in_bytes: u64,
            initial_out_bytes: u64,
        ) -> Result<Self, String> {
            unsafe {
                let factory: IDXGIFactory4 = CreateDXGIFactory1()
                    .map_err(|e| format!("Failed to create DXGI factory: {}", e))?;
                let adapter: IDXGIAdapter1 = factory
                    .EnumAdapters1(adapter_index)
                    .map_err(|e| format!("Failed to bind DXGI adapter {}: {}", adapter_index, e))?;

                let mut device_opt: Option<ID3D12Device> = None;
                D3D12CreateDevice(&adapter, D3D_FEATURE_LEVEL_11_0, &mut device_opt)
                    .map_err(|e| format!("D3D12CreateDevice failed on '{}': {}", adapter_name, e))?;
                let device = device_opt.ok_or_else(|| "D3D12 device was null".to_string())?;

                let (dll_ok, dev_ok) = probe_directml_on_device(&device);
                if verify_dml && (!dll_ok || !dev_ok) {
                    return Err("DirectML device creation (DMLCreateDevice) failed on selected GPU".into());
                }
                let dml_verified = dll_ok && dev_ok;

                let cuda_verified = if verify_cuda {
                    verify_cuda_memory_transfer(adapter_name)
                } else {
                    false
                };

                let mut cs_blob: Option<ID3DBlob> = None;
                let mut err_blob: Option<ID3DBlob> = None;
                let hr = D3DCompile(
                    LAPLACIAN_BATCH_HLSL.as_ptr() as *const c_void,
                    LAPLACIAN_BATCH_HLSL.len(),
                    PCSTR::null(),
                    None,
                    None,
                    PCSTR(c"CSMain".as_ptr() as *const u8),
                    PCSTR(c"cs_5_0".as_ptr() as *const u8),
                    0,
                    0,
                    &mut cs_blob,
                    Some(&mut err_blob),
                );
                if let Err(e) = hr {
                    let msg = err_blob
                        .map(|b| {
                            let slice = std::slice::from_raw_parts(
                                b.GetBufferPointer() as *const u8,
                                b.GetBufferSize(),
                            );
                            String::from_utf8_lossy(slice).into_owned()
                        })
                        .unwrap_or_else(|| e.to_string());
                    return Err(format!("HLSL compute shader compile failed: {}", msg));
                }
                let cs_blob = cs_blob.ok_or_else(|| "Compiled shader blob was null".to_string())?;

                let root_params = [
                    D3D12_ROOT_PARAMETER {
                        ParameterType: D3D12_ROOT_PARAMETER_TYPE_UAV,
                        Anonymous: D3D12_ROOT_PARAMETER_0 {
                            Descriptor: D3D12_ROOT_DESCRIPTOR {
                                ShaderRegister: 0,
                                RegisterSpace: 0,
                            },
                        },
                        ShaderVisibility: D3D12_SHADER_VISIBILITY_ALL,
                    },
                    D3D12_ROOT_PARAMETER {
                        ParameterType: D3D12_ROOT_PARAMETER_TYPE_UAV,
                        Anonymous: D3D12_ROOT_PARAMETER_0 {
                            Descriptor: D3D12_ROOT_DESCRIPTOR {
                                ShaderRegister: 1,
                                RegisterSpace: 0,
                            },
                        },
                        ShaderVisibility: D3D12_SHADER_VISIBILITY_ALL,
                    },
                ];

                let rs_desc = D3D12_ROOT_SIGNATURE_DESC {
                    NumParameters: root_params.len() as u32,
                    pParameters: root_params.as_ptr(),
                    NumStaticSamplers: 0,
                    pStaticSamplers: std::ptr::null(),
                    Flags: D3D12_ROOT_SIGNATURE_FLAG_NONE,
                };

                let mut rs_blob: Option<ID3DBlob> = None;
                D3D12SerializeRootSignature(
                    &rs_desc,
                    D3D_ROOT_SIGNATURE_VERSION_1,
                    &mut rs_blob,
                    None,
                )
                .map_err(|e| format!("Root signature serialization failed: {}", e))?;
                let rs_blob = rs_blob.ok_or_else(|| "Root signature blob was null".to_string())?;
                let rs_bytes = std::slice::from_raw_parts(
                    rs_blob.GetBufferPointer() as *const u8,
                    rs_blob.GetBufferSize(),
                );
                let root_sig: ID3D12RootSignature = device
                    .CreateRootSignature(0, rs_bytes)
                    .map_err(|e| format!("CreateRootSignature failed: {}", e))?;

                let mut pso_desc = D3D12_COMPUTE_PIPELINE_STATE_DESC {
                    pRootSignature: ManuallyDrop::new(Some(root_sig.clone())),
                    CS: D3D12_SHADER_BYTECODE {
                        pShaderBytecode: cs_blob.GetBufferPointer(),
                        BytecodeLength: cs_blob.GetBufferSize(),
                    },
                    ..Default::default()
                };
                let pso_res: Result<ID3D12PipelineState, _> =
                    device.CreateComputePipelineState(&pso_desc);
                drop(ManuallyDrop::take(&mut pso_desc.pRootSignature));
                let pso = pso_res.map_err(|e| format!("CreateComputePipelineState failed: {}", e))?;

                let queue_desc = D3D12_COMMAND_QUEUE_DESC {
                    Type: D3D12_COMMAND_LIST_TYPE_DIRECT,
                    Flags: D3D12_COMMAND_QUEUE_FLAG_NONE,
                    ..Default::default()
                };
                let cmd_queue: ID3D12CommandQueue = device
                    .CreateCommandQueue(&queue_desc)
                    .map_err(|e| format!("CreateCommandQueue failed: {}", e))?;
                let cmd_alloc: ID3D12CommandAllocator = device
                    .CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT)
                    .map_err(|e| format!("CreateCommandAllocator failed: {}", e))?;
                let cmd_list: ID3D12GraphicsCommandList = device
                    .CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT, &cmd_alloc, Some(&pso))
                    .map_err(|e| format!("CreateCommandList failed: {}", e))?;
                cmd_list
                    .Close()
                    .map_err(|e| format!("Failed closing initial command list: {}", e))?;

                let fence: ID3D12Fence = device
                    .CreateFence(0, D3D12_FENCE_FLAG_NONE)
                    .map_err(|e| format!("CreateFence failed: {}", e))?;
                let event = CreateEventW(None, false, false, None)
                    .map_err(|e| format!("CreateEventW failed: {}", e))?;

                let in_cap = initial_in_bytes.max(512 * 512 * 4);
                let out_cap = initial_out_bytes.max(64 * 1024);
                let (upload_buf, gpu_in_buf) = Self::alloc_in_buffers(&device, in_cap)?;
                let (gpu_out_buf, readback_buf) = Self::alloc_out_buffers(&device, out_cap)?;

                Ok(Self {
                    adapter_index,
                    adapter_name: adapter_name.to_string(),
                    device,
                    root_sig,
                    pso,
                    cmd_queue,
                    cmd_alloc,
                    cmd_list,
                    fence,
                    fence_value: 0,
                    event: FenceEventHandle(event),
                    dml_verified,
                    cuda_verified,
                    upload_buf,
                    gpu_in_buf,
                    gpu_out_buf,
                    readback_buf,
                    in_capacity_bytes: in_cap,
                    out_capacity_bytes: out_cap,
                })
            }
        }

        fn alloc_in_buffers(
            device: &ID3D12Device,
            bytes: u64,
        ) -> Result<(ID3D12Resource, ID3D12Resource), String> {
            let upload = make_buffer_resource(
                device,
                D3D12_HEAP_TYPE_UPLOAD,
                bytes,
                D3D12_RESOURCE_STATE_GENERIC_READ,
                D3D12_RESOURCE_FLAG_NONE,
            )?;
            let gpu_in = make_buffer_resource(
                device,
                D3D12_HEAP_TYPE_DEFAULT,
                bytes,
                D3D12_RESOURCE_STATE_COMMON,
                D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS,
            )?;
            Ok((upload, gpu_in))
        }

        fn alloc_out_buffers(
            device: &ID3D12Device,
            bytes: u64,
        ) -> Result<(ID3D12Resource, ID3D12Resource), String> {
            let gpu_out = make_buffer_resource(
                device,
                D3D12_HEAP_TYPE_DEFAULT,
                bytes,
                D3D12_RESOURCE_STATE_COMMON,
                D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS,
            )?;
            let readback = make_buffer_resource(
                device,
                D3D12_HEAP_TYPE_READBACK,
                bytes,
                D3D12_RESOURCE_STATE_COPY_DEST,
                D3D12_RESOURCE_FLAG_NONE,
            )?;
            Ok((gpu_out, readback))
        }

        fn ensure_capacity(&mut self, required_in: u64, required_out: u64) -> Result<(), String> {
            if required_in > self.in_capacity_bytes {
                let next_in = required_in.saturating_mul(5) / 4;
                let (upload, gpu_in) = Self::alloc_in_buffers(&self.device, next_in)?;
                self.upload_buf = upload;
                self.gpu_in_buf = gpu_in;
                self.in_capacity_bytes = next_in;
            }
            if required_out > self.out_capacity_bytes {
                let next_out = required_out.saturating_mul(5) / 4;
                let (gpu_out, readback) = Self::alloc_out_buffers(&self.device, next_out)?;
                self.gpu_out_buf = gpu_out;
                self.readback_buf = readback;
                self.out_capacity_bytes = next_out;
            }
            Ok(())
        }

        fn dispatch_batch(&mut self, items: &[GpuBatchInput<'_>]) -> Result<BatchGpuOutcome, String> {
            let batch_count = items.len();
            if batch_count == 0 {
                return Err("Empty GPU batch".into());
            }

            let mut max_h = 0usize;
            let mut total_pixels = 0usize;
            for item in items {
                if item.width < 3 || item.height < 3 || item.pixels.len() < item.width * item.height {
                    return Err("Invalid image tensor dimensions in GPU batch".into());
                }
                max_h = max_h.max(item.height);
                total_pixels += item.width * item.height;
            }

            let header_floats = 4 + batch_count * 4;
            let input_floats = header_floats + total_pixels;
            let input_bytes = (input_floats * std::mem::size_of::<f32>()) as u64;
            let output_floats = batch_count * max_h * 5;
            let output_bytes = (output_floats * std::mem::size_of::<f32>()) as u64;

            self.ensure_capacity(input_bytes, output_bytes)?;

            unsafe {
                // Stage A: CPU-to-GPU upload mapping & contiguous batch packing
                let t_up = Instant::now();
                let mut mapped_ptr: *mut c_void = std::ptr::null_mut();
                self.upload_buf
                    .Map(0, None, Some(&mut mapped_ptr))
                    .map_err(|e| format!("Failed mapping GPU upload buffer: {}", e))?;
                let dst_slice = std::slice::from_raw_parts_mut(mapped_ptr as *mut f32, input_floats);
                dst_slice[0] = batch_count as f32;
                dst_slice[1] = max_h as f32;
                dst_slice[2] = 0.0;
                dst_slice[3] = 0.0;

                let mut cursor = header_floats;
                for (b_idx, item) in items.iter().enumerate() {
                    let meta_base = 4 + b_idx * 4;
                    let pix_len = item.width * item.height;
                    dst_slice[meta_base] = item.width as f32;
                    dst_slice[meta_base + 1] = item.height as f32;
                    dst_slice[meta_base + 2] = cursor as f32;
                    dst_slice[meta_base + 3] = 0.0;
                    dst_slice[cursor..cursor + pix_len].copy_from_slice(&item.pixels[..pix_len]);
                    cursor += pix_len;
                }
                self.upload_buf.Unmap(0, None);
                let cpu_to_gpu_ms = t_up.elapsed().as_secs_f64() * 1000.0;

                // Stage B: GPU command list dispatch & fence completion
                let t_gpu = Instant::now();
                self.cmd_alloc
                    .Reset()
                    .map_err(|e| format!("CommandAllocator Reset failed: {}", e))?;
                self.cmd_list
                    .Reset(&self.cmd_alloc, Some(&self.pso))
                    .map_err(|e| format!("CommandList Reset failed: {}", e))?;

                transition_resource(
                    &self.cmd_list,
                    &self.gpu_in_buf,
                    D3D12_RESOURCE_STATE_COMMON,
                    D3D12_RESOURCE_STATE_COPY_DEST,
                );
                self.cmd_list.CopyBufferRegion(&self.gpu_in_buf, 0, &self.upload_buf, 0, input_bytes);
                transition_resource(
                    &self.cmd_list,
                    &self.gpu_in_buf,
                    D3D12_RESOURCE_STATE_COPY_DEST,
                    D3D12_RESOURCE_STATE_UNORDERED_ACCESS,
                );
                transition_resource(
                    &self.cmd_list,
                    &self.gpu_out_buf,
                    D3D12_RESOURCE_STATE_COMMON,
                    D3D12_RESOURCE_STATE_UNORDERED_ACCESS,
                );

                self.cmd_list.SetComputeRootSignature(&self.root_sig);
                self.cmd_list
                    .SetComputeRootUnorderedAccessView(0, self.gpu_in_buf.GetGPUVirtualAddress());
                self.cmd_list
                    .SetComputeRootUnorderedAccessView(1, self.gpu_out_buf.GetGPUVirtualAddress());

                let groups_x = ((max_h as u32) + 63) / 64;
                self.cmd_list.Dispatch(groups_x.max(1), batch_count as u32, 1);

                transition_resource(
                    &self.cmd_list,
                    &self.gpu_out_buf,
                    D3D12_RESOURCE_STATE_UNORDERED_ACCESS,
                    D3D12_RESOURCE_STATE_COPY_SOURCE,
                );
                self.cmd_list
                    .CopyBufferRegion(&self.readback_buf, 0, &self.gpu_out_buf, 0, output_bytes);
                transition_resource(
                    &self.cmd_list,
                    &self.gpu_out_buf,
                    D3D12_RESOURCE_STATE_COPY_SOURCE,
                    D3D12_RESOURCE_STATE_COMMON,
                );
                transition_resource(
                    &self.cmd_list,
                    &self.gpu_in_buf,
                    D3D12_RESOURCE_STATE_UNORDERED_ACCESS,
                    D3D12_RESOURCE_STATE_COMMON,
                );

                self.cmd_list
                    .Close()
                    .map_err(|e| format!("Failed closing GPU command list: {}", e))?;

                let list_base: ID3D12CommandList = self
                    .cmd_list
                    .cast()
                    .map_err(|e| format!("Command list cast failed: {}", e))?;
                self.cmd_queue.ExecuteCommandLists(&[Some(list_base)]);

                self.fence_value += 1;
                let target_fence = self.fence_value;
                self.cmd_queue
                    .Signal(&self.fence, target_fence)
                    .map_err(|e| format!("GPU fence Signal failed: {}", e))?;
                if self.fence.GetCompletedValue() < target_fence {
                    self.fence
                        .SetEventOnCompletion(target_fence, self.event.0)
                        .map_err(|e| format!("GPU SetEventOnCompletion failed: {}", e))?;
                    let wait = WaitForSingleObject(self.event.0, INFINITE);
                    if wait != WAIT_OBJECT_0 {
                        return Err("Timed out waiting for GPU inference completion".into());
                    }
                }
                let gpu_inference_ms = t_gpu.elapsed().as_secs_f64() * 1000.0;

                // Stage C: GPU-to-CPU readback & row reduction
                let t_down = Instant::now();
                let mut out_ptr: *mut c_void = std::ptr::null_mut();
                self.readback_buf
                    .Map(0, None, Some(&mut out_ptr))
                    .map_err(|e| format!("Failed mapping GPU readback buffer: {}", e))?;
                let out_slice = std::slice::from_raw_parts(out_ptr as *const f32, output_floats);

                let mut per_image_metrics = Vec::with_capacity(batch_count);
                for (b_idx, item) in items.iter().enumerate() {
                    let mut sum_abs = 0.0f64;
                    let mut sum_sq = 0.0f64;
                    let mut sum_luma = 0.0f64;
                    let mut sum_dark = 0.0f64;
                    let mut sum_bright = 0.0f64;

                    for y in 0..item.height {
                        let base = (b_idx * max_h + y) * 5;
                        sum_abs += out_slice[base] as f64;
                        sum_sq += out_slice[base + 1] as f64;
                        sum_luma += out_slice[base + 2] as f64;
                        sum_dark += out_slice[base + 3] as f64;
                        sum_bright += out_slice[base + 4] as f64;
                    }

                    let inner_count = ((item.width - 2) * (item.height - 2)) as f64;
                    let total_count = (item.width * item.height) as f64;
                    per_image_metrics.push([
                        (sum_abs / inner_count) as f32,
                        (sum_sq / inner_count) as f32,
                        (sum_luma / total_count) as f32,
                        (sum_dark / total_count) as f32,
                        (sum_bright / total_count) as f32,
                    ]);
                }
                self.readback_buf.Unmap(0, None);
                let gpu_to_cpu_ms = t_down.elapsed().as_secs_f64() * 1000.0;

                Ok(BatchGpuOutcome {
                    per_image_metrics,
                    session_init_ms: 0.0,
                    cpu_to_gpu_ms,
                    gpu_inference_ms,
                    gpu_to_cpu_ms,
                    dml_device_verified: self.dml_verified,
                    cuda_verified: self.cuda_verified,
                    detail: format!(
                        "Executed batch={} on persistent session '{}' (upload {:.2}ms, kernel {:.2}ms, readback {:.2}ms).",
                        batch_count, self.adapter_name, cpu_to_gpu_ms, gpu_inference_ms, gpu_to_cpu_ms
                    ),
                })
            }
        }
    }

    fn verify_cuda_memory_transfer(adapter_name: &str) -> bool {
        unsafe {
            let Some(dll) = DynamicDll::load(&["nvcuda.dll", r"C:\Windows\System32\nvcuda.dll"])
            else {
                return false;
            };
            type FnCuInit = unsafe extern "system" fn(c_uint) -> c_int;
            type FnCuDeviceGetCount = unsafe extern "system" fn(*mut c_int) -> c_int;
            type FnCuDeviceGet = unsafe extern "system" fn(*mut c_int, c_int) -> c_int;
            type FnCuDeviceGetName = unsafe extern "system" fn(*mut c_char, c_int, c_int) -> c_int;
            type FnCuCtxCreate =
                unsafe extern "system" fn(*mut *mut c_void, c_uint, c_int) -> c_int;
            type FnCuCtxDestroy = unsafe extern "system" fn(*mut c_void) -> c_int;
            type FnCuMemAlloc = unsafe extern "system" fn(*mut u64, usize) -> c_int;
            type FnCuMemFree = unsafe extern "system" fn(u64) -> c_int;
            type FnCuMemcpyHtoD = unsafe extern "system" fn(u64, *const c_void, usize) -> c_int;
            type FnCuMemcpyDtoH = unsafe extern "system" fn(*mut c_void, u64, usize) -> c_int;

            let Some(cu_init) = dll.get_proc::<FnCuInit>(c"cuInit") else {
                return false;
            };
            if cu_init(0) != 0 {
                return false;
            }
            let (Some(get_cnt), Some(get_dev), Some(ctx_create), Some(ctx_destroy), Some(mem_alloc), Some(mem_free), Some(htod), Some(dtoh)) = (
                dll.get_proc::<FnCuDeviceGetCount>(c"cuDeviceGetCount"),
                dll.get_proc::<FnCuDeviceGet>(c"cuDeviceGet"),
                dll.get_proc::<FnCuCtxCreate>(c"cuCtxCreate_v2"),
                dll.get_proc::<FnCuCtxDestroy>(c"cuCtxDestroy_v2"),
                dll.get_proc::<FnCuMemAlloc>(c"cuMemAlloc_v2"),
                dll.get_proc::<FnCuMemFree>(c"cuMemFree_v2"),
                dll.get_proc::<FnCuMemcpyHtoD>(c"cuMemcpyHtoD_v2"),
                dll.get_proc::<FnCuMemcpyDtoH>(c"cuMemcpyDtoH_v2"),
            ) else {
                return false;
            };

            let mut count: c_int = 0;
            if get_cnt(&mut count) != 0 || count <= 0 {
                return false;
            }

            let mut chosen_dev: c_int = 0;
            if let Some(get_name) = dll.get_proc::<FnCuDeviceGetName>(c"cuDeviceGetName") {
                for i in 0..count {
                    let mut d: c_int = 0;
                    if get_dev(&mut d, i) == 0 {
                        let mut buf = [0u8; 128];
                        if get_name(buf.as_mut_ptr() as *mut c_char, buf.len() as c_int, d) == 0 {
                            let s = CStr::from_ptr(buf.as_ptr() as *const c_char).to_string_lossy();
                            if adapter_name.to_ascii_lowercase().contains(&s.trim().to_ascii_lowercase()) {
                                chosen_dev = d;
                                break;
                            }
                        }
                    }
                }
            }

            let mut ctx: *mut c_void = std::ptr::null_mut();
            if ctx_create(&mut ctx, 0, chosen_dev) != 0 || ctx.is_null() {
                return false;
            }

            let mut dev_ptr: u64 = 0;
            let sample = [1.25f32, 2.5f32, 3.75f32, 4.0f32];
            let mut readback = [0.0f32; 4];
            let bytes = std::mem::size_of_val(&sample);

            let ok = mem_alloc(&mut dev_ptr, bytes) == 0
                && htod(dev_ptr, sample.as_ptr() as *const c_void, bytes) == 0
                && dtoh(readback.as_mut_ptr() as *mut c_void, dev_ptr, bytes) == 0
                && readback == sample;

            if dev_ptr != 0 {
                let _ = mem_free(dev_ptr);
            }
            let _ = ctx_destroy(ctx);
            ok
        }
    }

    pub fn execute_gpu_batch(
        adapter_index: u32,
        adapter_name: &str,
        items: &[GpuBatchInput<'_>],
        verify_dml: bool,
        verify_cuda: bool,
        _profile: &ModelProfileSpec,
    ) -> Result<BatchGpuOutcome, String> {
        if items.is_empty() {
            return Err("Empty GPU batch".into());
        }

        let lock = PERSISTENT_GPU_SESSION.get_or_init(|| Mutex::new(None));
        let mut guard = lock
            .lock()
            .map_err(|_| "Persistent GPU session lock poisoned".to_string())?;

        let mut session_init_ms = 0.0;
        let needs_init = match guard.as_ref() {
            Some(s) => {
                s.adapter_index != adapter_index
                    || (verify_dml && !s.dml_verified)
                    || (verify_cuda && !s.cuda_verified)
            }
            None => true,
        };

        if needs_init {
            let t_init = Instant::now();
            let total_pixels: usize = items.iter().map(|i| i.width * i.height).sum();
            let max_h: usize = items.iter().map(|i| i.height).max().unwrap_or(224);
            let req_in = ((4 + items.len() * 4 + total_pixels) * 4) as u64;
            let req_out = ((items.len() * max_h * 5) * 4) as u64;
            let session = PersistentGpuSession::create(
                adapter_index,
                adapter_name,
                verify_dml,
                verify_cuda,
                req_in,
                req_out,
            )?;
            session_init_ms = t_init.elapsed().as_secs_f64() * 1000.0;
            *guard = Some(session);
        }

        let session = guard.as_mut().unwrap();
        match session.dispatch_batch(items) {
            Ok(mut out) => {
                out.session_init_ms = session_init_ms;
                Ok(out)
            }
            Err(err) => {
                // Reset persistent session on device removal / TDR / OOM so next call recovers cleanly
                *guard = None;
                Err(err)
            }
        }
    }

    pub fn execute_gpu_inference(
        adapter_index: u32,
        adapter_name: &str,
        pixels: &[f32],
        width: usize,
        height: usize,
        verify_dml: bool,
        verify_cuda: bool,
        profile: &ModelProfileSpec,
    ) -> Result<GpuExecutionOutcome, String> {
        let batch_out = execute_gpu_batch(
            adapter_index,
            adapter_name,
            &[GpuBatchInput {
                pixels,
                width,
                height,
            }],
            verify_dml,
            verify_cuda,
            profile,
        )?;
        let metrics = batch_out.per_image_metrics[0];
        let total_ms = batch_out.cpu_to_gpu_ms + batch_out.gpu_inference_ms + batch_out.gpu_to_cpu_ms;
        Ok(GpuExecutionOutcome {
            metrics,
            latency_ms: (total_ms * 100.0).round() / 100.0,
            dml_device_verified: batch_out.dml_device_verified,
            cuda_verified: batch_out.cuda_verified,
            detail: format!(
                "{} (session_init {:.2}ms).",
                batch_out.detail, batch_out.session_init_ms
            ),
        })
    }

    // --- Real-Time Windows Hardware Telemetry (CPU GetSystemTimes + DXGI VRAM + NVML / PDH GPU Engine) ---

    static LAST_CPU_TIMES: OnceLock<Mutex<Option<(u64, u64, u64)>>> = OnceLock::new();

    fn filetime_to_u64(ft: FILETIME) -> u64 {
        ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64)
    }

    fn sample_cpu_utilization_percent() -> f64 {
        unsafe {
            let mut idle = FILETIME::default();
            let mut kernel = FILETIME::default();
            let mut user = FILETIME::default();
            if GetSystemTimes(
                Some(&mut idle as *mut FILETIME),
                Some(&mut kernel as *mut FILETIME),
                Some(&mut user as *mut FILETIME),
            )
            .is_err()
            {
                return 0.0;
            }
            let i = filetime_to_u64(idle);
            let k = filetime_to_u64(kernel);
            let u = filetime_to_u64(user);

            let lock = LAST_CPU_TIMES.get_or_init(|| Mutex::new(None));
            let mut guard = match lock.lock() {
                Ok(g) => g,
                Err(_) => return 0.0,
            };

            let pct = if let Some((pi, pk, pu)) = *guard {
                let di = i.saturating_sub(pi);
                let dk = k.saturating_sub(pk);
                let du = u.saturating_sub(pu);
                let total = dk + du;
                if total > 0 {
                    (((total.saturating_sub(di)) as f64 / total as f64) * 100.0).clamp(0.0, 100.0)
                } else {
                    0.0
                }
            } else {
                0.0
            };
            *guard = Some((i, k, u));
            (pct * 10.0).round() / 10.0
        }
    }

    #[repr(C)]
    struct NvmlUtilization {
        gpu: c_uint,
        memory: c_uint,
    }

    fn try_sample_nvml_utilization(adapter_name: Option<&str>) -> Option<(f64, Option<u64>, Option<u64>)> {
        unsafe {
            let dll = DynamicDll::load(&[
                "nvml.dll",
                r"C:\Windows\System32\nvml.dll",
                r"C:\Program Files\NVIDIA Corporation\NVSMI\nvml.dll",
            ])?;
            type FnInit = unsafe extern "C" fn() -> c_int;
            type FnShutdown = unsafe extern "C" fn() -> c_int;
            type FnDevCount = unsafe extern "C" fn(*mut c_uint) -> c_int;
            type FnDevHandle = unsafe extern "C" fn(c_uint, *mut *mut c_void) -> c_int;
            type FnDevName = unsafe extern "C" fn(*mut c_void, *mut c_char, c_uint) -> c_int;
            type FnDevUtil = unsafe extern "C" fn(*mut c_void, *mut NvmlUtilization) -> c_int;
            type FnDevMem = unsafe extern "C" fn(*mut c_void, *mut NvmlMemory) -> c_int;

            let init: FnInit = dll.get_proc(c"nvmlInit_v2")?;
            let shutdown: FnShutdown = dll.get_proc(c"nvmlShutdown")?;
            if init() != 0 {
                return None;
            }

            let mut out = None;
            if let (Some(get_count), Some(get_handle), Some(get_util)) = (
                dll.get_proc::<FnDevCount>(c"nvmlDeviceGetCount_v2"),
                dll.get_proc::<FnDevHandle>(c"nvmlDeviceGetHandleByIndex_v2"),
                dll.get_proc::<FnDevUtil>(c"nvmlDeviceGetUtilizationRates"),
            ) {
                let mut count: c_uint = 0;
                if get_count(&mut count) == 0 && count > 0 {
                    let get_name = dll.get_proc::<FnDevName>(c"nvmlDeviceGetName");
                    let get_mem = dll.get_proc::<FnDevMem>(c"nvmlDeviceGetMemoryInfo");
                    let mut chosen_handle: *mut c_void = std::ptr::null_mut();

                    for i in 0..count {
                        let mut h: *mut c_void = std::ptr::null_mut();
                        if get_handle(i, &mut h) == 0 && !h.is_null() {
                            if chosen_handle.is_null() {
                                chosen_handle = h;
                            }
                            if let (Some(target), Some(f_name)) = (adapter_name, get_name) {
                                let mut buf = [0u8; 128];
                                if f_name(h, buf.as_mut_ptr() as *mut c_char, buf.len() as c_uint) == 0 {
                                    let s = CStr::from_ptr(buf.as_ptr() as *const c_char).to_string_lossy();
                                    if target.to_ascii_lowercase().contains(&s.trim().to_ascii_lowercase()) {
                                        chosen_handle = h;
                                        break;
                                    }
                                }
                            }
                        }
                    }

                    if !chosen_handle.is_null() {
                        let mut util = NvmlUtilization { gpu: 0, memory: 0 };
                        if get_util(chosen_handle, &mut util) == 0 {
                            let (mut used_mb, mut total_mb) = (None, None);
                            if let Some(f_mem) = get_mem {
                                let mut mem = NvmlMemory { total: 0, free: 0, used: 0 };
                                if f_mem(chosen_handle, &mut mem) == 0 {
                                    used_mb = Some(mem.used / (1024 * 1024));
                                    total_mb = Some(mem.total / (1024 * 1024));
                                }
                            }
                            out = Some((util.gpu as f64, used_mb, total_mb));
                        }
                    }
                }
            }

            let _ = shutdown();
            out
        }
    }

    #[repr(C)]
    struct PdhFmtCountervalue {
        c_status: u32,
        _pad: u32,
        double_value: f64,
    }

    #[repr(C)]
    struct PdhFmtCountervalueItemW {
        sz_name: *mut u16,
        fmt_value: PdhFmtCountervalue,
    }

    struct PdhGpuMonitor {
        _dll: DynamicDll,
        h_query: isize,
        h_counter: isize,
        fn_collect: unsafe extern "system" fn(isize) -> i32,
        fn_get_array: unsafe extern "system" fn(isize, u32, *mut u32, *mut u32, *mut u8) -> i32,
        fn_close: unsafe extern "system" fn(isize) -> i32,
        primed: bool,
    }

    unsafe impl Send for PdhGpuMonitor {}
    unsafe impl Sync for PdhGpuMonitor {}

    impl Drop for PdhGpuMonitor {
        fn drop(&mut self) {
            unsafe {
                let _ = (self.fn_close)(self.h_query);
            }
        }
    }

    static PDH_GPU_MONITOR: OnceLock<Mutex<Option<PdhGpuMonitor>>> = OnceLock::new();

    impl PdhGpuMonitor {
        fn init() -> Option<Self> {
            unsafe {
                let dll = DynamicDll::load(&["pdh.dll", r"C:\Windows\System32\pdh.dll"])?;
                type FnOpenQuery = unsafe extern "system" fn(*const u16, usize, *mut isize) -> i32;
                type FnAddCounter =
                    unsafe extern "system" fn(isize, *const u16, usize, *mut isize) -> i32;
                type FnCollect = unsafe extern "system" fn(isize) -> i32;
                type FnGetArray =
                    unsafe extern "system" fn(isize, u32, *mut u32, *mut u32, *mut u8) -> i32;
                type FnClose = unsafe extern "system" fn(isize) -> i32;

                let open_q: FnOpenQuery = dll.get_proc(c"PdhOpenQueryW")?;
                let add_c: FnAddCounter = dll.get_proc(c"PdhAddEnglishCounterW")?;
                let collect: FnCollect = dll.get_proc(c"PdhCollectQueryData")?;
                let get_arr: FnGetArray = dll.get_proc(c"PdhGetFormattedCounterArrayW")?;
                let close_q: FnClose = dll.get_proc(c"PdhCloseQuery")?;

                let mut h_query: isize = 0;
                if open_q(std::ptr::null(), 0, &mut h_query) != 0 || h_query == 0 {
                    return None;
                }

                let path = HSTRING::from(r"\GPU Engine(*)\Utilization Percentage");
                let mut h_counter: isize = 0;
                if add_c(h_query, path.as_ptr(), 0, &mut h_counter) != 0 || h_counter == 0 {
                    let _ = close_q(h_query);
                    return None;
                }

                // First baseline sample (PDH rate counters need 2 collections)
                let _ = collect(h_query);

                Some(Self {
                    _dll: dll,
                    h_query,
                    h_counter,
                    fn_collect: collect,
                    fn_get_array: get_arr,
                    fn_close: close_q,
                    primed: false,
                })
            }
        }

        fn read_gpu_utilization(&mut self) -> Option<f64> {
            const PDH_FMT_DOUBLE: u32 = 0x0000_0200;
            const PDH_MORE_DATA: i32 = 0x8000_07D2_u32 as i32;

            unsafe {
                if (self.fn_collect)(self.h_query) != 0 {
                    return None;
                }
                if !self.primed {
                    self.primed = true;
                }

                let mut buf_size: u32 = 0;
                let mut item_count: u32 = 0;
                let status = (self.fn_get_array)(
                    self.h_counter,
                    PDH_FMT_DOUBLE,
                    &mut buf_size,
                    &mut item_count,
                    std::ptr::null_mut(),
                );
                if status != PDH_MORE_DATA || buf_size == 0 {
                    return None;
                }

                let mut buf = vec![0u8; buf_size as usize];
                let status2 = (self.fn_get_array)(
                    self.h_counter,
                    PDH_FMT_DOUBLE,
                    &mut buf_size,
                    &mut item_count,
                    buf.as_mut_ptr(),
                );
                if status2 != 0 || item_count == 0 {
                    return None;
                }

                let items = std::slice::from_raw_parts(
                    buf.as_ptr() as *const PdhFmtCountervalueItemW,
                    item_count as usize,
                );
                let mut compute_sum = 0.0f64;
                let mut max_engine = 0.0f64;
                for item in items {
                    if item.fmt_value.c_status == 0 && item.fmt_value.double_value.is_finite() {
                        let val = item.fmt_value.double_value.clamp(0.0, 100.0);
                        max_engine = max_engine.max(val);
                        if !item.sz_name.is_null() {
                            let mut len = 0usize;
                            while *item.sz_name.add(len) != 0 && len < 260 {
                                len += 1;
                            }
                            let name = String::from_utf16_lossy(std::slice::from_raw_parts(
                                item.sz_name,
                                len,
                            ));
                            if name.to_ascii_lowercase().contains("engtype_compute")
                                || name.to_ascii_lowercase().contains("engtype_3d")
                            {
                                compute_sum += val;
                            }
                        }
                    }
                }
                let reading = if compute_sum > 0.0 {
                    compute_sum.min(100.0)
                } else {
                    max_engine
                };
                Some((reading * 10.0).round() / 10.0)
            }
        }
    }

    fn query_dxgi_vram_usage(adapter_index: Option<u32>) -> (Option<u64>, Option<u64>, Option<u64>) {
        let Some(idx) = adapter_index else {
            return (None, None, None);
        };
        unsafe {
            let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory4>() else {
                return (None, None, None);
            };
            let Ok(adapter) = factory.EnumAdapters1(idx) else {
                return (None, None, None);
            };
            let total_mb = adapter
                .GetDesc1()
                .ok()
                .map(|d| (d.DedicatedVideoMemory as u64) / (1024 * 1024));

            if let Ok(adapter3) = adapter.cast::<IDXGIAdapter3>() {
                let mut mem_info = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
                if adapter3
                    .QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &mut mem_info)
                    .is_ok()
                {
                    let used_mb = mem_info.CurrentUsage / (1024 * 1024);
                    let budget_mb = mem_info.Budget / (1024 * 1024);
                    return (Some(used_mb), Some(budget_mb), total_mb);
                }
            }
            (None, total_mb, total_mb)
        }
    }

    pub fn sample_hardware_metrics(
        adapter_index: Option<u32>,
        adapter_name: Option<&str>,
    ) -> SystemTelemetrySample {
        let cpu_pct = sample_cpu_utilization_percent();
        let (dxgi_used, dxgi_budget, dxgi_total) = query_dxgi_vram_usage(adapter_index);

        if let Some((nvml_gpu_pct, nvml_used, nvml_total)) = try_sample_nvml_utilization(adapter_name) {
            return SystemTelemetrySample {
                cpu_utilization_percent: cpu_pct,
                gpu_utilization_percent: Some(nvml_gpu_pct),
                gpu_utilization_source: "NVIDIA NVML".into(),
                gpu_utilization_available: true,
                gpu_memory_used_mb: dxgi_used.or(nvml_used),
                gpu_memory_budget_mb: dxgi_budget,
                gpu_memory_total_mb: dxgi_total.or(nvml_total),
                telemetry_note: "Live CPU (GetSystemTimes) + NVIDIA NVML GPU utilization & DXGI VRAM counters active.".into(),
            };
        }

        // Fall back to Windows WDDM GPU Engine PDH counters when NVML utilization is unavailable (e.g. legacy 820M / DirectML)
        let pdh_lock = PDH_GPU_MONITOR.get_or_init(|| Mutex::new(PdhGpuMonitor::init()));
        if let Ok(mut guard) = pdh_lock.lock() {
            if let Some(monitor) = guard.as_mut() {
                if let Some(pdh_pct) = monitor.read_gpu_utilization() {
                    return SystemTelemetrySample {
                        cpu_utilization_percent: cpu_pct,
                        gpu_utilization_percent: Some(pdh_pct),
                        gpu_utilization_source: "Windows PDH GPU Engine Counter".into(),
                        gpu_utilization_available: true,
                        gpu_memory_used_mb: dxgi_used,
                        gpu_memory_budget_mb: dxgi_budget,
                        gpu_memory_total_mb: dxgi_total,
                        telemetry_note: "Live CPU (GetSystemTimes) + Windows PDH GPU Engine utilization & DXGI VRAM telemetry active.".into(),
                    };
                }
            }
        }

        let note = if adapter_index.is_some() {
            "DirectML does not expose direct utilization % on this legacy WDDM/GPU driver (NVML & PDH GPU Engine counters unavailable); VRAM usage & actual GPU kernel timings remain live.".to_string()
        } else {
            "No hardware GPU detected; reporting live OS CPU utilization only.".to_string()
        };

        SystemTelemetrySample {
            cpu_utilization_percent: cpu_pct,
            gpu_utilization_percent: None,
            gpu_utilization_source: "Unavailable on current WDDM/DirectML driver".into(),
            gpu_utilization_available: false,
            gpu_memory_used_mb: dxgi_used,
            gpu_memory_budget_mb: dxgi_budget,
            gpu_memory_total_mb: dxgi_total,
            telemetry_note: note,
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use super::*;

    pub fn detect_system_gpus_and_runtime() -> (Vec<GpuAdapterInfo>, RuntimeCapabilities) {
        (Vec::new(), RuntimeCapabilities::default())
    }

    pub fn execute_gpu_batch(
        _adapter_index: u32,
        _adapter_name: &str,
        _items: &[GpuBatchInput<'_>],
        _verify_dml: bool,
        _verify_cuda: bool,
        _profile: &ModelProfileSpec,
    ) -> Result<BatchGpuOutcome, String> {
        Err("Windows GPU acceleration (DirectML/D3D12/CUDA) is not active on this OS; using CPU fallback.".into())
    }

    pub fn execute_gpu_inference(
        _adapter_index: u32,
        _adapter_name: &str,
        _pixels: &[f32],
        _width: usize,
        _height: usize,
        _verify_dml: bool,
        _verify_cuda: bool,
        _profile: &ModelProfileSpec,
    ) -> Result<GpuExecutionOutcome, String> {
        Err("Windows GPU acceleration (DirectML/D3D12/CUDA) is not active on this OS; using CPU fallback.".into())
    }

    pub fn sample_hardware_metrics(
        _adapter_index: Option<u32>,
        _adapter_name: Option<&str>,
    ) -> SystemTelemetrySample {
        SystemTelemetrySample {
            cpu_utilization_percent: 0.0,
            gpu_utilization_percent: None,
            gpu_utilization_source: "Windows telemetry unavailable on non-Windows host".into(),
            gpu_utilization_available: false,
            gpu_memory_used_mb: None,
            gpu_memory_budget_mb: None,
            gpu_memory_total_mb: None,
            telemetry_note: "Real-time Windows hardware counters require Windows Desktop execution.".into(),
        }
    }
}

pub use imp::{
    detect_system_gpus_and_runtime, execute_gpu_batch, execute_gpu_inference,
    sample_hardware_metrics,
};
