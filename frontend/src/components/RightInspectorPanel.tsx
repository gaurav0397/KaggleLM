import { useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  PanelRightClose,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import { OPENAI_BASE_URL } from '../services/api';

interface RightInspectorPanelProps {
  open: boolean;
  onClose: () => void;
  systemPrompt: string;
  onChangeSystemPrompt: (value: string) => void;
  onResetSystemPrompt: () => void;
  temperature: number;
  onChangeTemperature: (value: number) => void;
  activeModel: string;
}

type SnippetTab = 'vscode' | 'visualstudio' | 'curl';

function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[10px] font-medium text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100"
    >
      {copied ? (
        <>
          <Check className="h-3 w-3 text-emerald-400" />
          <span className="text-emerald-300">Copied</span>
        </>
      ) : (
        <>
          <Copy className="h-3 w-3" />
          <span>{label}</span>
        </>
      )}
    </button>
  );
}

export function RightInspectorPanel({
  open,
  onClose,
  systemPrompt,
  onChangeSystemPrompt,
  onResetSystemPrompt,
  temperature,
  onChangeTemperature,
  activeModel,
}: RightInspectorPanelProps) {
  const [tab, setTab] = useState<SnippetTab>('vscode');

  if (!open) return null;

  const modelId = activeModel.trim() || 'qwen2.5-coder:14b';

  const snippets: Record<SnippetTab, string> = {
    vscode: `{
  "models": [
    {
      "title": "KaggleLM (${modelId})",
      "provider": "openai",
      "model": "${modelId}",
      "apiBase": "${OPENAI_BASE_URL}",
      "apiKey": "local-proxy"
    }
  ]
}`,
    visualstudio: `Provider:     OpenAI Compatible (BYOM)
Endpoint URL: ${OPENAI_BASE_URL}
Model ID:     ${modelId}
API Key:      local-proxy

// Note: The local .NET proxy automatically
// injects your real Bearer token to Kaggle.`,
    curl: `curl ${OPENAI_BASE_URL}/chat/completions \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${modelId}",
    "stream": true,
    "messages": [
      { "role": "user", "content": "Hello!" }
    ]
  }'`,
  };

  return (
    <aside className="flex w-[312px] shrink-0 flex-col border-l border-white/[0.08] bg-[#0e0e11]">
      {/* Header */}
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-white/[0.08] px-3.5">
        <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
          <SlidersHorizontal className="h-3.5 w-3.5 text-violet-400" />
          <span>Parameters &amp; IDE</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="Collapse panel"
          aria-label="Collapse inspector panel"
          className="rounded-md p-1 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200"
        >
          <PanelRightClose className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-3.5">
        {/* System Prompt */}
        <section>
          <div className="mb-1.5 flex items-center justify-between">
            <label
              htmlFor="system-prompt-input"
              className="text-[11px] font-medium uppercase tracking-wider text-zinc-500"
            >
              System Prompt
            </label>
            <button
              type="button"
              onClick={onResetSystemPrompt}
              className="inline-flex items-center gap-1 text-[10px] text-zinc-500 transition-colors hover:text-zinc-200"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              Reset
            </button>
          </div>
          <textarea
            id="system-prompt-input"
            value={systemPrompt}
            onChange={(e) => onChangeSystemPrompt(e.target.value)}
            rows={4}
            placeholder="Guide how the model responds…"
            className="w-full resize-y rounded-lg border border-white/[0.08] bg-[#141418] p-2.5 text-xs leading-relaxed text-zinc-200 placeholder-zinc-600 outline-none transition-colors focus:border-violet-500/60"
          />
        </section>

        {/* Temperature */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <label
              htmlFor="temperature-slider"
              className="text-[11px] font-medium uppercase tracking-wider text-zinc-500"
            >
              Temperature
            </label>
            <span className="rounded-md border border-white/[0.08] bg-[#141418] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-violet-300">
              {temperature.toFixed(2)}
            </span>
          </div>
          <input
            id="temperature-slider"
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={temperature}
            onChange={(e) => onChangeTemperature(Number(e.target.value))}
            className="studio-slider w-full"
          />
          <div className="mt-1 flex justify-between text-[10px] text-zinc-600">
            <span>Precise (0.0)</span>
            <span>Balanced</span>
            <span>Creative (2.0)</span>
          </div>
        </section>

        <div className="border-t border-white/[0.06]" />

        {/* IDE Connection Card */}
        <section className="rounded-xl border border-white/[0.08] bg-[#131317] p-3">
          <div className="mb-3 flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-md border border-violet-500/25 bg-violet-500/15 text-violet-300">
              <Code2 className="h-3.5 w-3.5" />
            </div>
            <div>
              <h3 className="text-xs font-semibold text-zinc-100">IDE Connection</h3>
              <p className="text-[10px] text-zinc-500">OpenAI-compatible local proxy</p>
            </div>
          </div>

          <div className="space-y-2.5">
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  Base URL
                </span>
                <CopyButton value={OPENAI_BASE_URL} />
              </div>
              <div className="truncate rounded-md border border-white/[0.06] bg-black/35 px-2.5 py-1.5 font-mono text-[11px] text-zinc-200">
                {OPENAI_BASE_URL}
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  Active Model ID
                </span>
                <CopyButton value={modelId} />
              </div>
              <div className="truncate rounded-md border border-white/[0.06] bg-black/35 px-2.5 py-1.5 font-mono text-[11px] text-violet-300">
                {modelId}
              </div>
            </div>
          </div>

          {/* Snippet Tabs */}
          <div className="mt-3.5">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <div className="inline-flex rounded-md border border-white/[0.08] bg-black/30 p-0.5">
                {(
                  [
                    { id: 'vscode', label: 'VS Code' },
                    { id: 'visualstudio', label: 'Visual Studio' },
                    { id: 'curl', label: 'cURL' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`rounded px-2 py-0.5 text-[10px] font-medium transition-colors ${
                      tab === item.id
                        ? 'bg-white/[0.1] text-zinc-100'
                        : 'text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <CopyButton value={snippets[tab]} />
            </div>
            <pre className="max-h-56 overflow-auto rounded-lg border border-white/[0.06] bg-black/45 p-2.5 font-mono text-[10px] leading-relaxed text-zinc-300 whitespace-pre">
              {snippets[tab]}
            </pre>
          </div>
        </section>
      </div>
    </aside>
  );
}
