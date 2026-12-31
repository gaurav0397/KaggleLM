import type {
  ConfigResponse,
  ConfigUpdateRequest,
  DeployRequest,
  DeployResponse,
  StatusResponse,
  StopResponse,
  TerminalRunResponse,
  VideoGenerateRequest,
  VideoGenerateResponse,
  VideoJobStatusResponse,
  VideoSaveResponse,
  WorkspaceBrowseResponse,
  WorkspaceFileResponse,
  WorkspaceOpenResponse,
  WorkspaceTreeResponse,
  WorkspaceWriteResponse,
} from '../types/api';

const rawBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim();

function resolveApiBaseUrl(): string {
  if (rawBase && rawBase.length > 0) {
    return rawBase.replace(/\/+$/, '');
  }

  // When served directly by KaggleLM.exe (from http://127.0.0.1:<port>), use same-origin
  // so dynamic fallback ports work automatically without hardcoding :5000.
  if (typeof window !== 'undefined' && window.location.origin.startsWith('http')) {
    const isViteDev = window.location.port === '5173';
    if (!isViteDev) {
      return window.location.origin;
    }
  }

  return 'http://localhost:5000';
}

export const API_BASE_URL = resolveApiBaseUrl();
export const OPENAI_BASE_URL = `${API_BASE_URL}/v1`;

export class ApiError extends Error {
  readonly status: number;
  readonly detail?: string;

  constructor(message: string, status = 0, detail?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

async function parseJsonSafe<T>(response: Response): Promise<T | null> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function extractErrorMessage(payload: unknown, fallback: string): { message: string; detail?: string } {
  if (!payload || typeof payload !== 'object') {
    return { message: fallback };
  }

  const record = payload as Record<string, unknown>;

  if (record.error && typeof record.error === 'object') {
    const errObj = record.error as Record<string, unknown>;
    if (typeof errObj.message === 'string' && errObj.message.trim()) {
      return { message: errObj.message.trim() };
    }
  }

  const message =
    typeof record.message === 'string' && record.message.trim()
      ? record.message.trim()
      : typeof record.detail === 'string' && record.detail.trim()
        ? record.detail.trim()
        : fallback;

  const detail =
    typeof record.cliOutput === 'string' && record.cliOutput.trim()
      ? record.cliOutput.trim()
      : typeof record.rawKaggleOutput === 'string' && record.rawKaggleOutput.trim()
        ? record.rawKaggleOutput.trim()
        : undefined;

  return { message, detail };
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...init?.headers,
      },
    });
  } catch (err) {
    throw new ApiError(
      `Cannot reach KaggleLM backend at ${API_BASE_URL}. Is the .NET API running?`,
      0,
      err instanceof Error ? err.message : undefined,
    );
  }

  const payload = await parseJsonSafe<unknown>(response);
  if (!response.ok) {
    const { message, detail } = extractErrorMessage(
      payload,
      `Request failed with HTTP ${response.status}`,
    );
    throw new ApiError(message, response.status, detail);
  }

  return payload as T;
}

export function getConfig(): Promise<ConfigResponse> {
  return requestJson<ConfigResponse>('/api/config');
}

export function updateConfig(body: ConfigUpdateRequest): Promise<ConfigResponse> {
  return requestJson<ConfigResponse>('/api/config', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function getStatus(): Promise<StatusResponse> {
  return requestJson<StatusResponse>('/api/status');
}

export async function deployWorker(body: DeployRequest): Promise<DeployResponse> {
  const payload = await requestJson<DeployResponse>('/api/deploy', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return payload;
}

export function stopWorker(): Promise<StopResponse> {
  return requestJson<StopResponse>('/api/stop', {
    method: 'POST',
  });
}

// ---------------------------------------------------------------------------
// Workspace & Terminal APIs
// ---------------------------------------------------------------------------
export function browseWorkspaceFolder(): Promise<WorkspaceBrowseResponse> {
  return requestJson<WorkspaceBrowseResponse>('/api/workspace/browse', {
    method: 'POST',
  });
}

export function openWorkspace(path: string): Promise<WorkspaceOpenResponse> {
  return requestJson<WorkspaceOpenResponse>('/api/workspace/open', {
    method: 'POST',
    body: JSON.stringify({ path }),
  });
}

export function getWorkspaceTree(): Promise<WorkspaceTreeResponse> {
  return requestJson<WorkspaceTreeResponse>('/api/workspace/tree');
}

export function readWorkspaceFile(path: string): Promise<WorkspaceFileResponse> {
  return requestJson<WorkspaceFileResponse>(
    `/api/workspace/file?path=${encodeURIComponent(path)}`,
  );
}

export function writeWorkspaceFile(
  path: string,
  content: string,
): Promise<WorkspaceWriteResponse> {
  return requestJson<WorkspaceWriteResponse>('/api/workspace/file', {
    method: 'POST',
    body: JSON.stringify({ path, content }),
  });
}

export function runTerminalCommand(
  command: string,
  cwd?: string,
  timeoutSeconds = 60,
): Promise<TerminalRunResponse> {
  return requestJson<TerminalRunResponse>('/api/terminal/run', {
    method: 'POST',
    body: JSON.stringify({ command, cwd, timeoutSeconds }),
  });
}

// ---------------------------------------------------------------------------
// Wan 2.2 Video Studio APIs
// ---------------------------------------------------------------------------
export function generateVideo(
  body: VideoGenerateRequest,
  provider: 'modal' | 'kaggle' = 'kaggle',
): Promise<VideoGenerateResponse> {
  return requestJson<VideoGenerateResponse>(
    `/api/video/generate?provider=${encodeURIComponent(provider)}`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export function getVideoStatus(
  jobId: string,
  provider: 'modal' | 'kaggle' = 'kaggle',
): Promise<VideoJobStatusResponse> {
  return requestJson<VideoJobStatusResponse>(
    `/api/video/status/${encodeURIComponent(jobId)}?provider=${encodeURIComponent(provider)}`,
  );
}

export function getVideoDownloadUrl(
  jobId: string,
  provider: 'modal' | 'kaggle' = 'kaggle',
): string {
  return `${API_BASE_URL}/api/video/download/${encodeURIComponent(jobId)}?provider=${encodeURIComponent(provider)}`;
}

export function saveVideoToWorkspace(
  jobId: string,
  provider: 'modal' | 'kaggle' = 'kaggle',
): Promise<VideoSaveResponse> {
  return requestJson<VideoSaveResponse>(
    `/api/video/download/${encodeURIComponent(jobId)}?saveToWorkspace=true&provider=${encodeURIComponent(provider)}`,
  );
}

/**
 * Sends a Wan 2.2 generation request to the configured Modal serverless endpoint
 * via the local .NET proxy (10-minute timeout) and returns the raw MP4 Blob.
 */
export async function generateModalVideo(body: VideoGenerateRequest): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/api/video/generate-modal`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new ApiError(
      `Cannot reach KaggleLM backend at ${API_BASE_URL}. Is the app running?`,
      0,
      err instanceof Error ? err.message : undefined,
    );
  }

  if (!response.ok) {
    const errPayload = await parseJsonSafe<unknown>(response);
    const { message, detail } = extractErrorMessage(
      errPayload,
      `Modal generation failed (HTTP ${response.status}).`,
    );
    throw new ApiError(message, response.status, detail);
  }

  return await response.blob();
}

export async function saveClipBlobToWorkspace(
  blob: Blob,
  filename: string,
): Promise<VideoSaveResponse> {
  const response = await fetch(
    `${API_BASE_URL}/api/video/save-clip?filename=${encodeURIComponent(filename)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'video/mp4' },
      body: blob,
    },
  );
  const payload = await parseJsonSafe<unknown>(response);
  if (!response.ok) {
    const { message, detail } = extractErrorMessage(
      payload,
      `Failed to save clip (HTTP ${response.status}).`,
    );
    throw new ApiError(message, response.status, detail);
  }
  return payload as VideoSaveResponse;
}

export interface ChatCompletionMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface StreamChatOptions {
  model: string;
  messages: ChatCompletionMessage[];
  temperature: number;
  signal?: AbortSignal;
  onToken: (delta: string) => void;
}

interface SseChunkPayload {
  choices?: Array<{
    delta?: {
      content?: string;
      role?: string;
    };
    message?: {
      content?: string;
    };
  }>;
  error?: {
    message?: string;
  };
}

/**
 * Streams OpenAI-compatible SSE chunks from POST /v1/chat/completions.
 * Handles arbitrary TCP chunk splits, partial `data:` lines, and `[DONE]`.
 */
export async function streamChatCompletion({
  model,
  messages,
  temperature,
  signal,
  onToken,
}: StreamChatOptions): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${OPENAI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        model,
        messages,
        temperature,
        stream: true,
      }),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiError(
      `Failed to connect to local proxy at ${OPENAI_BASE_URL}. Verify the backend is running.`,
      0,
      err instanceof Error ? err.message : undefined,
    );
  }

  if (!response.ok) {
    const errPayload = await parseJsonSafe<unknown>(response);
    const { message, detail } = extractErrorMessage(
      errPayload,
      `Inference request failed (HTTP ${response.status}).`,
    );
    throw new ApiError(message, response.status, detail);
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('text/event-stream')) {
    // Graceful fallback if the upstream server returned a non-streaming JSON response.
    const data = (await parseJsonSafe<SseChunkPayload>(response)) ?? {};
    const fallbackContent = data.choices?.[0]?.message?.content;
    if (fallbackContent) {
      onToken(fallbackContent);
      return;
    }
    if (data.error?.message) {
      throw new ApiError(data.error.message, response.status);
    }
    return;
  }

  if (!response.body) {
    throw new ApiError('Server returned an empty streaming response body.', response.status);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const processLine = (rawLine: string): boolean => {
    const line = rawLine.trim();
    if (!line || line.startsWith(':')) {
      return false;
    }
    if (!line.startsWith('data:')) {
      return false;
    }

    const dataStr = line.slice(5).trim();
    if (dataStr === '[DONE]') {
      return true;
    }

    let parsed: SseChunkPayload;
    try {
      parsed = JSON.parse(dataStr) as SseChunkPayload;
    } catch {
      return false;
    }

    if (parsed.error?.message) {
      throw new ApiError(parsed.error.message, response.status);
    }

    const delta = parsed.choices?.[0]?.delta?.content;
    if (typeof delta === 'string' && delta.length > 0) {
      onToken(delta);
    }
    return false;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      // Keep the final incomplete line fragment for the next chunk.
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const finished = processLine(line);
        if (finished) {
          return;
        }
      }
    }

    if (buffer.trim()) {
      processLine(buffer);
    }
  } finally {
    reader.releaseLock();
  }
}

export function formatFriendlyError(error: unknown): {
  title: string;
  message: string;
  detail?: string;
} {
  if (error instanceof ApiError) {
    const combined = `${error.message} ${error.detail ?? ''}`.toLowerCase();

    if (combined.includes('kaggle') && combined.includes('not found on path')) {
      return {
        title: 'Kaggle CLI Missing',
        message: 'Install the Kaggle CLI on this machine (`pip install kaggle`) and restart the backend.',
        detail: error.detail,
      };
    }

    if (combined.includes('401') || combined.includes('unauthorized') || combined.includes('invalid api key')) {
      return {
        title: 'Authentication Failed',
        message: 'Check your Kaggle API key, ngrok auth token, or Bearer API key in Settings.',
        detail: error.detail,
      };
    }

    if (combined.includes('quota') || combined.includes('limit') || combined.includes('exceeded')) {
      return {
        title: 'GPU Quota Limit Reached',
        message: 'Kaggle rejected the session due to GPU quota or concurrent session limits.',
        detail: error.detail,
      };
    }

    const missingTunnelMessage =
      combined.includes('no active') && combined.includes('tunnel url');
    if (missingTunnelMessage) {
      return {
        title: 'Worker Tunnel Offline',
        message: 'Deploy a model to Kaggle or set an active tunnel URL in Settings first.',
        detail: error.detail,
      };
    }

    if (error.status === 503) {
      return {
        title: 'Worker Temporarily Busy',
        message: error.message || 'The remote worker returned HTTP 503. Please wait a moment and retry.',
        detail: error.detail,
      };
    }

    return {
      title: error.status === 0 ? 'Backend Unreachable' : `Request Error (${error.status})`,
      message: error.message,
      detail: error.detail,
    };
  }

  return {
    title: 'Unexpected Error',
    message: error instanceof Error ? error.message : 'Something went wrong.',
  };
}
