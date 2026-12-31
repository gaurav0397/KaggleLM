import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  Download,
  Film,
  FolderCheck,
  Loader2,
  Play,
  Shuffle,
  Sparkles,
} from 'lucide-react';
import {
  formatFriendlyError,
  generateVideo,
  getVideoDownloadUrl,
  getVideoStatus,
  saveVideoToWorkspace,
} from '../services/api';
import type {
  GeneratedClip,
  StatusResponse,
  ToastTone,
  VideoJobStatusResponse,
  VideoProvider,
} from '../types/api';

interface VideoStudioProps {
  status: StatusResponse;
  videoProvider: VideoProvider;
  onChangeVideoProvider: (provider: VideoProvider) => void;
  modalVideoEndpointUrl: string;
  hasWorkspace: boolean;
  onWorkspaceMutated: () => void;
  onNotify: (tone: ToastTone, title: string, message: string, detail?: string) => void;
}

const ASPECT_PRESETS = [
  { id: 'landscape', label: '832×480', sub: '16:9 Landscape', width: 832, height: 480 },
  { id: 'vertical', label: '480×832', sub: '9:16 Reels / Shorts', width: 480, height: 832 },
] as const;

function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return mins > 0 ? `${mins}m ${String(rem).padStart(2, '0')}s` : `${rem}s`;
}

export function VideoStudio({
  status,
  videoProvider,
  onChangeVideoProvider,
  modalVideoEndpointUrl,
  hasWorkspace,
  onWorkspaceMutated,
  onNotify,
}: VideoStudioProps) {
  const [prompt, setPrompt] = useState('');
  const [negativePrompt, setNegativePrompt] = useState(
    'blurry, distorted, low quality, watermark, text overlay, flickering',
  );
  const [presetId, setPresetId] = useState<'landscape' | 'vertical'>('landscape');
  const [numFrames, setNumFrames] = useState(49);
  const [numInferenceSteps, setNumInferenceSteps] = useState(30);
  const [guidanceScale, setGuidanceScale] = useState(5.0);
  const [seedInput, setSeedInput] = useState('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [activeJob, setActiveJob] = useState<VideoJobStatusResponse | null>(null);
  const [activeClip, setActiveClip] = useState<GeneratedClip | null>(null);
  const [clips, setClips] = useState<GeneratedClip[]>([]);
  const [savingJobId, setSavingJobId] = useState<string | null>(null);

  const consecutivePollFailuresRef = useRef(0);

  const pendingMetaRef = useRef<{
    prompt: string;
    width: number;
    height: number;
    numFrames: number;
    steps: number;
    guidanceScale: number;
    seed: number | null;
  } | null>(null);

  const [activeJobProvider, setActiveJobProvider] = useState<VideoProvider>('modal');
  const [modalElapsed, setModalElapsed] = useState(0);

  const isModal = videoProvider === 'modal';
  const hasModalUrl = modalVideoEndpointUrl.trim().length > 0;
  const isVideoOnline = isModal
    ? hasModalUrl
    : status.state === 'Online' && status.mode === 'video';
  const isJobRunning =
    isSubmitting || activeJob?.status === 'queued' || activeJob?.status === 'generating';

  // Live elapsed timer during async Modal render (since Modal doesn't report per-step progress).
  useEffect(() => {
    if (!activeJob || (activeJob.status !== 'queued' && activeJob.status !== 'generating')) {
      return;
    }
    const startedAt = Date.now();
    setModalElapsed(0);
    const id = window.setInterval(() => {
      setModalElapsed(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeJob?.jobId, activeJob?.status]);

  const selectedPreset =
    ASPECT_PRESETS.find((p) => p.id === presetId) ?? ASPECT_PRESETS[0];

  const randomizeSeed = () => {
    const next = Math.floor(Math.random() * 2_147_483_647);
    setSeedInput(String(next));
  };

  // Poll GET /api/video/status/{jobId} every 5 seconds while a job is queued/generating.
  // Tolerates up to 6 transient poll blips (e.g. during CPU MP4 encoding at ~95%).
  const activeJobId = activeJob?.jobId ?? null;
  const activeJobPolling =
    activeJob?.status === 'queued' || activeJob?.status === 'generating';

  useEffect(() => {
    if (!activeJobId || !activeJobPolling) {
      return;
    }

    const jobId = activeJobId;
    let cancelled = false;
    consecutivePollFailuresRef.current = 0;

    const poll = async () => {
      try {
        const res = await getVideoStatus(jobId, activeJobProvider);
        if (cancelled) return;
        consecutivePollFailuresRef.current = 0;
        setActiveJob(res);

        if (res.status === 'done') {
          const meta = pendingMetaRef.current;
          const elapsed = res.elapsedSeconds > 0 ? res.elapsedSeconds : modalElapsed;
          const newClip: GeneratedClip = {
            jobId: res.jobId,
            prompt: meta?.prompt ?? prompt,
            width: meta?.width ?? selectedPreset.width,
            height: meta?.height ?? selectedPreset.height,
            numFrames: meta?.numFrames ?? numFrames,
            steps: meta?.steps ?? numInferenceSteps,
            guidanceScale: meta?.guidanceScale ?? guidanceScale,
            seed: meta?.seed ?? null,
            elapsedSeconds: elapsed,
            downloadUrl: getVideoDownloadUrl(res.jobId, activeJobProvider),
            createdAt: Date.now(),
            provider: activeJobProvider,
          };
          setActiveClip(newClip);
          setClips((prev) => [newClip, ...prev.filter((c) => c.jobId !== newClip.jobId)]);
          onNotify(
            'success',
            activeJobProvider === 'modal' ? 'Video Ready (Modal)' : 'Video Ready',
            `Rendered in ${formatElapsed(elapsed)} (${newClip.width}×${newClip.height}).`,
          );
        } else if (res.status === 'error') {
          onNotify('error', 'Video Render Failed', res.error ?? 'Remote generation failed.');
        }
      } catch (err) {
        if (cancelled) return;
        consecutivePollFailuresRef.current += 1;
        if (consecutivePollFailuresRef.current >= 6) {
          const formatted = formatFriendlyError(err);
          const displayMessage =
            formatted.title.includes('(404)')
              ? activeJobProvider === 'modal'
                ? 'Modal status endpoint returned 404. Redeploy modal/modal_wan22.py and paste the new ...-api.modal.run URL in Settings.'
                : 'Remote Kaggle worker crashed or stopped (HTTP 404 — usually an out-of-memory kill during VAE decode). Redeploy to use the new Dual-T4 low-RAM worker.'
              : formatted.message;
          setActiveJob((prev) =>
            prev
              ? { ...prev, status: 'error', error: displayMessage }
              : prev,
          );
          onNotify('error', formatted.title, displayMessage, formatted.detail);
        }
      }
    };

    const intervalId = window.setInterval(() => {
      void poll();
    }, 5000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [activeJobId, activeJobPolling, guidanceScale, numFrames, numInferenceSteps, onNotify, prompt, selectedPreset.height, selectedPreset.width]);

  const handleGenerate = useCallback(async () => {
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt || !isVideoOnline || isJobRunning) return;

    const parsedSeed = seedInput.trim() === '' ? null : Number.parseInt(seedInput.trim(), 10);
    const seed = parsedSeed !== null && Number.isFinite(parsedSeed) ? parsedSeed : null;

    setIsSubmitting(true);
    setActiveJob(null);
    setActiveJobProvider(videoProvider);

    const requestPayload = {
      prompt: trimmedPrompt,
      negativePrompt: negativePrompt.trim(),
      width: selectedPreset.width,
      height: selectedPreset.height,
      numFrames,
      numInferenceSteps,
      guidanceScale,
      seed,
    };

    pendingMetaRef.current = {
      prompt: trimmedPrompt,
      width: selectedPreset.width,
      height: selectedPreset.height,
      numFrames,
      steps: numInferenceSteps,
      guidanceScale,
      seed,
    };

    try {
      const res = await generateVideo(requestPayload, videoProvider);
      setActiveJob({
        jobId: res.jobId,
        status: res.status,
        progress: 0,
        elapsedSeconds: 0,
        error: null,
      });
      onNotify(
        'info',
        videoProvider === 'modal' ? 'Modal Job Spawned' : 'Video Job Queued',
        `Job ${res.jobId} started on ${videoProvider === 'modal' ? 'Modal L4' : 'Kaggle T4'}.`,
      );
    } catch (err) {
      const formatted = formatFriendlyError(err);
      onNotify('error', formatted.title, formatted.message, formatted.detail);
    } finally {
      setIsSubmitting(false);
    }
  }, [
    guidanceScale,
    isJobRunning,
    isVideoOnline,
    negativePrompt,
    numFrames,
    numInferenceSteps,
    onNotify,
    prompt,
    seedInput,
    selectedPreset.height,
    selectedPreset.width,
    videoProvider,
  ]);

  const handleSaveToWorkspace = async (clip: GeneratedClip) => {
    if (!hasWorkspace) {
      onNotify(
        'warning',
        'No Workspace Open',
        'Open a project folder in the left sidebar first to save videos locally.',
      );
      return;
    }

    setSavingJobId(clip.jobId);
    try {
      const saved = await saveVideoToWorkspace(clip.jobId, clip.provider ?? activeJobProvider);
      setClips((prev) =>
        prev.map((c) => (c.jobId === clip.jobId ? { ...c, savedPath: saved.path } : c)),
      );
      setActiveClip((prev) =>
        prev?.jobId === clip.jobId ? { ...prev, savedPath: saved.path } : prev,
      );
      onWorkspaceMutated();
      onNotify('success', 'Saved to Workspace', saved.path);
    } catch (err) {
      const formatted = formatFriendlyError(err);
      onNotify('error', formatted.title, formatted.message, formatted.detail);
    } finally {
      setSavingJobId(null);
    }
  };

  const progressPct = activeJob ? Math.round(Math.min(1, Math.max(0, activeJob.progress)) * 100) : 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#09090b]">
      {/* Sub-header with compact Modal | Kaggle provider pill */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] px-4">
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-2">
            <Film className="h-3.5 w-3.5 text-violet-400" />
            <span className="text-xs font-medium text-zinc-200">Video Studio</span>
            <span className="text-zinc-700">/</span>
            <span className="hidden font-mono text-[11px] text-zinc-400 sm:inline">
              Wan-AI/Wan2.2-TI2V-5B-Diffusers
            </span>
          </div>

          <div
            role="group"
            aria-label="Video provider"
            className="inline-flex shrink-0 items-center rounded-full border border-white/[0.08] bg-[#141418] p-0.5"
          >
            {(['modal', 'kaggle'] as const).map((provider) => {
              const active = videoProvider === provider;
              return (
                <button
                  key={provider}
                  type="button"
                  onClick={() => onChangeVideoProvider(provider)}
                  className={`rounded-full px-2.5 py-0.5 text-[10px] font-medium capitalize transition-colors ${
                    active
                      ? provider === 'modal'
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : 'bg-violet-600 text-white shadow-sm'
                      : 'text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  {provider}
                </button>
              );
            })}
          </div>
        </div>

        {isModal ? (
          <span
            className={`rounded-full border px-2.5 py-0.5 text-[10px] font-medium ${
              hasModalUrl
                ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/25 bg-amber-500/10 text-amber-300'
            }`}
          >
            {hasModalUrl ? 'Modal Serverless Ready (L4)' : 'Set Modal Endpoint URL in Settings'}
          </span>
        ) : (
          !isVideoOnline && (
            <span className="rounded-full border border-amber-500/25 bg-amber-500/10 px-2.5 py-0.5 text-[10px] font-medium text-amber-300">
              {status.mode === 'video'
                ? `Video worker ${status.state.toLowerCase()}…`
                : 'Switch top toggle to Video & click Deploy'}
            </span>
          )
        )}
      </div>

      {/* Main 2-column studio */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-5 overflow-y-auto p-5 lg:grid-cols-[400px_1fr]">
        {/* Left: Prompt & Generation Controls */}
        <section className="flex flex-col gap-4 rounded-2xl border border-white/[0.08] bg-[#111115] p-4">
          <div>
            <label htmlFor="video-prompt" className="mb-1.5 block text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Prompt
            </label>
            <textarea
              id="video-prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={4}
              placeholder="Cinematic tracking shot of a neon-lit cyberpunk alley in the rain, reflections on wet asphalt, slow motion, 35mm film grain..."
              className="w-full resize-y rounded-xl border border-white/[0.08] bg-[#16161b] p-3 text-xs leading-relaxed text-zinc-100 placeholder-zinc-600 outline-none transition-colors focus:border-violet-500/60"
            />
          </div>

          <div>
            <label htmlFor="video-neg-prompt" className="mb-1.5 block text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Negative Prompt <span className="normal-case text-zinc-600">(optional)</span>
            </label>
            <textarea
              id="video-neg-prompt"
              value={negativePrompt}
              onChange={(e) => setNegativePrompt(e.target.value)}
              rows={2}
              className="w-full resize-none rounded-xl border border-white/[0.08] bg-[#16161b] p-2.5 text-xs text-zinc-300 placeholder-zinc-600 outline-none transition-colors focus:border-violet-500/60"
            />
          </div>

          {/* Aspect / Resolution Presets */}
          <div>
            <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Resolution (T4-safe)
            </span>
            <div className="grid grid-cols-2 gap-2">
              {ASPECT_PRESETS.map((preset) => {
                const selected = presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setPresetId(preset.id)}
                    className={`rounded-xl border px-3 py-2 text-left transition-colors ${
                      selected
                        ? 'border-violet-500/50 bg-violet-500/15 text-violet-100'
                        : 'border-white/[0.08] bg-[#16161b] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-200'
                    }`}
                  >
                    <p className="font-mono text-xs font-medium">{preset.label}</p>
                    <p className="text-[10px] text-zinc-500">{preset.sub}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Frames Slider */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                Frames (16 fps)
              </span>
              <div className="flex items-center gap-1.5">
                {[49, 81].map((presetVal) => (
                  <button
                    key={presetVal}
                    type="button"
                    onClick={() => setNumFrames(presetVal)}
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors ${
                      numFrames === presetVal
                        ? 'bg-violet-500/25 text-violet-200'
                        : 'bg-white/[0.05] text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    {presetVal}
                  </button>
                ))}
                <span className="rounded-md border border-white/[0.08] bg-[#16161b] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-violet-300">
                  {numFrames}
                </span>
              </div>
            </div>
            <input
              type="range"
              min={17}
              max={97}
              step={4}
              value={numFrames}
              onChange={(e) => setNumFrames(Number(e.target.value))}
              className="studio-slider w-full"
            />
            <p className="mt-1 text-[10px] text-zinc-600">
              ~{(numFrames / 16).toFixed(1)}s clip · Wan uses 4k+1 frames
            </p>
          </div>

          {/* Steps & Guidance */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  Steps
                </span>
                <span className="font-mono text-[11px] tabular-nums text-zinc-200">
                  {numInferenceSteps}
                </span>
              </div>
              <input
                type="range"
                min={10}
                max={50}
                step={1}
                value={numInferenceSteps}
                onChange={(e) => setNumInferenceSteps(Number(e.target.value))}
                className="studio-slider w-full"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  Guidance
                </span>
                <span className="font-mono text-[11px] tabular-nums text-zinc-200">
                  {guidanceScale.toFixed(1)}
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={12}
                step={0.5}
                value={guidanceScale}
                onChange={(e) => setGuidanceScale(Number(e.target.value))}
                className="studio-slider w-full"
              />
            </div>
          </div>

          {/* Optional Seed */}
          <div>
            <label htmlFor="video-seed" className="mb-1.5 block text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Seed <span className="normal-case text-zinc-600">(blank = random)</span>
            </label>
            <div className="flex gap-2">
              <input
                id="video-seed"
                type="text"
                inputMode="numeric"
                value={seedInput}
                onChange={(e) => setSeedInput(e.target.value.replace(/[^\d]/g, ''))}
                placeholder="Random"
                className="h-8 flex-1 rounded-lg border border-white/[0.08] bg-[#16161b] px-2.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-violet-500/60"
              />
              <button
                type="button"
                onClick={randomizeSeed}
                title="Random seed"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-[#16161b] text-zinc-400 transition-colors hover:border-white/[0.18] hover:text-zinc-100"
              >
                <Shuffle className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleGenerate()}
            disabled={!isVideoOnline || !prompt.trim() || isJobRunning}
            className="mt-1 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-violet-600 text-xs font-semibold text-white shadow-sm shadow-violet-950/60 transition-colors hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isJobRunning ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            <span>
              {isSubmitting
                ? isModal
                  ? `Rendering on Modal… ${formatElapsed(modalElapsed)}`
                  : 'Queuing…'
                : activeJob?.status === 'queued'
                  ? 'Queued on Kaggle…'
                  : activeJob?.status === 'generating'
                    ? `Generating… ${progressPct}%`
                    : 'Generate Video'}
            </span>
          </button>
        </section>

        {/* Right: Job Status + Video Player + Recent Clips Gallery */}
        <section className="flex min-w-0 flex-col gap-4">
          {/* Live Job Status Panel */}
          {activeJob && (activeJob.status === 'queued' || activeJob.status === 'generating' || activeJob.status === 'error') && (
            <div
              className={`rounded-2xl border p-4 ${
                activeJob.status === 'error'
                  ? 'border-rose-500/30 bg-rose-500/[0.06]'
                  : 'border-violet-500/30 bg-[#14131c]'
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  {activeJob.status === 'error' ? (
                    <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                  ) : (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-violet-400" />
                  )}
                  <div>
                    <p className="text-xs font-semibold text-zinc-100">
                      {activeJob.status === 'queued'
                        ? 'Queued for GPU render…'
                        : activeJob.status === 'generating'
                          ? `Generating… (${progressPct}%)`
                          : 'Generation Failed'}
                    </p>
                    <p className="font-mono text-[10px] text-zinc-500">
                      Job {activeJob.jobId}
                    </p>
                  </div>
                </div>

                <span className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-black/30 px-2.5 py-0.5 font-mono text-[11px] tabular-nums text-zinc-300">
                  <Clock className="h-3 w-3 text-zinc-500" />
                  {formatElapsed(activeJob.elapsedSeconds > 0 ? activeJob.elapsedSeconds : modalElapsed)}
                </span>
              </div>

              {activeJob.status !== 'error' && (
                <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className="h-full rounded-full bg-violet-500 transition-[width] duration-500"
                    style={{ width: `${Math.max(4, progressPct)}%` }}
                  />
                </div>
              )}

              {activeJob.error && (
                <pre className="mt-2.5 max-h-28 overflow-auto rounded-lg border border-rose-500/20 bg-black/40 p-2.5 font-mono text-[10px] text-rose-200 whitespace-pre-wrap">
                  {activeJob.error}
                </pre>
              )}
            </div>
          )}

          {/* Video Player Card */}
          <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111115]">
            {activeClip ? (
              <div>
                <div className="flex items-center justify-center bg-black/80">
                  <video
                    key={activeClip.jobId}
                    src={activeClip.downloadUrl}
                    controls
                    autoPlay
                    loop
                    className="max-h-[460px] w-full object-contain"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium text-zinc-200">
                      {activeClip.prompt}
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] text-zinc-500">
                      {activeClip.width}×{activeClip.height} · {activeClip.numFrames}f ·{' '}
                      {activeClip.steps} steps · {formatElapsed(activeClip.elapsedSeconds)}
                      {activeClip.seed !== null ? ` · seed ${activeClip.seed}` : ''}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <a
                      href={activeClip.downloadUrl}
                      download={`kagglelm-${activeClip.jobId}.mp4`}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#18181f] px-3 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.2] hover:text-white"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download MP4
                    </a>

                    <button
                      type="button"
                      onClick={() => void handleSaveToWorkspace(activeClip)}
                      disabled={savingJobId === activeClip.jobId || Boolean(activeClip.savedPath)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-violet-600 px-3 text-xs font-medium text-white transition-colors hover:bg-violet-500 disabled:opacity-60"
                    >
                      {savingJobId === activeClip.jobId ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : activeClip.savedPath ? (
                        <Check className="h-3.5 w-3.5 text-emerald-200" />
                      ) : (
                        <FolderCheck className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {activeClip.savedPath ? 'Saved' : 'Save to Workspace'}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex h-[320px] flex-col items-center justify-center p-6 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-violet-500/25 bg-violet-500/10 text-violet-300">
                  <Film className="h-5 w-5" />
                </div>
                <h2 className="mt-4 text-sm font-semibold text-zinc-200">
                  {isModal ? 'Modal Serverless (scales to zero)' : 'Wan 2.2 Video Preview'}
                </h2>
                <p className="mt-1 max-w-sm text-xs leading-relaxed text-zinc-500">
                  {isModal ? (
                    <>
                      Ready to generate on <strong className="font-medium text-emerald-300">Modal L4 GPU</strong> — no Kaggle queue or ngrok needed. Generated MP4 clips will play right here.
                    </>
                  ) : (
                    <>
                      Select <strong className="font-medium text-violet-300">Video</strong> in the top bar and deploy to Kaggle. Once Online, generated MP4 clips will play right here.
                    </>
                  )}
                </p>
              </div>
            )}
          </div>

          {/* Recent Clips Gallery */}
          <div className="rounded-2xl border border-white/[0.08] bg-[#111115] p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                Recent Clips (This Session)
              </h3>
              <span className="font-mono text-[10px] text-zinc-600">{clips.length}</span>
            </div>

            {clips.length === 0 ? (
              <p className="py-2 text-xs text-zinc-600">
                Generated videos appear here for instant replay and download.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {clips.map((clip) => {
                  const selected = activeClip?.jobId === clip.jobId;
                  return (
                    <div
                      key={clip.jobId}
                      className={`flex items-center gap-2.5 rounded-xl border p-2.5 transition-colors ${
                        selected
                          ? 'border-violet-500/45 bg-violet-500/10'
                          : 'border-white/[0.06] bg-white/[0.02] hover:border-white/[0.14]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setActiveClip(clip)}
                        title="Replay clip"
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-violet-300 hover:bg-violet-600 hover:text-white"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveClip(clip)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <p className="truncate text-xs font-medium text-zinc-200">{clip.prompt}</p>
                        <p className="font-mono text-[10px] text-zinc-500">
                          {clip.width}×{clip.height} · {clip.numFrames}f
                          {clip.savedPath ? ' · saved' : ''}
                        </p>
                      </button>
                      <a
                        href={clip.downloadUrl}
                        download={`kagglelm-${clip.jobId}.mp4`}
                        title="Download MP4"
                        className="rounded-md p-1.5 text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
