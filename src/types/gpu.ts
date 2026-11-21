export type ExecutionBackendKind =
  | 'TensorRT'
  | 'Cuda'
  | 'DirectML'
  | 'D3D12Compute'
  | 'CpuFallback';

export type ModelProfileTier = 'Legacy' | 'Standard' | 'HighPerformance';

export type GpuHonestStatus =
  | 'GPU DETECTED'
  | 'GPU ACCELERATION ACTIVE'
  | 'GPU PARTIALLY SUPPORTED'
  | 'GPU NOT SUPPORTED'
  | 'CPU FALLBACK ACTIVE';

export interface ModelProfileSpec {
  tier: ModelProfileTier;
  label: string;
  modelId: string;
  opsetVersion: number;
  inputWidth: number;
  inputHeight: number;
  batchSize: number;
  estimatedVramMb: number;
  minComputeCapability: string;
  precision: string;
  description: string;
}

export interface GpuAdapterInfo {
  adapterIndex: number;
  name: string;
  vendorId: number;
  deviceId: number;
  vendorName: string;
  isNvidia: boolean;
  isDiscrete: boolean;
  isSoftware: boolean;
  nvidiaArchitecture: string;
  computeCapability: [number, number] | null;
  computeCapabilityStr: string;
  dedicatedVramMb: number;
  sharedMemoryMb: number;
  availableVramBudgetMb: number;
  driverVersion: string;
  cudaDriverVersion: string | null;
  d3d12MaxFeatureLevel: string | null;
  supportsD3d12: boolean;
  notes: string[];
}

export interface RuntimeCapabilities {
  osName: string;
  osBuild: string;
  d3d12Available: boolean;
  directmlDllAvailable: boolean;
  directmlDeviceCreatable: boolean;
  nvmlAvailable: boolean;
  cudaDriverAvailable: boolean;
  cudaDriverMajorMinor: [number, number] | null;
  cudaRuntimeAvailable: boolean;
  tensorrtRuntimeAvailable: boolean;
  onnxruntimeDllVersion: string | null;
}

export interface BackendCandidateReport {
  backend: ExecutionBackendKind;
  backendName: string;
  priority: number;
  eligible: boolean;
  selected: boolean;
  reason: string;
}

export interface TestStepResult {
  stepNumber: number;
  name: string;
  status: 'PASS' | 'WARN' | 'FAIL' | 'SKIPPED';
  durationMs: number;
  detail: string;
}

export interface GpuCompatibilityReport {
  status: GpuHonestStatus;
  statusSummary: string;
  preference: string;
  activeBackend: ExecutionBackendKind;
  activeBackendName: string;
  activeProfile: ModelProfileSpec;
  adapters: GpuAdapterInfo[];
  chosenAdapter: GpuAdapterInfo | null;
  runtime: RuntimeCapabilities;
  candidates: BackendCandidateReport[];
  testSteps: TestStepResult[];
  inferenceVerified: boolean;
  lastTestLatencyMs: number | null;
  onnxModelCompatible: boolean;
  vramManagementNote: string;
}
