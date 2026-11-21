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

export interface HardwareMetricsSnapshot {
  timestampMs: number;
  cpuUtilizationPercent: number;
  gpuUtilizationPercent: number | null;
  gpuUtilizationSource: string;
  gpuUtilizationAvailable: boolean;
  gpuMemoryUsedMb: number | null;
  gpuMemoryBudgetMb: number | null;
  gpuMemoryTotalMb: number | null;
  activeBackend: string;
  activeProfileTier: string;
  currentBatchSize: number;
  inferenceVerified: boolean;
  telemetryNote: string;
}

export interface PipelineStageTimings {
  cr2DecodeMs: number;
  jpegDecodeMs: number;
  preprocessResizeMs: number;
  tensorCreateMs: number;
  cpuToGpuTransferMs: number;
  gpuInferenceMs: number;
  gpuToCpuTransferMs: number;
  blurDetectionMs: number;
  qualityScoringMs: number;
  thumbnailEncodeMs: number;
  similarityDetectionMs: number;
  resultAggregationMs: number;
  uiUpdateMs: number;
}

export interface PipelineProfileReport {
  totalPhotos: number;
  cr2Count: number;
  standardCount: number;
  failedCount: number;
  totalWallMs: number;
  avgMsPerPhoto: number;
  photosPerSec: number;
  cpuProcessingMs: number;
  gpuInferenceTotalMs: number;
  imageDecodingTotalMs: number;
  activeBackend: string;
  activeProfile: string;
  batchSize: number;
  workerThreads: number;
  gpuBatchesExecuted: number;
  gpuPhotosProcessed: number;
  cpuFallbackPhotosProcessed: number;
  bottleneckStage: string;
  bottleneckSharePercent: number;
  stages: PipelineStageTimings;
}

export interface BenchmarkBatchResult {
  photoCount: number;
  cr2Count: number;
  jpegCount: number;
  cpuWallMs: number;
  cpuPhotosPerSec: number;
  gpuWallMs: number;
  gpuPhotosPerSec: number;
  speedupFactor: number;
  gpuBackendUsed: string;
  gpuBatchSize: number;
  cpuProfile: PipelineProfileReport;
  gpuProfile: PipelineProfileReport;
}

export interface BenchmarkSuiteReport {
  sourceLabel: string;
  hardwareSummary: string;
  results: BenchmarkBatchResult[];
  notes: string;
}

