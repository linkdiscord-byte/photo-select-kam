use crate::gpu_profiles::{
    GpuAdapterInfo, ModelProfileSpec, RuntimeCapabilities,
};

#[derive(Debug, Clone)]
pub struct GpuExecutionOutcome {
    pub metrics: [f32; 3], // [mean_abs_lap, mean_sq_lap, mean_luma]
    pub latency_ms: f64,
    pub dml_device_verified: bool,
    pub cuda_verified: bool,
    pub detail: String,
}

#[cfg(target_os = "windows")]
mod imp {
    use super::*;
    use crate::gpu_profiles::{
        infer_nvidia_specs_from_name, vendor_name_from_id, NVIDIA_VENDOR_ID,
    };
    use std::ffi::{c_char, c_int, c_uint, c_void, CStr};
    use std::mem::ManuallyDrop;
    use std::time::Instant;
    use windows::core::{Interface, GUID, HRESULT, HSTRING, PCSTR, PCWSTR};
    use windows::Win32::Foundation::{CloseHandle, HMODULE, WAIT_OBJECT_0};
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
    use windows::Win32::System::LibraryLoader::{FreeLibrary, GetProcAddress, LoadLibraryW};
    use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject, INFINITE};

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

                    let mut desc = DXGI_ADAPTER_DESC1::default();
                    if adapter.GetDesc1(&mut desc).is_ok() {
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

    const LAPLACIAN_HLSL: &str = r#"
RWStructuredBuffer<float> InputBuf : register(u0);
RWStructuredBuffer<float> OutputBuf : register(u1);

[numthreads(64, 1, 1)]
void CSMain(uint3 DTid : SV_DispatchThreadID) {
    uint width = (uint)InputBuf[0];
    uint height = (uint)InputBuf[1];
    uint y = DTid.x;
    if (y >= height) return;

    float row_luma = 0.0;
    for (uint lx = 0; lx < width; lx++) {
        row_luma += InputBuf[4 + y * width + lx];
    }

    float row_abs_lap = 0.0;
    float row_sq_lap = 0.0;
    if (y >= 1 && y + 1 < height && width >= 3) {
        for (uint x = 1; x + 1 < width; x++) {
            float top = InputBuf[4 + (y - 1) * width + x];
            float bottom = InputBuf[4 + (y + 1) * width + x];
            float left = InputBuf[4 + y * width + (x - 1)];
            float right = InputBuf[4 + y * width + (x + 1)];
            float center = InputBuf[4 + y * width + x];
            float lap = top + bottom + left + right - 4.0 * center;
            row_abs_lap += abs(lap);
            row_sq_lap += lap * lap;
        }
    }

    OutputBuf[y * 3 + 0] = row_abs_lap;
    OutputBuf[y * 3 + 1] = row_sq_lap;
    OutputBuf[y * 3 + 2] = row_luma;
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

    pub fn execute_gpu_inference(
        adapter_index: u32,
        adapter_name: &str,
        pixels: &[f32],
        width: usize,
        height: usize,
        verify_dml: bool,
        verify_cuda: bool,
        _profile: &ModelProfileSpec,
    ) -> Result<GpuExecutionOutcome, String> {
        if width < 3 || height < 3 || pixels.len() < width * height {
            return Err("Invalid image tensor dimensions for GPU dispatch".into());
        }

        let started = Instant::now();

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

            let dml_ok = if verify_dml {
                let (dll_ok, dev_ok) = probe_directml_on_device(&device);
                if !dll_ok || !dev_ok {
                    return Err("DirectML device creation (DMLCreateDevice) failed on selected GPU".into());
                }
                true
            } else {
                false
            };

            let cuda_ok = if verify_cuda {
                verify_cuda_memory_transfer(adapter_name)
            } else {
                false
            };

            // Compile HLSL cs_5_0 compute shader (compatible with FL 11_0 from GeForce 820M through RTX 5090)
            let mut cs_blob: Option<ID3DBlob> = None;
            let mut err_blob: Option<ID3DBlob> = None;
            let hr = D3DCompile(
                LAPLACIAN_HLSL.as_ptr() as *const c_void,
                LAPLACIAN_HLSL.len(),
                None,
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

            // Root signature with 2 inline UAV root descriptors (u0 = input tensor, u1 = output tensor)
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

            let input_floats = 4 + width * height;
            let input_bytes = (input_floats * std::mem::size_of::<f32>()) as u64;
            let output_floats = height * 3;
            let output_bytes = (output_floats * std::mem::size_of::<f32>()) as u64;

            let upload_buf = make_buffer_resource(
                &device,
                D3D12_HEAP_TYPE_UPLOAD,
                input_bytes,
                D3D12_RESOURCE_STATE_GENERIC_READ,
                D3D12_RESOURCE_FLAG_NONE,
            )?;
            let gpu_in_buf = make_buffer_resource(
                &device,
                D3D12_HEAP_TYPE_DEFAULT,
                input_bytes,
                D3D12_RESOURCE_STATE_COMMON,
                D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS,
            )?;
            let gpu_out_buf = make_buffer_resource(
                &device,
                D3D12_HEAP_TYPE_DEFAULT,
                output_bytes,
                D3D12_RESOURCE_STATE_COMMON,
                D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS,
            )?;
            let readback_buf = make_buffer_resource(
                &device,
                D3D12_HEAP_TYPE_READBACK,
                output_bytes,
                D3D12_RESOURCE_STATE_COPY_DEST,
                D3D12_RESOURCE_FLAG_NONE,
            )?;

            // Upload [width, height, 0, 0, pixels...]
            let mut mapped_ptr: *mut c_void = std::ptr::null_mut();
            upload_buf
                .Map(0, None, Some(&mut mapped_ptr))
                .map_err(|e| format!("Failed mapping GPU upload buffer: {}", e))?;
            let dst_slice = std::slice::from_raw_parts_mut(mapped_ptr as *mut f32, input_floats);
            dst_slice[0] = width as f32;
            dst_slice[1] = height as f32;
            dst_slice[2] = 0.0;
            dst_slice[3] = 0.0;
            dst_slice[4..].copy_from_slice(&pixels[..width * height]);
            upload_buf.Unmap(0, None);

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

            transition_resource(
                &cmd_list,
                &gpu_in_buf,
                D3D12_RESOURCE_STATE_COMMON,
                D3D12_RESOURCE_STATE_COPY_DEST,
            );
            cmd_list.CopyBufferRegion(&gpu_in_buf, 0, &upload_buf, 0, input_bytes);
            transition_resource(
                &cmd_list,
                &gpu_in_buf,
                D3D12_RESOURCE_STATE_COPY_DEST,
                D3D12_RESOURCE_STATE_UNORDERED_ACCESS,
            );
            transition_resource(
                &cmd_list,
                &gpu_out_buf,
                D3D12_RESOURCE_STATE_COMMON,
                D3D12_RESOURCE_STATE_UNORDERED_ACCESS,
            );

            cmd_list.SetComputeRootSignature(&root_sig);
            cmd_list.SetComputeRootUnorderedAccessView(0, gpu_in_buf.GetGPUVirtualAddress());
            cmd_list.SetComputeRootUnorderedAccessView(1, gpu_out_buf.GetGPUVirtualAddress());

            let groups_x = ((height as u32) + 63) / 64;
            cmd_list.Dispatch(groups_x.max(1), 1, 1);

            transition_resource(
                &cmd_list,
                &gpu_out_buf,
                D3D12_RESOURCE_STATE_UNORDERED_ACCESS,
                D3D12_RESOURCE_STATE_COPY_SOURCE,
            );
            cmd_list.CopyBufferRegion(&readback_buf, 0, &gpu_out_buf, 0, output_bytes);
            cmd_list
                .Close()
                .map_err(|e| format!("Failed closing GPU command list: {}", e))?;

            let list_base: ID3D12CommandList = cmd_list
                .cast()
                .map_err(|e| format!("Command list cast failed: {}", e))?;
            cmd_queue.ExecuteCommandLists(&[Some(list_base)]);

            let fence: ID3D12Fence = device
                .CreateFence(0, D3D12_FENCE_FLAG_NONE)
                .map_err(|e| format!("CreateFence failed: {}", e))?;
            let event = CreateEventW(None, false, false, None)
                .map_err(|e| format!("CreateEventW failed: {}", e))?;

            let fence_res = (|| -> Result<(), String> {
                cmd_queue
                    .Signal(&fence, 1)
                    .map_err(|e| format!("GPU fence Signal failed: {}", e))?;
                if fence.GetCompletedValue() < 1 {
                    fence
                        .SetEventOnCompletion(1, event)
                        .map_err(|e| format!("GPU SetEventOnCompletion failed: {}", e))?;
                    let wait = WaitForSingleObject(event, INFINITE);
                    if wait != WAIT_OBJECT_0 {
                        return Err("Timed out waiting for GPU inference completion".into());
                    }
                }
                Ok(())
            })();
            let _ = CloseHandle(event);
            fence_res?;

            let mut out_ptr: *mut c_void = std::ptr::null_mut();
            readback_buf
                .Map(0, None, Some(&mut out_ptr))
                .map_err(|e| format!("Failed mapping GPU readback buffer: {}", e))?;
            let out_slice = std::slice::from_raw_parts(out_ptr as *const f32, output_floats);

            let mut sum_abs = 0.0f64;
            let mut sum_sq = 0.0f64;
            let mut sum_luma = 0.0f64;
            for y in 0..height {
                sum_abs += out_slice[y * 3] as f64;
                sum_sq += out_slice[y * 3 + 1] as f64;
                sum_luma += out_slice[y * 3 + 2] as f64;
            }
            readback_buf.Unmap(0, None);

            let inner_count = ((width - 2) * (height - 2)) as f64;
            let total_count = (width * height) as f64;
            let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;

            Ok(GpuExecutionOutcome {
                metrics: [
                    (sum_abs / inner_count) as f32,
                    (sum_sq / inner_count) as f32,
                    (sum_luma / total_count) as f32,
                ],
                latency_ms: (elapsed_ms * 100.0).round() / 100.0,
                dml_device_verified: dml_ok,
                cuda_verified: cuda_ok,
                detail: format!(
                    "Executed {}x{} tensor kernel on '{}' (DirectML={}, CUDA_mem={}) in {:.2} ms.",
                    width, height, adapter_name, dml_ok, cuda_ok, elapsed_ms
                ),
            })
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use super::*;

    pub fn detect_system_gpus_and_runtime() -> (Vec<GpuAdapterInfo>, RuntimeCapabilities) {
        (Vec::new(), RuntimeCapabilities::default())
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
}

pub use imp::{detect_system_gpus_and_runtime, execute_gpu_inference};
