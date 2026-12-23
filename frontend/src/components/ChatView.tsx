import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FilePlus2,
  Loader2,
  PanelRightOpen,
  Paperclip,
  Play,
  Sparkles,
  Square,
  Terminal,
  User,
  X,
} from 'lucide-react';
import type {
  AgentAction,
  ChatMessage,
  ChatMode,
  ContextAttachment,
  WorkerState,
} from '../types/api';
import { MarkdownMessage } from './MarkdownMessage';
import { RightInspectorPanel } from './RightInspectorPanel';

interface ChatViewProps {
  messages: ChatMessage[];
  isStreaming: boolean;
  onSend: (text: string) => void;
  onStopGeneration: () => void;
  chatMode: ChatMode;
  onChangeChatMode: (mode: ChatMode) => void;
  attachments: ContextAttachment[];
  onRemoveAttachment: (path: string) => void;
  focusSignal: number;
  onApproveAction: (messageId: string, actionId: string) => void;
  onRejectAction: (messageId: string, actionId: string) => void;
  systemPrompt: string;
  onChangeSystemPrompt: (value: string) => void;
  onResetSystemPrompt: () => void;
  temperature: number;
  onChangeTemperature: (value: number) => void;
  activeModel: string;
  workerState: WorkerState;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
}

const STARTER_PROMPTS = [
  'Write a thread-safe LRU cache in C# (.NET 9) with O(1) get/put.',
  'Review this pattern: async void event handlers vs Task-returning methods.',
  'Generate a minimal FastAPI SSE streaming endpoint with clean cancellation.',
  'Explain when to pick Qwen2.5-Coder 32B Q4 vs DeepSeek-R1 14B on T4 ×2.',
];

function ActionCard({
  messageId,
  action,
  onApprove,
  onReject,
}: {
  messageId: string;
  action: AgentAction;
  onApprove: (messageId: string, actionId: string) => void;
  onReject: (messageId: string, actionId: string) => void;
}) {
  const [expanded, setExpanded] = useState(action.type !== 'read_file');

  if (action.type === 'read_file') {
    return (
      <div className="mt-2 flex items-center gap-2 rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5 text-[11px] text-zinc-400">
        {action.status === 'running' ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-violet-400" />
        ) : action.status === 'error' ? (
          <X className="h-3.5 w-3.5 shrink-0 text-rose-400" />
        ) : (
          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        )}
        <span className="font-mono text-zinc-300">{action.path}</span>
        {action.resultSummary && (
          <span
            className={`ml-auto text-[10px] ${
              action.status === 'error' ? 'text-rose-400' : 'text-zinc-500'
            }`}
          >
            {action.resultSummary}
          </span>
        )}
      </div>
    );
  }

  const isWrite = action.type === 'write_file';
  const Icon = isWrite ? FilePlus2 : Terminal;
  const label = isWrite ? action.path : action.command;
  const isPending = action.status === 'pending';
  const isRunning = action.status === 'running';

  return (
    <div
      className={`mt-2.5 overflow-hidden rounded-xl border ${
        action.status === 'applied'
          ? 'border-emerald-500/25 bg-emerald-500/[0.03]'
          : action.status === 'error'
            ? 'border-rose-500/25 bg-rose-500/[0.03]'
            : action.status === 'rejected'
              ? 'border-white/[0.06] bg-white/[0.01] opacity-70'
              : 'border-violet-500/30 bg-[#15141c]'
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] px-3 py-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          )}
          <Icon
            className={`h-3.5 w-3.5 shrink-0 ${
              isWrite ? 'text-violet-300' : 'text-sky-300'
            }`}
          />
          <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            {isWrite ? 'Write File' : 'Run Command'}
          </span>
          <span className="truncate font-mono text-[11px] text-zinc-200">{label}</span>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {isPending ? (
            <>
              <button
                type="button"
                onClick={() => onReject(messageId, action.id)}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-white/[0.1] bg-white/[0.03] px-2 text-[10px] font-medium text-zinc-300 transition-colors hover:border-rose-500/35 hover:bg-rose-500/10 hover:text-rose-200"
              >
                <X className="h-3 w-3" />
                {isWrite ? 'Reject' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => onApprove(messageId, action.id)}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-violet-600 px-2.5 text-[10px] font-medium text-white transition-colors hover:bg-violet-500"
              >
                {isWrite ? <Check className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                {isWrite ? 'Apply' : 'Run'}
              </button>
            </>
          ) : isRunning ? (
            <span className="inline-flex items-center gap-1 text-[10px] text-violet-300">
              <Loader2 className="h-3 w-3 animate-spin" />
              {isWrite ? 'Writing…' : 'Running…'}
            </span>
          ) : (
            <span
              className={`rounded-full px-2 py-0.5 font-mono text-[10px] ${
                action.status === 'applied'
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : action.status === 'error'
                    ? 'bg-rose-500/15 text-rose-300'
                    : 'bg-white/[0.06] text-zinc-400'
              }`}
            >
              {action.resultSummary || action.status}
            </span>
          )}
        </div>
      </div>

      {/* Body preview */}
      {expanded && (
        <div className="p-2.5">
          {isWrite ? (
            <pre className="max-h-56 overflow-auto rounded-lg border border-white/[0.06] bg-black/45 p-2.5 font-mono text-[11px] leading-relaxed text-zinc-300 whitespace-pre">
              {action.content ?? ''}
            </pre>
          ) : (
            <div className="space-y-2">
              <pre className="overflow-auto rounded-lg border border-white/[0.06] bg-black/45 px-2.5 py-2 font-mono text-[11px] text-sky-200 whitespace-pre-wrap">
                $ {action.command}
              </pre>
              {action.resultOutput && (
                <pre className="max-h-48 overflow-auto rounded-lg border border-white/[0.06] bg-[#0b0b0e] p-2.5 font-mono text-[10px] leading-relaxed text-zinc-400 whitespace-pre-wrap">
                  {action.resultOutput}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ChatView({
  messages,
  isStreaming,
  onSend,
  onStopGeneration,
  chatMode,
  onChangeChatMode,
  attachments,
  onRemoveAttachment,
  focusSignal,
  onApproveAction,
  onRejectAction,
  systemPrompt,
  onChangeSystemPrompt,
  onResetSystemPrompt,
  temperature,
  onChangeTemperature,
  activeModel,
  workerState,
  inspectorOpen,
  onToggleInspector,
}: ChatViewProps) {
  const [input, setInput] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth' });
  }, [messages, isStreaming]);

  useEffect(() => {
    if (focusSignal > 0) {
      textareaRef.current?.focus();
    }
  }, [focusSignal]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  const submit = () => {
    const trimmed = input.trim();
    if (!trimmed || isStreaming) return;
    setInput('');
    onSend(trimmed);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Main Chat Column */}
      <div className="flex min-w-0 flex-1 flex-col bg-[#09090b]">
        {/* Sub-header with breadcrumb + compact Ask | Agent pill */}
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <span className="text-xs font-medium text-zinc-200">Chat Workspace</span>
              <span className="text-zinc-700">/</span>
              <span className="truncate font-mono text-[11px] text-zinc-400">{activeModel}</span>
            </div>

            {/* Ask | Agent Toggle Pill */}
            <div
              role="group"
              aria-label="Chat mode"
              className="inline-flex shrink-0 items-center rounded-full border border-white/[0.08] bg-[#141418] p-0.5"
            >
              {(['ask', 'agent'] as const).map((mode) => {
                const active = chatMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => onChangeChatMode(mode)}
                    title={
                      mode === 'ask'
                        ? 'Ask mode: chat only'
                        : 'Agent mode: model can read, propose writes, and run commands'
                    }
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-medium capitalize transition-colors ${
                      active
                        ? mode === 'agent'
                          ? 'bg-violet-600 text-white shadow-sm'
                          : 'bg-white/[0.12] text-zinc-100'
                        : 'text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    {mode}
                  </button>
                );
              })}
            </div>

            {workerState !== 'Online' && (
              <span className="hidden rounded-full border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[10px] text-zinc-500 xl:inline-block">
                Worker {workerState.toLowerCase()}
              </span>
            )}
          </div>

          {!inspectorOpen && (
            <button
              type="button"
              onClick={onToggleInspector}
              className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-[11px] font-medium text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100"
            >
              <PanelRightOpen className="h-3.5 w-3.5" />
              <span>Inspector</span>
            </button>
          )}
        </div>

        {/* Messages Feed */}
        <div className="flex-1 overflow-y-auto px-4 py-6">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
            {messages.length === 0 ? (
              <div className="mt-10 flex flex-col items-center text-center">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-violet-500/25 bg-violet-500/10 text-violet-300 shadow-lg shadow-violet-950/30">
                  <Sparkles className="h-5 w-5" />
                </div>
                <h1 className="mt-4 text-lg font-semibold tracking-tight text-zinc-100">
                  Local control, Kaggle T4 ×2 compute
                </h1>
                <p className="mt-1.5 max-w-md text-xs leading-relaxed text-zinc-500">
                  Deploy an open-weight model from the control bar above, attach files from{' '}
                  <strong className="font-medium text-zinc-300">Projects</strong>, or switch to{' '}
                  <strong className="font-medium text-violet-300">Agent</strong> mode to read,
                  edit, and run commands inside your folder.
                </p>

                <div className="mt-7 grid w-full max-w-xl grid-cols-1 gap-2 sm:grid-cols-2">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => onSend(prompt)}
                      className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 text-left text-xs leading-relaxed text-zinc-400 transition-colors hover:border-violet-500/35 hover:bg-violet-500/[0.05] hover:text-zinc-200"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => {
                if (msg.isToolFeedback) {
                  return (
                    <div key={msg.id} className="flex justify-center">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.06] bg-white/[0.02] px-3 py-1 font-mono text-[10px] text-zinc-500">
                        <Check className="h-3 w-3 text-emerald-400" />
                        {msg.displayContent || 'Tool result sent back to model'}
                      </span>
                    </div>
                  );
                }

                const isUser = msg.role === 'user';
                const renderedText = msg.displayContent ?? msg.content;

                return (
                  <div
                    key={msg.id}
                    className={`flex gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}
                  >
                    {!isUser && (
                      <div
                        className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${
                          msg.isError
                            ? 'border-rose-500/30 bg-rose-500/10 text-rose-400'
                            : 'border-violet-500/25 bg-violet-500/10 text-violet-300'
                        }`}
                      >
                        <Bot className="h-3.5 w-3.5" />
                      </div>
                    )}

                    <div
                      className={`min-w-0 max-w-[88%] rounded-2xl px-4 py-3 ${
                        isUser
                          ? 'border border-white/[0.08] bg-[#1a1a21] text-sm leading-relaxed text-zinc-100 whitespace-pre-wrap'
                          : msg.isError
                            ? 'border border-rose-500/25 bg-rose-500/[0.06] text-rose-100'
                            : 'border border-white/[0.06] bg-[#111115]'
                      }`}
                    >
                      {isUser ? (
                        <>
                          {msg.attachedPaths && msg.attachedPaths.length > 0 && (
                            <div className="mb-2 flex flex-wrap gap-1">
                              {msg.attachedPaths.map((p) => (
                                <span
                                  key={p}
                                  className="inline-flex items-center gap-1 rounded-md border border-violet-500/25 bg-violet-500/10 px-1.5 py-0.5 font-mono text-[10px] text-violet-200"
                                >
                                  <Paperclip className="h-2.5 w-2.5" />
                                  {p}
                                </span>
                              ))}
                            </div>
                          )}
                          {renderedText}
                        </>
                      ) : (
                        <>
                          {msg.model && (
                            <div className="mb-1.5 flex items-center gap-2">
                              <span className="font-mono text-[10px] font-medium text-zinc-500">
                                {msg.model}
                              </span>
                            </div>
                          )}
                          {(renderedText || msg.isStreaming) && (
                            <MarkdownMessage content={renderedText} isStreaming={msg.isStreaming} />
                          )}
                          {msg.actions && msg.actions.length > 0 && (
                            <div className="mt-1">
                              {msg.actions.map((action) => (
                                <ActionCard
                                  key={action.id}
                                  messageId={msg.id}
                                  action={action}
                                  onApprove={onApproveAction}
                                  onReject={onRejectAction}
                                />
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>

                    {isUser && (
                      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-zinc-400">
                        <User className="h-3.5 w-3.5" />
                      </div>
                    )}
                  </div>
                );
              })
            )}
            <div ref={endRef} />
          </div>
        </div>

        {/* Composer */}
        <div className="shrink-0 border-t border-white/[0.06] bg-[#09090b] px-4 py-3">
          <div className="mx-auto w-full max-w-3xl">
            {/* Attached context file chips */}
            {attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {attachments.map((att) => (
                  <span
                    key={att.id}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/30 bg-violet-500/10 px-2 py-1 font-mono text-[10px] text-violet-200"
                  >
                    <Paperclip className="h-3 w-3 text-violet-400" />
                    <span title={att.path}>{att.name}</span>
                    <button
                      type="button"
                      onClick={() => onRemoveAttachment(att.path)}
                      aria-label={`Remove ${att.name}`}
                      className="rounded p-0.5 text-violet-300/70 hover:bg-violet-500/20 hover:text-white"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="flex items-end gap-2 rounded-2xl border border-white/[0.1] bg-[#121216] p-2 shadow-lg shadow-black/40 transition-colors focus-within:border-violet-500/50">
              <textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                rows={1}
                placeholder={
                  chatMode === 'agent'
                    ? `Ask ${activeModel} to read, edit, or run commands…`
                    : `Message ${activeModel}… (Shift+Enter for new line)`
                }
                className="max-h-44 flex-1 resize-none bg-transparent px-2.5 py-1.5 text-sm text-zinc-100 placeholder-zinc-600 outline-none"
              />
              {isStreaming ? (
                <button
                  type="button"
                  onClick={onStopGeneration}
                  title="Stop generating"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-500/20 text-rose-300 transition-colors hover:bg-rose-500/30"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={submit}
                  disabled={!input.trim()}
                  title="Send message"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-violet-600 text-white transition-colors hover:bg-violet-500 disabled:cursor-not-allowed disabled:bg-white/[0.06] disabled:text-zinc-600"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}
            </div>
            <p className="mt-1.5 text-center text-[10px] text-zinc-600">
              {chatMode === 'agent'
                ? 'Agent mode active · File writes & shell commands always ask for your approval'
                : 'Proxied via POST /v1/chat/completions · SSE streaming enabled'}
            </p>
          </div>
        </div>
      </div>

      {/* Collapsible Right Panel (kept intact) */}
      <RightInspectorPanel
        open={inspectorOpen}
        onClose={onToggleInspector}
        systemPrompt={systemPrompt}
        onChangeSystemPrompt={onChangeSystemPrompt}
        onResetSystemPrompt={onResetSystemPrompt}
        temperature={temperature}
        onChangeTemperature={onChangeTemperature}
        activeModel={activeModel}
      />
    </div>
  );
}
