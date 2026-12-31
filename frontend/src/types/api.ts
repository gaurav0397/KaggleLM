export type WorkerState = 'Offline' | 'Queued' | 'Booting' | 'Online' | 'Error';

export type NavView = 'chat' | 'video' | 'settings';

export type WorkerMode = 'llm' | 'video';

export type VideoProvider = 'modal' | 'kaggle';

export const DEFAULT_VIDEO_MODEL_ID = 'Wan-AI/Wan2.2-TI2V-5B-Diffusers';

export type ChatMode = 'ask' | 'agent';

export type ToastTone = 'error' | 'success' | 'warning' | 'info';

export interface ToastItem {
  id: string;
  tone: ToastTone;
  title: string;
  message: string;
  detail?: string;
}

export interface ModelPreset {
  id: string;
  label: string;
  description: string;
  vramHint: string;
}

export const MODEL_PRESETS: readonly ModelPreset[] = [
  {
    id: 'qwen2.5-coder:14b',
    label: 'qwen2.5-coder:14b',
    description: 'Fast coding',
    vramHint: '~9 GB',
  },
  {
    id: 'qwen2.5-coder:32b',
    label: 'qwen2.5-coder:32b',
    description: 'Best coding, Q4',
    vramHint: '~20 GB',
  },
  {
    id: 'deepseek-r1:14b',
    label: 'deepseek-r1:14b',
    description: 'Fast reasoning',
    vramHint: '~9 GB',
  },
  {
    id: 'deepseek-r1:32b',
    label: 'deepseek-r1:32b',
    description: 'Heavy reasoning, Q4',
    vramHint: '~20 GB',
  },
] as const;

export const CUSTOM_MODEL_OPTION = '__custom__';

export const IDLE_TIMEOUT_OPTIONS = [
  { value: 15, label: '15 min' },
  { value: 30, label: '30 min' },
  { value: 60, label: '60 min' },
] as const;

export interface ConfigResponse {
  kaggleUsername: string;
  kaggleApiKey: string;
  hasKaggleApiKey: boolean;
  ngrokAuthToken: string;
  hasNgrokAuthToken: boolean;
  ngrokStaticDomain: string;
  apiKey: string;
  hasApiKey: boolean;
  defaultIdleTimeoutMinutes: number;
  kernelSlug: string;
  videoKernelSlug: string;
  activeMode: WorkerMode;
  videoProvider: VideoProvider;
  modalVideoEndpointUrl: string;
  activeModel: string;
  activeTunnelUrl: string;
  lastDeployedAtUtc: string | null;
  projectRoot: string;
}

export interface ConfigUpdateRequest {
  kaggleUsername?: string;
  kaggleApiKey?: string;
  ngrokAuthToken?: string;
  ngrokStaticDomain?: string;
  apiKey?: string;
  regenerateApiKey?: boolean;
  defaultIdleTimeoutMinutes?: number;
  kernelSlug?: string;
  videoKernelSlug?: string;
  activeMode?: WorkerMode;
  videoProvider?: VideoProvider;
  modalVideoEndpointUrl?: string;
  activeTunnelUrl?: string;
  projectRoot?: string;
}

export interface DeployRequest {
  modelName: string;
  idleTimeoutMinutes: number;
  mode?: WorkerMode;
}

export interface DeployResponse {
  success: boolean;
  kernelId: string;
  modelName: string;
  idleTimeoutMinutes: number;
  bundlePath: string;
  expectedTunnelUrl: string | null;
  message: string;
  cliOutput: string | null;
}

export interface StatusResponse {
  state: WorkerState;
  kernelId: string | null;
  kaggleStatus: string | null;
  tunnelUrl: string | null;
  model: string | null;
  uptimeSeconds: number | null;
  idleSecondsRemaining: number | null;
  lastDeployedAtUtc: string | null;
  message: string;
  rawKaggleOutput: string | null;
  mode?: WorkerMode;
  activeJobId?: string | null;
}

export interface StopResponse {
  success: boolean;
  tunnelUrl: string | null;
  message: string;
}

// ---------------------------------------------------------------------------
// Workspace & Terminal Types
// ---------------------------------------------------------------------------
export interface WorkspaceBrowseResponse {
  path: string | null;
  cancelled: boolean;
}

export interface WorkspaceOpenResponse {
  projectRoot: string;
  name: string;
  entryCount: number;
}

export interface WorkspaceNode {
  name: string;
  path: string;
  type: 'file' | 'folder';
  sizeBytes: number | null;
  children: WorkspaceNode[] | null;
}

export interface WorkspaceTreeResponse {
  projectRoot: string;
  name: string;
  tree: WorkspaceNode[];
  truncated: boolean;
}

export interface WorkspaceFileResponse {
  path: string;
  fullPath: string;
  content: string;
  sizeBytes: number;
}

export interface WorkspaceWriteResponse {
  path: string;
  created: boolean;
  oldContent: string;
  newContent: string;
  sizeBytes: number;
}

export interface TerminalRunResponse {
  command: string;
  cwd: string;
  exitCode: number;
  stdOut: string;
  stdErr: string;
  durationMs: number;
  timedOut: boolean;
  shell: string;
}

export interface ContextAttachment {
  id: string;
  path: string;
  name: string;
  content: string;
  sizeBytes: number;
}

// ---------------------------------------------------------------------------
// Agent Action & Persistent Chat Types
// ---------------------------------------------------------------------------
export type AgentActionType = 'read_file' | 'write_file' | 'run_command';
export type AgentActionStatus = 'pending' | 'running' | 'applied' | 'rejected' | 'error';

export interface AgentAction {
  id: string;
  type: AgentActionType;
  path?: string;
  content?: string;
  command?: string;
  status: AgentActionStatus;
  resultSummary?: string;
  resultOutput?: string;
  exitCode?: number;
  durationMs?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  displayContent?: string;
  model?: string;
  createdAt: number;
  isError?: boolean;
  isStreaming?: boolean;
  isToolFeedback?: boolean;
  actions?: AgentAction[];
  attachedPaths?: string[];
}

export interface ChatThread {
  id: string;
  title: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// Wan 2.2 Video Studio Types
// ---------------------------------------------------------------------------
export type VideoJobState = 'queued' | 'generating' | 'done' | 'error';

export interface VideoGenerateRequest {
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  numFrames: number;
  numInferenceSteps: number;
  guidanceScale: number;
  seed: number | null;
}

export interface VideoGenerateResponse {
  jobId: string;
  status: VideoJobState;
  error?: string;
}

export interface VideoJobStatusResponse {
  jobId: string;
  status: VideoJobState;
  progress: number;
  elapsedSeconds: number;
  error: string | null;
}

export interface VideoSaveResponse {
  saved: boolean;
  path: string;
  fullPath: string;
  sizeBytes: number;
}

export interface GeneratedClip {
  jobId: string;
  prompt: string;
  width: number;
  height: number;
  numFrames: number;
  steps: number;
  guidanceScale: number;
  seed: number | null;
  elapsedSeconds: number;
  downloadUrl: string;
  createdAt: number;
  provider?: VideoProvider;
  blob?: Blob;
  savedPath?: string;
}
