import {
  ChevronDown,
  Clock,
  Film,
  Loader2,
  MessageSquareText,
  Rocket,
  Square,
  Timer,
} from 'lucide-react';
import {
  CUSTOM_MODEL_OPTION,
  DEFAULT_VIDEO_MODEL_ID,
  IDLE_TIMEOUT_OPTIONS,
  MODEL_PRESETS,
  type StatusResponse,
  type WorkerMode,
  type WorkerState,
} from '../types/api';
import { MAX_SESSION_SECONDS } from '../hooks/useWorkerStatus';

interface DeployControlBarProps {
  deployMode: WorkerMode;
  onChangeDeployMode: (mode: WorkerMode) => void;
  selectedPreset: string;
  onSelectPreset: (value: string) => void;
  customModel: string;
  onChangeCustomModel: (value: string) => void;
  idleTimeoutMinutes: number;
  onChangeIdleTimeout: (minutes: number) => void;
  status: StatusResponse;
  backendConnected: boolean;
  displayUptimeSeconds: number | null;
  displayIdleSeconds: number | null;
  isDeploying: boolean;
  isStopping: boolean;
  onDeploy: () => void;
  onStop: () => void;
}

const PILL_STYLES: Record<
  WorkerState,
  { wrap: string; dot: string; text: string }
> = {
  Offline: {
    wrap: 'border-white/[0.1] bg-white/[0.03]',
    dot: 'bg-zinc-500',
    text: 'text-zinc-400',
  },
  Queued: {
    wrap: 'border-sky-500/30 bg-sky-500/10',
    dot: 'bg-sky-400 animate-pulse',
    text: 'text-sky-300',
  },
  Booting: {
    wrap: 'border-amber-500/30 bg-amber-500/10',
    dot: 'bg-amber-400 animate-pulse',
    text: 'text-amber-300',
  },
  Online: {
    wrap: 'border-emerald-500/30 bg-emerald-500/10',
    dot: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]',
    text: 'text-emerald-300',
  },
  Error: {
    wrap: 'border-rose-500/30 bg-rose-500/10',
    dot: 'bg-rose-400',
    text: 'text-rose-300',
  },
};

function formatHms(totalSeconds: number | null): string {
  if (totalSeconds === null || totalSeconds < 0) return '--:--:--';
  const clamped = Math.floor(totalSeconds);
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatIdle(totalSeconds: number | null): string {
  if (totalSeconds === null) return '--:--';
  if (totalSeconds < 0) return 'Off';
  const clamped = Math.floor(totalSeconds);
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function DeployControlBar({
  deployMode,
  onChangeDeployMode,
  selectedPreset,
  onSelectPreset,
  customModel,
  onChangeCustomModel,
  idleTimeoutMinutes,
  onChangeIdleTimeout,
  status,
  backendConnected,
  displayUptimeSeconds,
  displayIdleSeconds,
  isDeploying,
  isStopping,
  onDeploy,
  onStop,
}: DeployControlBarProps) {
  const pill = PILL_STYLES[status.state];
  const isCustom = selectedPreset === CUSTOM_MODEL_OPTION;
  const isVideoMode = deployMode === 'video';
  const effectiveModel = isVideoMode
    ? DEFAULT_VIDEO_MODEL_ID
    : (isCustom ? customModel : selectedPreset).trim();
  const canStop =
    !isStopping &&
    (status.state === 'Online' ||
      status.state === 'Booting' ||
      status.state === 'Queued');

  const sessionPct =
    displayUptimeSeconds !== null
      ? Math.min(100, Math.round((displayUptimeSeconds / MAX_SESSION_SECONDS) * 1000) / 10)
      : 0;

  const idleUrgent = displayIdleSeconds !== null && displayIdleSeconds >= 0 && displayIdleSeconds < 300;

  return (
    <header className="shrink-0 border-b border-white/[0.08] bg-[#0c0c0f]/95 backdrop-blur-md">
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-2.5 px-4 py-2">
        {/* Left group: Mode toggle + Model selector + Custom input + Idle timeout */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Compact LLM | Video Mode Toggle */}
          <div
            role="group"
            aria-label="Worker deploy mode"
            className="inline-flex h-8 items-center rounded-lg border border-white/[0.1] bg-[#141418] p-0.5"
          >
            <button
              type="button"
              onClick={() => onChangeDeployMode('llm')}
              className={`inline-flex h-full items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors ${
                !isVideoMode
                  ? 'bg-white/[0.12] text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <MessageSquareText className="h-3 w-3" />
              LLM
            </button>
            <button
              type="button"
              onClick={() => onChangeDeployMode('video')}
              className={`inline-flex h-full items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors ${
                isVideoMode
                  ? 'bg-violet-600 text-white shadow-sm'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <Film className="h-3 w-3" />
              Video
            </button>
          </div>

          {isVideoMode ? (
            <div className="inline-flex h-8 items-center gap-2 rounded-lg border border-violet-500/25 bg-violet-500/10 px-2.5 font-mono text-xs text-violet-200">
              <Film className="h-3.5 w-3.5 text-violet-300" />
              <span>Wan 2.2 TI2V-5B</span>
              <span className="text-[10px] font-sans text-violet-300/70">FP16 · T4</span>
            </div>
          ) : (
            <>
              <div className="relative">
                <select
                  aria-label="Target Ollama model"
                  value={selectedPreset}
                  onChange={(e) => onSelectPreset(e.target.value)}
                  className="h-8 appearance-none rounded-lg border border-white/[0.1] bg-[#141418] py-0 pr-7 pl-2.5 font-mono text-xs text-zinc-100 outline-none transition-colors hover:border-white/[0.18] focus:border-violet-500/60"
                >
                  {MODEL_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id} className="bg-[#141418] text-zinc-100">
                      {preset.label} — {preset.description} ({preset.vramHint})
                    </option>
                  ))}
                  <option value={CUSTOM_MODEL_OPTION} className="bg-[#141418] text-zinc-100">
                    Custom model…
                  </option>
                </select>
                <ChevronDown className="pointer-events-none absolute top-1/2 right-2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              </div>

              {isCustom && (
                <input
                  type="text"
                  value={customModel}
                  onChange={(e) => onChangeCustomModel(e.target.value)}
                  placeholder="e.g. llama3.3:70b-instruct-q2_K"
                  className="h-8 w-52 rounded-lg border border-white/[0.1] bg-[#141418] px-2.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none transition-colors focus:border-violet-500/60"
                />
              )}
            </>
          )}

          {/* Auto-Idle Timeout */}
          <div className="relative flex items-center">
            <Timer className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-500" />
            <select
              aria-label="Auto-idle timeout"
              value={idleTimeoutMinutes}
              onChange={(e) => onChangeIdleTimeout(Number(e.target.value))}
              className="h-8 appearance-none rounded-lg border border-white/[0.1] bg-[#141418] py-0 pr-6 pl-7 text-xs text-zinc-200 outline-none transition-colors hover:border-white/[0.18] focus:border-violet-500/60"
            >
              {IDLE_TIMEOUT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value} className="bg-[#141418] text-zinc-100">
                  Idle {opt.label}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute top-1/2 right-1.5 h-3 w-3 -translate-y-1/2 text-zinc-500" />
          </div>

          {/* Deploy & Stop Buttons */}
          <button
            type="button"
            onClick={onDeploy}
            disabled={isDeploying || !effectiveModel}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-violet-600 px-3 text-xs font-medium text-white shadow-sm shadow-violet-950/50 transition-colors hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isDeploying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Rocket className="h-3.5 w-3.5" />
            )}
            <span>{isDeploying ? 'Deploying…' : 'Deploy to Kaggle'}</span>
          </button>

          <button
            type="button"
            onClick={onStop}
            disabled={!canStop}
            title="Send authenticated POST /shutdown to remote Kaggle GPU worker"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#16161a] px-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isStopping ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Square className="h-3 w-3 fill-current" />
            )}
            <span>Stop Server</span>
          </button>
        </div>

        {/* Right group: Live Status Pill + Session Timer + Idle Countdown */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Session timer vs 12 hr max */}
          <div
            title="Session uptime vs. Kaggle 12-hour background limit"
            className="flex flex-col gap-0.5 rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1"
          >
            <div className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-zinc-300">
              <Clock className="h-3 w-3 text-zinc-500" />
              <span>{formatHms(displayUptimeSeconds)}</span>
              <span className="text-zinc-600">/ 12:00:00</span>
            </div>
            <div className="h-0.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full bg-violet-500/80 transition-[width] duration-500"
                style={{ width: `${sessionPct}%` }}
              />
            </div>
          </div>

          {/* Idle countdown */}
          <div
            title="Time remaining before automatic idle GPU shutdown"
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] tabular-nums ${
              idleUrgent
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                : 'border-white/[0.06] bg-white/[0.02] text-zinc-300'
            }`}
          >
            <Timer className={`h-3 w-3 ${idleUrgent ? 'text-amber-400' : 'text-zinc-500'}`} />
            <span className="text-[10px] font-sans uppercase tracking-wider text-zinc-500">
              Idle
            </span>
            <span>{formatIdle(displayIdleSeconds)}</span>
          </div>

          {/* Status Pill */}
          <div
            title={
              backendConnected
                ? status.message
                : 'Local backend at http://localhost:5000 is unreachable'
            }
            className={`inline-flex h-8 items-center gap-2 rounded-full border px-3 text-xs font-medium ${
              backendConnected ? pill.wrap : 'border-rose-500/30 bg-rose-500/10'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${backendConnected ? pill.dot : 'bg-rose-400'}`}
            />
            <span className={backendConnected ? pill.text : 'text-rose-300'}>
              {backendConnected
                ? `${status.state}${status.mode === 'video' ? ' · Video' : ''}`
                : 'API Down'}
            </span>
          </div>
        </div>
      </div>
    </header>
  );
}
