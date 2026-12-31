import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
} from 'lucide-react';
import { formatFriendlyError, getConfig, updateConfig } from '../services/api';
import type { ConfigResponse, ToastTone, VideoProvider } from '../types/api';

interface SettingsViewProps {
  onNotify: (tone: ToastTone, title: string, message: string, detail?: string) => void;
  onConfigSaved: (config: ConfigResponse) => void;
}

export function SettingsView({ onNotify, onConfigSaved }: SettingsViewProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);

  const [kaggleUsername, setKaggleUsername] = useState('');
  const [kaggleApiKey, setKaggleApiKey] = useState('');
  const [hasKaggleApiKey, setHasKaggleApiKey] = useState(false);
  const [kaggleKeyMask, setKaggleKeyMask] = useState('');

  const [ngrokAuthToken, setNgrokAuthToken] = useState('');
  const [hasNgrokAuthToken, setHasNgrokAuthToken] = useState(false);
  const [ngrokMask, setNgrokMask] = useState('');

  const [ngrokStaticDomain, setNgrokStaticDomain] = useState('');
  const [videoProvider, setVideoProvider] = useState<VideoProvider>('modal');
  const [modalVideoEndpointUrl, setModalVideoEndpointUrl] = useState('');
  const [kernelSlug, setKernelSlug] = useState('kagglelm-worker');
  const [activeTunnelUrl, setActiveTunnelUrl] = useState('');
  const [defaultIdleTimeoutMinutes, setDefaultIdleTimeoutMinutes] = useState(30);

  const [apiKeyInput, setApiKeyInput] = useState('');
  const [apiKeyMask, setApiKeyMask] = useState('');
  const [hasApiKey, setHasApiKey] = useState(false);

  const [showKaggleKey, setShowKaggleKey] = useState(false);
  const [showNgrokToken, setShowNgrokToken] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);

  const applyConfig = (cfg: ConfigResponse) => {
    setKaggleUsername(cfg.kaggleUsername);
    setHasKaggleApiKey(cfg.hasKaggleApiKey);
    setKaggleKeyMask(cfg.kaggleApiKey);
    setKaggleApiKey('');

    setHasNgrokAuthToken(cfg.hasNgrokAuthToken);
    setNgrokMask(cfg.ngrokAuthToken);
    setNgrokAuthToken('');

    setNgrokStaticDomain(cfg.ngrokStaticDomain);
    setVideoProvider(cfg.videoProvider === 'kaggle' ? 'kaggle' : 'modal');
    setModalVideoEndpointUrl(cfg.modalVideoEndpointUrl || '');
    setKernelSlug(cfg.kernelSlug || 'kagglelm-worker');
    setActiveTunnelUrl(cfg.activeTunnelUrl || '');
    setDefaultIdleTimeoutMinutes(cfg.defaultIdleTimeoutMinutes || 30);

    setHasApiKey(cfg.hasApiKey);
    setApiKeyMask(cfg.apiKey);
    setApiKeyInput('');
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const cfg = await getConfig();
        if (!active) return;
        applyConfig(cfg);
      } catch (err) {
        if (!active) return;
        const formatted = formatFriendlyError(err);
        onNotify('error', formatted.title, formatted.message, formatted.detail);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [onNotify]);

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const payload = {
        kaggleUsername: kaggleUsername.trim(),
        ...(kaggleApiKey.trim() ? { kaggleApiKey: kaggleApiKey.trim() } : {}),
        ...(ngrokAuthToken.trim() ? { ngrokAuthToken: ngrokAuthToken.trim() } : {}),
        ngrokStaticDomain: ngrokStaticDomain.trim(),
        videoProvider,
        modalVideoEndpointUrl: modalVideoEndpointUrl.trim(),
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
        kernelSlug: kernelSlug.trim() || 'kagglelm-worker',
        activeTunnelUrl: activeTunnelUrl.trim(),
        defaultIdleTimeoutMinutes,
      };

      const updated = await updateConfig(payload);
      applyConfig(updated);
      onConfigSaved(updated);
      onNotify(
        'success',
        'Settings Saved',
        'Configuration persisted to local config.json (gitignored).',
      );
    } catch (err) {
      const formatted = formatFriendlyError(err);
      onNotify('error', formatted.title, formatted.message, formatted.detail);
    } finally {
      setSaving(false);
    }
  };

  const handleGenerateKey = async () => {
    setRegenerating(true);
    try {
      const updated = await updateConfig({ regenerateApiKey: true });
      applyConfig(updated);
      onConfigSaved(updated);
      onNotify(
        'info',
        'Bearer API Key Rotated',
        `New key generated (${updated.apiKey}). Redeploy the Kaggle worker to apply it.`,
      );
    } catch (err) {
      const formatted = formatFriendlyError(err);
      onNotify('error', formatted.title, formatted.message, formatted.detail);
    } finally {
      setRegenerating(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center bg-[#09090b] text-zinc-400">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-violet-400" />
        <span className="text-xs">Loading local configuration…</span>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto bg-[#09090b] px-6 py-7">
      <form onSubmit={handleSave} className="mx-auto w-full max-w-2xl space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-zinc-100">Settings</h1>
            <p className="mt-1 text-xs text-zinc-500">
              Stored locally in{' '}
              <code className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
                backend/config.json
              </code>{' '}
              (gitignored). Secret fields remain masked when read via{' '}
              <code className="font-mono text-[11px] text-zinc-400">GET /api/config</code>.
            </p>
          </div>
          <div className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/20 bg-emerald-500/[0.06] px-2.5 py-1 text-[10px] font-medium text-emerald-300">
            <ShieldCheck className="h-3 w-3" />
            Local-only secrets
          </div>
        </div>

        {/* Kaggle Credentials */}
        <section className="rounded-2xl border border-white/[0.08] bg-[#111115] p-5">
          <h2 className="text-sm font-semibold text-zinc-100">Kaggle Credentials</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            Used per-process when running <code className="font-mono">kaggle kernels push</code>{' '}
            and <code className="font-mono">status</code>.
          </p>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="kaggle-username"
                className="mb-1.5 block text-xs font-medium text-zinc-300"
              >
                Kaggle Username
              </label>
              <input
                id="kaggle-username"
                type="text"
                value={kaggleUsername}
                onChange={(e) => setKaggleUsername(e.target.value)}
                placeholder="your-kaggle-handle"
                className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#16161b] px-3 text-xs text-zinc-100 placeholder-zinc-600 outline-none transition-colors focus:border-violet-500/60"
              />
            </div>

            <div>
              <label
                htmlFor="kernel-slug"
                className="mb-1.5 block text-xs font-medium text-zinc-300"
              >
                Kernel Slug
              </label>
              <input
                id="kernel-slug"
                type="text"
                value={kernelSlug}
                onChange={(e) => setKernelSlug(e.target.value)}
                placeholder="kagglelm-worker"
                className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#16161b] px-3 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none transition-colors focus:border-violet-500/60"
              />
            </div>
          </div>

          <div className="mt-4">
            <div className="mb-1.5 flex items-center justify-between">
              <label htmlFor="kaggle-key" className="text-xs font-medium text-zinc-300">
                Kaggle API Token / Key
              </label>
              {hasKaggleApiKey && (
                <span className="inline-flex items-center gap-1 font-mono text-[10px] text-emerald-400">
                  <CheckCircle2 className="h-3 w-3" />
                  Saved ({kaggleKeyMask})
                </span>
              )}
            </div>
            <div className="relative">
              <input
                id="kaggle-key"
                type={showKaggleKey ? 'text' : 'password'}
                value={kaggleApiKey}
                onChange={(e) => setKaggleApiKey(e.target.value)}
                placeholder={
                  hasKaggleApiKey
                    ? 'Leave blank to keep existing token/key'
                    : 'KGAT_... token or legacy kaggle.json key'
                }
                autoComplete="off"
                className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#16161b] pr-9 pl-3 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none transition-colors focus:border-violet-500/60"
              />
              <button
                type="button"
                onClick={() => setShowKaggleKey((v) => !v)}
                aria-label="Toggle Kaggle API key visibility"
                className="absolute top-1/2 right-2.5 -translate-y-1/2 text-zinc-500 transition-colors hover:text-zinc-200"
              >
                {showKaggleKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
        </section>

        {/* ngrok Tunnel */}
        <section className="rounded-2xl border border-white/[0.08] bg-[#111115] p-5">
          <h2 className="text-sm font-semibold text-zinc-100">ngrok Tunnel</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            Exposes the remote FastAPI + Ollama worker securely over HTTPS.
          </p>

          <div className="mt-4 space-y-4">
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label htmlFor="ngrok-token" className="text-xs font-medium text-zinc-300">
                  ngrok Auth Token
                </label>
                {hasNgrokAuthToken && (
                  <span className="inline-flex items-center gap-1 font-mono text-[10px] text-emerald-400">
                    <CheckCircle2 className="h-3 w-3" />
                    Saved ({ngrokMask})
                  </span>
                )}
              </div>
              <div className="relative">
                <input
                  id="ngrok-token"
                  type={showNgrokToken ? 'text' : 'password'}
                  value={ngrokAuthToken}
                  onChange={(e) => setNgrokAuthToken(e.target.value)}
                  placeholder={
                    hasNgrokAuthToken
                      ? 'Leave blank to keep existing token'
                      : 'Paste authtoken from dashboard.ngrok.com'
                  }
                  autoComplete="off"
                  className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#16161b] pr-9 pl-3 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none transition-colors focus:border-violet-500/60"
                />
                <button
                  type="button"
                  onClick={() => setShowNgrokToken((v) => !v)}
                  aria-label="Toggle ngrok token visibility"
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 text-zinc-500 transition-colors hover:text-zinc-200"
                >
                  {showNgrokToken ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="ngrok-domain" className="mb-1.5 block text-xs font-medium text-zinc-300">
                  Static Domain <span className="text-zinc-600">(optional)</span>
                </label>
                <input
                  id="ngrok-domain"
                  type="text"
                  value={ngrokStaticDomain}
                  onChange={(e) => setNgrokStaticDomain(e.target.value)}
                  placeholder="your-app.ngrok-free.app"
                  className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#16161b] px-3 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none transition-colors focus:border-violet-500/60"
                />
              </div>

              <div>
                <label htmlFor="active-tunnel-url" className="mb-1.5 block text-xs font-medium text-zinc-300">
                  Active Tunnel URL <span className="text-zinc-600">(ephemeral override)</span>
                </label>
                <input
                  id="active-tunnel-url"
                  type="text"
                  value={activeTunnelUrl}
                  onChange={(e) => setActiveTunnelUrl(e.target.value)}
                  placeholder="https://xxxx.ngrok-free.app"
                  className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#16161b] px-3 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none transition-colors focus:border-violet-500/60"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Video Provider (Modal Serverless vs Kaggle GPU) */}
        <section className="rounded-2xl border border-white/[0.08] bg-[#111115] p-5">
          <h2 className="text-sm font-semibold text-zinc-100">Video Studio Provider</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            Choose <strong className="text-zinc-300">Modal</strong> for fast serverless L4 GPUs
            (no queue, no ngrok, scales to zero) or <strong className="text-zinc-300">Kaggle</strong>{' '}
            to use your existing kernel template.
          </p>

          <div className="mt-4 space-y-4">
            <div className="grid grid-cols-2 gap-2.5 max-w-sm">
              {(['modal', 'kaggle'] as const).map((provider) => {
                const selected = videoProvider === provider;
                return (
                  <button
                    key={provider}
                    type="button"
                    onClick={() => setVideoProvider(provider)}
                    className={`rounded-xl border px-3 py-2 text-left text-xs font-medium transition-colors ${
                      selected
                        ? 'border-violet-500/50 bg-violet-500/15 text-violet-100'
                        : 'border-white/[0.08] bg-[#16161b] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-200'
                    }`}
                  >
                    <p className="capitalize">{provider === 'modal' ? 'Modal (Recommended)' : 'Kaggle GPU'}</p>
                    <p className="mt-0.5 text-[10px] font-normal text-zinc-500">
                      {provider === 'modal' ? 'L4 24 GB · scales to zero' : 'T4 ×2 · ngrok tunnel'}
                    </p>
                  </button>
                );
              })}
            </div>

            <div>
              <label
                htmlFor="modal-endpoint-url"
                className="mb-1.5 block text-xs font-medium text-zinc-300"
              >
                Modal Video Endpoint URL
              </label>
              <input
                id="modal-endpoint-url"
                type="text"
                value={modalVideoEndpointUrl}
                onChange={(e) => setModalVideoEndpointUrl(e.target.value)}
                placeholder="https://gauravjaiswal031997--kagglelm-wan22-wan22generator-generate.modal.run"
                className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#16161b] px-3 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none transition-colors focus:border-violet-500/60"
              />
              <p className="mt-1 text-[10px] text-zinc-600">
                Printed by <code className="font-mono text-zinc-400">modal/deploy-modal.ps1</code>.
                Only the <code className="font-mono text-zinc-400">generate</code> HTTPS URL is needed.
              </p>
            </div>
          </div>
        </section>

        {/* Worker Auth & Defaults */}
        <section className="rounded-2xl border border-white/[0.08] bg-[#111115] p-5">
          <h2 className="text-sm font-semibold text-zinc-100">Security &amp; Defaults</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            Protects your remote <code className="font-mono">/v1/*</code> and{' '}
            <code className="font-mono">/shutdown</code> endpoints. The local proxy attaches it
            automatically.
          </p>

          <div className="mt-4 space-y-4">
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label htmlFor="bearer-api-key" className="text-xs font-medium text-zinc-300">
                  Bearer API Key
                </label>
                {hasApiKey && (
                  <span className="inline-flex items-center gap-1 font-mono text-[10px] text-emerald-400">
                    <KeyRound className="h-3 w-3" />
                    Active ({apiKeyMask})
                  </span>
                )}
              </div>

              <div className="flex gap-2">
                <div className="relative flex-1">
                  <input
                    id="bearer-api-key"
                    type={showApiKey ? 'text' : 'password'}
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder={
                      hasApiKey
                        ? 'Leave blank to keep current key, or enter custom key'
                        : 'Auto-generated on save'
                    }
                    autoComplete="off"
                    className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#16161b] pr-9 pl-3 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none transition-colors focus:border-violet-500/60"
                  />
                  <button
                    type="button"
                    onClick={() => setShowApiKey((v) => !v)}
                    aria-label="Toggle Bearer API key visibility"
                    className="absolute top-1/2 right-2.5 -translate-y-1/2 text-zinc-500 transition-colors hover:text-zinc-200"
                  >
                    {showApiKey ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleGenerateKey}
                  disabled={regenerating}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#18181f] px-3 text-xs font-medium text-zinc-200 transition-colors hover:border-violet-500/40 hover:bg-violet-500/10 hover:text-violet-200 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${regenerating ? 'animate-spin' : ''}`} />
                  Generate Key
                </button>
              </div>
            </div>

            <div className="max-w-[200px]">
              <label htmlFor="default-idle" className="mb-1.5 block text-xs font-medium text-zinc-300">
                Default Idle Timeout (min)
              </label>
              <select
                id="default-idle"
                value={defaultIdleTimeoutMinutes}
                onChange={(e) => setDefaultIdleTimeoutMinutes(Number(e.target.value))}
                className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#16161b] px-3 text-xs text-zinc-100 outline-none transition-colors focus:border-violet-500/60"
              >
                <option value={15}>15 minutes</option>
                <option value={30}>30 minutes</option>
                <option value={60}>60 minutes</option>
              </select>
            </div>
          </div>
        </section>

        {/* Save Bar */}
        <div className="flex items-center justify-end gap-3 pt-1">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-violet-600 px-4 text-xs font-medium text-white shadow-sm shadow-violet-950/50 transition-colors hover:bg-violet-500 disabled:opacity-50"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            <span>{saving ? 'Saving…' : 'Save Settings'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
