import { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatFriendlyError,
  readWorkspaceFile,
  runTerminalCommand,
  streamChatCompletion,
  writeWorkspaceFile,
  type ChatCompletionMessage,
} from '../services/api';
import type {
  AgentAction,
  ChatMessage,
  ChatMode,
  ChatThread,
  ContextAttachment,
  ToastTone,
  WorkspaceNode,
} from '../types/api';
import {
  buildAgentSystemPrompt,
  hideStreamingActionTags,
  parseXmlActions,
} from '../utils/agentActions';

const STORAGE_KEY = 'kagglelm_chats';
const MAX_STORED_THREADS = 40;
const MAX_AUTO_READ_TURNS = 6;
const DEFAULT_SYSTEM_PROMPT =
  'You are a concise, senior software engineer. Produce clean, production-ready code with clear explanations.';

interface UseChatOptions {
  activeModel: string;
  projectRoot: string | null;
  fileTree: WorkspaceNode[];
  onWorkspaceMutated: () => void;
  onNotify: (tone: ToastTone, title: string, message: string, detail?: string) => void;
}

function createId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function titleFromMessages(msgs: ChatMessage[]): string {
  const firstUser = msgs.find((m) => m.role === 'user' && !m.isToolFeedback);
  if (!firstUser) return 'New Chat';
  const flat = firstUser.content.replace(/\s+/g, ' ').trim();
  return flat.length > 32 ? `${flat.slice(0, 32)}…` : flat || 'New Chat';
}

function loadStoredThreads(): ChatThread[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t): t is ChatThread => Boolean(t && typeof t.id === 'string' && Array.isArray(t.messages)))
      .slice(0, MAX_STORED_THREADS);
  } catch {
    return [];
  }
}

function saveStoredThreads(threads: ChatThread[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(threads.slice(0, MAX_STORED_THREADS)));
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

export function useChat({
  activeModel,
  projectRoot,
  fileTree,
  onWorkspaceMutated,
  onNotify,
}: UseChatOptions) {
  const [threads, setThreads] = useState<ChatThread[]>(() => loadStoredThreads());
  const [activeThreadId, setActiveThreadId] = useState<string>(() => createId());
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatMode, setChatMode] = useState<ChatMode>('ask');
  const [systemPrompt, setSystemPrompt] = useState<string>(DEFAULT_SYSTEM_PROMPT);
  const [temperature, setTemperature] = useState<number>(0.2);
  const [isStreaming, setIsStreaming] = useState<boolean>(false);
  const [attachments, setAttachments] = useState<ContextAttachment[]>([]);
  const [focusSignal, setFocusSignal] = useState<number>(0);

  const abortControllerRef = useRef<AbortController | null>(null);
  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;

  // Persist current conversation whenever non-streaming messages change.
  const persistMessages = useCallback(
    (threadId: string, nextMessages: ChatMessage[]) => {
      const hasRealUserMsg = nextMessages.some((m) => m.role === 'user' && !m.isToolFeedback);
      if (!hasRealUserMsg) return;

      setThreads((prev) => {
        const now = Date.now();
        const existing = prev.find((t) => t.id === threadId);
        const sanitized = nextMessages.map((m) => ({ ...m, isStreaming: false }));
        const updatedThread: ChatThread = {
          id: threadId,
          title: titleFromMessages(sanitized),
          messages: sanitized,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };

        const next = [updatedThread, ...prev.filter((t) => t.id !== threadId)].slice(
          0,
          MAX_STORED_THREADS,
        );
        saveStoredThreads(next);
        return next;
      });
    },
    [],
  );

  useEffect(() => {
    if (!isStreaming && messages.length > 0) {
      persistMessages(activeThreadId, messages);
    }
  }, [activeThreadId, isStreaming, messages, persistMessages]);

  const stopGeneration = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
  }, []);

  const createNewChat = useCallback(() => {
    stopGeneration();
    if (messagesRef.current.length > 0) {
      persistMessages(activeThreadId, messagesRef.current);
    }
    setActiveThreadId(createId());
    setMessages([]);
    setAttachments([]);
    setFocusSignal((n) => n + 1);
  }, [activeThreadId, persistMessages, stopGeneration]);

  const selectThread = useCallback(
    (threadId: string) => {
      if (threadId === activeThreadId) return;
      stopGeneration();
      if (messagesRef.current.length > 0) {
        persistMessages(activeThreadId, messagesRef.current);
      }
      const target = threads.find((t) => t.id === threadId);
      if (!target) return;
      setActiveThreadId(target.id);
      setMessages(target.messages);
      setAttachments([]);
      setFocusSignal((n) => n + 1);
    },
    [activeThreadId, persistMessages, stopGeneration, threads],
  );

  const deleteThread = useCallback(
    (threadId: string) => {
      setThreads((prev) => {
        const next = prev.filter((t) => t.id !== threadId);
        saveStoredThreads(next);
        return next;
      });
      if (threadId === activeThreadId) {
        stopGeneration();
        setActiveThreadId(createId());
        setMessages([]);
        setAttachments([]);
      }
    },
    [activeThreadId, stopGeneration],
  );

  const resetSystemPrompt = useCallback(() => {
    setSystemPrompt(DEFAULT_SYSTEM_PROMPT);
  }, []);

  const removeAttachment = useCallback((path: string) => {
    setAttachments((prev) => prev.filter((a) => a.path !== path));
  }, []);

  const attachFile = useCallback(
    async (relativePath: string) => {
      if (attachments.some((a) => a.path === relativePath)) {
        removeAttachment(relativePath);
        return;
      }

      try {
        const file = await readWorkspaceFile(relativePath);
        const name = file.path.split('/').pop() ?? file.path;
        setAttachments((prev) => [
          ...prev,
          {
            id: createId(),
            path: file.path,
            name,
            content: file.content,
            sizeBytes: file.sizeBytes,
          },
        ]);
        onNotify('info', 'File Attached', `${file.path} added to next message context.`);
      } catch (err) {
        const formatted = formatFriendlyError(err);
        onNotify('error', formatted.title, formatted.message, formatted.detail);
      }
    },
    [attachments, onNotify, removeAttachment],
  );

  const updateAction = useCallback(
    (messageId: string, actionId: string, patch: Partial<AgentAction>) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                actions: m.actions?.map((a) => (a.id === actionId ? { ...a, ...patch } : a)),
              }
            : m,
        ),
      );
    },
    [],
  );

  const runTurn = useCallback(
    async (
      baseHistory: ChatMessage[],
      mode: ChatMode,
      autoReadDepth: number,
    ): Promise<void> => {
      const assistantId = createId();
      const placeholder: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        displayContent: '',
        model: activeModel,
        createdAt: Date.now(),
        isStreaming: true,
      };

      const effectiveSystem =
        mode === 'agent'
          ? buildAgentSystemPrompt(systemPrompt, projectRoot, fileTree)
          : systemPrompt.trim();

      const payload: ChatCompletionMessage[] = [];
      if (effectiveSystem) {
        payload.push({ role: 'system', content: effectiveSystem });
      }
      for (const msg of baseHistory) {
        if (!msg.isError && msg.content.trim()) {
          payload.push({ role: msg.role, content: msg.content });
        }
      }

      setMessages([...baseHistory, placeholder]);
      setIsStreaming(true);

      const controller = new AbortController();
      abortControllerRef.current = controller;

      let rawResponse = '';

      try {
        await streamChatCompletion({
          model: activeModel,
          messages: payload,
          temperature,
          signal: controller.signal,
          onToken: (delta) => {
            rawResponse += delta;
            const visible =
              mode === 'agent' ? hideStreamingActionTags(rawResponse) : rawResponse;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, content: rawResponse, displayContent: visible }
                  : m,
              ),
            );
          },
        });

        const parsed =
          mode === 'agent'
            ? parseXmlActions(rawResponse)
            : { actions: [] as AgentAction[], cleanedText: rawResponse };

        const finalAssistant: ChatMessage = {
          ...placeholder,
          content: rawResponse,
          displayContent: parsed.cleanedText,
          isStreaming: false,
          actions: parsed.actions.length > 0 ? parsed.actions : undefined,
        };

        const historyWithAssistant = [...baseHistory, finalAssistant];
        setMessages(historyWithAssistant);
        setIsStreaming(false);
        abortControllerRef.current = null;

        // Auto-execute <read_file> blocks and continue the agent loop automatically.
        const readActions = parsed.actions.filter((a) => a.type === 'read_file' && a.path);
        const hasPendingApproval = parsed.actions.some(
          (a) => a.type === 'write_file' || a.type === 'run_command',
        );

        if (readActions.length > 0 && autoReadDepth < MAX_AUTO_READ_TURNS) {
          const feedbackParts: string[] = [];
          const updatedActions = [...parsed.actions];

          for (const action of readActions) {
            const idx = updatedActions.findIndex((a) => a.id === action.id);
            updatedActions[idx] = { ...updatedActions[idx], status: 'running' };
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, actions: [...updatedActions] } : m)),
            );

            try {
              const file = await readWorkspaceFile(action.path!);
              updatedActions[idx] = {
                ...updatedActions[idx],
                status: 'applied',
                resultSummary: `Read ${file.sizeBytes.toLocaleString()} bytes`,
                resultOutput: file.content.slice(0, 600),
              };
              feedbackParts.push(
                `<file_content path="${file.path}">\n${file.content}\n</file_content>`,
              );
            } catch (err) {
              const formatted = formatFriendlyError(err);
              updatedActions[idx] = {
                ...updatedActions[idx],
                status: 'error',
                resultSummary: formatted.message,
              };
              feedbackParts.push(
                `<file_error path="${action.path}">${formatted.message}</file_error>`,
              );
            }

            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, actions: [...updatedActions] } : m)),
            );
          }

          // Only auto-continue immediately if there are no write/command approvals waiting.
          if (!hasPendingApproval) {
            const updatedAssistant: ChatMessage = { ...finalAssistant, actions: updatedActions };
            const feedbackMsg: ChatMessage = {
              id: createId(),
              role: 'user',
              content: feedbackParts.join('\n\n'),
              displayContent: `Loaded ${readActions.length} file${readActions.length === 1 ? '' : 's'} into context.`,
              isToolFeedback: true,
              createdAt: Date.now(),
            };
            await runTurn(
              [...baseHistory, updatedAssistant, feedbackMsg],
              mode,
              autoReadDepth + 1,
            );
          }
        }
      } catch (err) {
        abortControllerRef.current = null;
        setIsStreaming(false);

        if (err instanceof DOMException && err.name === 'AbortError') {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    isStreaming: false,
                    displayContent: m.displayContent || '_Generation stopped._',
                    content: m.content || '_Generation stopped._',
                  }
                : m,
            ),
          );
          return;
        }

        const formatted = formatFriendlyError(err);
        onNotify('error', formatted.title, formatted.message, formatted.detail);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  isStreaming: false,
                  isError: true,
                  displayContent: m.displayContent
                    ? `${m.displayContent}\n\n**Error:** ${formatted.message}`
                    : `**${formatted.title}:** ${formatted.message}`,
                  content: m.content
                    ? `${m.content}\n\n**Error:** ${formatted.message}`
                    : `**${formatted.title}:** ${formatted.message}`,
                }
              : m,
          ),
        );
      }
    },
    [activeModel, fileTree, onNotify, projectRoot, systemPrompt, temperature],
  );

  const sendMessage = useCallback(
    async (rawInput: string) => {
      const prompt = rawInput.trim();
      if (!prompt || isStreaming) return;

      const currentAttachments = [...attachments];
      setAttachments([]);

      const attachmentBlock = currentAttachments
        .map((att) => `<attached_file path="${att.path}">\n${att.content}\n</attached_file>`)
        .join('\n\n');

      const fullContent = attachmentBlock ? `${attachmentBlock}\n\n${prompt}` : prompt;

      const userMessage: ChatMessage = {
        id: createId(),
        role: 'user',
        content: fullContent,
        displayContent: prompt,
        attachedPaths: currentAttachments.map((a) => a.path),
        createdAt: Date.now(),
      };

      const nextHistory = [...messagesRef.current, userMessage];
      await runTurn(nextHistory, chatMode, 0);
    },
    [attachments, chatMode, isStreaming, runTurn],
  );

  const sendToolResultContinuation = useCallback(
    async (feedbackText: string, displayText: string) => {
      if (isStreaming) return;
      const feedbackMsg: ChatMessage = {
        id: createId(),
        role: 'user',
        content: feedbackText,
        displayContent: displayText,
        isToolFeedback: true,
        createdAt: Date.now(),
      };
      await runTurn([...messagesRef.current, feedbackMsg], 'agent', 0);
    },
    [isStreaming, runTurn],
  );

  const approveAction = useCallback(
    async (messageId: string, actionId: string) => {
      const msg = messagesRef.current.find((m) => m.id === messageId);
      const action = msg?.actions?.find((a) => a.id === actionId);
      if (!action || action.status !== 'pending') return;

      updateAction(messageId, actionId, { status: 'running' });

      if (action.type === 'write_file' && action.path) {
        try {
          const res = await writeWorkspaceFile(action.path, action.content ?? '');
          const summary = res.created
            ? `Created (${res.sizeBytes.toLocaleString()} bytes)`
            : `Updated (${res.sizeBytes.toLocaleString()} bytes)`;
          updateAction(messageId, actionId, { status: 'applied', resultSummary: summary });
          onWorkspaceMutated();
          onNotify('success', 'File Applied', `${res.path} — ${summary}`);
          await sendToolResultContinuation(
            `<write_file_result path="${res.path}" status="applied" created="${res.created}" bytes="${res.sizeBytes}" />`,
            `Applied write to ${res.path}`,
          );
        } catch (err) {
          const formatted = formatFriendlyError(err);
          updateAction(messageId, actionId, {
            status: 'error',
            resultSummary: formatted.message,
          });
          onNotify('error', formatted.title, formatted.message, formatted.detail);
        }
      } else if (action.type === 'run_command' && action.command) {
        try {
          const res = await runTerminalCommand(action.command);
          const combined = [res.stdOut.trim(), res.stdErr.trim()].filter(Boolean).join('\n');
          const summary = res.timedOut
            ? `Timed out (${Math.round(res.durationMs)}ms)`
            : `Exit ${res.exitCode} · ${res.durationMs}ms`;
          updateAction(messageId, actionId, {
            status: res.exitCode === 0 ? 'applied' : 'error',
            exitCode: res.exitCode,
            durationMs: res.durationMs,
            resultSummary: summary,
            resultOutput: combined || '(no output)',
          });
          onNotify(
            res.exitCode === 0 ? 'success' : 'warning',
            `Command Finished (Exit ${res.exitCode})`,
            action.command,
          );
          await sendToolResultContinuation(
            `<command_result command="${action.command}" exit_code="${res.exitCode}" timed_out="${res.timedOut}">\n${combined || '(no output)'}\n</command_result>`,
            `Ran \`${action.command}\` (exit ${res.exitCode})`,
          );
        } catch (err) {
          const formatted = formatFriendlyError(err);
          updateAction(messageId, actionId, {
            status: 'error',
            resultSummary: formatted.message,
          });
          onNotify('error', formatted.title, formatted.message, formatted.detail);
        }
      }
    },
    [onNotify, onWorkspaceMutated, sendToolResultContinuation, updateAction],
  );

  const rejectAction = useCallback(
    async (messageId: string, actionId: string) => {
      const msg = messagesRef.current.find((m) => m.id === messageId);
      const action = msg?.actions?.find((a) => a.id === actionId);
      if (!action || action.status !== 'pending') return;

      const label = action.type === 'write_file' ? 'Rejected by user' : 'Cancelled by user';
      updateAction(messageId, actionId, { status: 'rejected', resultSummary: label });

      const target = action.type === 'write_file' ? action.path : action.command;
      await sendToolResultContinuation(
        `<action_rejected type="${action.type}" target="${target ?? ''}">The user declined this action.</action_rejected>`,
        `${action.type === 'write_file' ? 'Rejected write to' : 'Cancelled'} ${target ?? ''}`,
      );
    },
    [sendToolResultContinuation, updateAction],
  );

  return {
    threads,
    activeThreadId,
    messages,
    chatMode,
    setChatMode,
    systemPrompt,
    setSystemPrompt,
    resetSystemPrompt,
    temperature,
    setTemperature,
    isStreaming,
    attachments,
    attachFile,
    removeAttachment,
    focusSignal,
    sendMessage,
    stopGeneration,
    createNewChat,
    selectThread,
    deleteThread,
    approveAction,
    rejectAction,
  };
}
