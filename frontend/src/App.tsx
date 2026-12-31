import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChatView } from './components/ChatView';
import { DeployControlBar } from './components/DeployControlBar';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { ToastContainer } from './components/ToastContainer';
import { VideoStudio } from './components/VideoStudio';
import { useChat } from './hooks/useChat';
import { useWorkerStatus } from './hooks/useWorkerStatus';
import {
  browseWorkspaceFolder,
  deployWorker,
  formatFriendlyError,
  getConfig,
  getWorkspaceTree,
  openWorkspace,
  stopWorker,
  updateConfig,
} from './services/api';
import {
  CUSTOM_MODEL_OPTION,
  DEFAULT_VIDEO_MODEL_ID,
  MODEL_PRESETS,
  type ConfigResponse,
  type NavView,
  type ToastItem,
  type ToastTone,
  type VideoProvider,
  type WorkerMode,
  type WorkspaceNode,
} from './types/api';

const TOAST_AUTO_DISMISS_MS = 6500;

export default function App() {
  const [activeView, setActiveView] = useState<NavView>('chat');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(true);

  const [deployMode, setDeployMode] = useState<WorkerMode>('llm');
  const [videoProvider, setVideoProvider] = useState<VideoProvider>('modal');
  const [modalVideoEndpointUrl, setModalVideoEndpointUrl] = useState<string>('');
  const [selectedPreset, setSelectedPreset] = useState<string>(MODEL_PRESETS[0].id);
  const [customModel, setCustomModel] = useState<string>('');
  const [idleTimeoutMinutes, setIdleTimeoutMinutes] = useState<number>(30);
  const [isDeploying, setIsDeploying] = useState<boolean>(false);
  const [isStopping, setIsStopping] = useState<boolean>(false);

  // Active workspace state
  const [projectRoot, setProjectRoot] = useState<string | null>(null);
  const [projectName, setProjectName] = useState<string | null>(null);
  const [fileTree, setFileTree] = useState<WorkspaceNode[]>([]);
  const [treeLoading, setTreeLoading] = useState<boolean>(false);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastTimersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback(
    (tone: ToastTone, title: string, message: string, detail?: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, tone, title, message, detail }]);
      const timer = window.setTimeout(() => dismissToast(id), TOAST_AUTO_DISMISS_MS);
      toastTimersRef.current.set(id, timer);
    },
    [dismissToast],
  );

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      timers.forEach((timerId) => window.clearTimeout(timerId));
      timers.clear();
    };
  }, []);

  const refreshTree = useCallback(async () => {
    setTreeLoading(true);
    try {
      const res = await getWorkspaceTree();
      setProjectRoot(res.projectRoot);
      setProjectName(res.name);
      setFileTree(res.tree);
    } catch {
      // No active folder yet or inaccessible.
    } finally {
      setTreeLoading(false);
    }
  }, []);

  const handleOpenFolderPath = useCallback(
    async (path: string) => {
      setTreeLoading(true);
      try {
        const opened = await openWorkspace(path);
        setProjectRoot(opened.projectRoot);
        setProjectName(opened.name);
        const res = await getWorkspaceTree();
        setFileTree(res.tree);
        notify('success', 'Workspace Opened', opened.projectRoot);
      } catch (err) {
        const formatted = formatFriendlyError(err);
        notify('error', formatted.title, formatted.message, formatted.detail);
      } finally {
        setTreeLoading(false);
      }
    },
    [notify],
  );

  const handleBrowseFolder = useCallback(async () => {
    try {
      const result = await browseWorkspaceFolder();
      if (!result.cancelled && result.path) {
        await handleOpenFolderPath(result.path);
      }
    } catch (err) {
      const formatted = formatFriendlyError(err);
      notify('error', formatted.title, formatted.message, formatted.detail);
    }
  }, [handleOpenFolderPath, notify]);

  const syncModelSelection = useCallback((cfg: ConfigResponse) => {
    if (
      cfg.defaultIdleTimeoutMinutes === 15 ||
      cfg.defaultIdleTimeoutMinutes === 30 ||
      cfg.defaultIdleTimeoutMinutes === 60
    ) {
      setIdleTimeoutMinutes(cfg.defaultIdleTimeoutMinutes);
    }
    if (cfg.activeMode === 'video' || cfg.activeMode === 'llm') {
      setDeployMode(cfg.activeMode);
    }
    setVideoProvider(cfg.videoProvider === 'kaggle' ? 'kaggle' : 'modal');
    setModalVideoEndpointUrl(cfg.modalVideoEndpointUrl || '');
    if (cfg.activeModel && cfg.activeMode !== 'video') {
      const isPreset = MODEL_PRESETS.some((p) => p.id === cfg.activeModel);
      if (isPreset) {
        setSelectedPreset(cfg.activeModel);
      } else {
        setSelectedPreset(CUSTOM_MODEL_OPTION);
        setCustomModel(cfg.activeModel);
      }
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const cfg = await getConfig();
        if (!mounted) return;
        syncModelSelection(cfg);
        if (cfg.projectRoot) {
          void refreshTree();
        }
      } catch {
        // Status hook already notifies when the backend is unreachable.
      }
    })();
    return () => {
      mounted = false;
    };
  }, [refreshTree, syncModelSelection]);

  const {
    status,
    backendConnected,
    displayUptimeSeconds,
    displayIdleSeconds,
    refreshStatus,
  } = useWorkerStatus({ onNotify: notify });

  const selectedModel =
    selectedPreset === CUSTOM_MODEL_OPTION ? customModel.trim() : selectedPreset;
  const activeModel = selectedModel || status.model || MODEL_PRESETS[0].id;

  const chat = useChat({
    activeModel,
    projectRoot,
    fileTree,
    onWorkspaceMutated: () => void refreshTree(),
    onNotify: notify,
  });

  const attachedPaths = useMemo(
    () => new Set(chat.attachments.map((a) => a.path)),
    [chat.attachments],
  );

  const handleDeploy = async () => {
    const isVideo = deployMode === 'video';
    const targetModel = isVideo ? DEFAULT_VIDEO_MODEL_ID : selectedModel;

    if (!targetModel) {
      notify('warning', 'Model Required', 'Pick a preset or enter a custom Ollama model tag.');
      return;
    }

    setIsDeploying(true);
    try {
      const result = await deployWorker({
        modelName: targetModel,
        idleTimeoutMinutes,
        mode: deployMode,
      });
      notify(
        'success',
        isVideo ? 'Video Worker Deployed' : 'Kernel Deployed',
        result.message,
        result.cliOutput ?? undefined,
      );
      await refreshStatus();
    } catch (err) {
      const formatted = formatFriendlyError(err);
      notify('error', formatted.title, formatted.message, formatted.detail);
    } finally {
      setIsDeploying(false);
    }
  };

  const handleChangeVideoProvider = useCallback(
    async (provider: VideoProvider) => {
      setVideoProvider(provider);
      try {
        const updated = await updateConfig({ videoProvider: provider });
        setVideoProvider(updated.videoProvider === 'kaggle' ? 'kaggle' : 'modal');
        setModalVideoEndpointUrl(updated.modalVideoEndpointUrl || '');
      } catch (err) {
        const formatted = formatFriendlyError(err);
        notify('error', formatted.title, formatted.message, formatted.detail);
      }
    },
    [notify],
  );

  const handleStop = async () => {
    setIsStopping(true);
    try {
      const result = await stopWorker();
      notify('info', 'Shutdown Sent', result.message);
      await refreshStatus();
    } catch (err) {
      const formatted = formatFriendlyError(err);
      notify('error', formatted.title, formatted.message, formatted.detail);
    } finally {
      setIsStopping(false);
    }
  };

  const handleNewChat = useCallback(() => {
    chat.createNewChat();
    setActiveView('chat');
  }, [chat]);

  const handleSelectThread = useCallback(
    (id: string) => {
      chat.selectThread(id);
      setActiveView('chat');
    },
    [chat],
  );

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#09090b] text-zinc-100">
      <Sidebar
        activeView={activeView}
        onSelectView={setActiveView}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        workerState={status.state}
        activeModel={activeModel}
        threads={chat.threads}
        activeThreadId={chat.activeThreadId}
        onNewChat={handleNewChat}
        onSelectThread={handleSelectThread}
        onDeleteThread={chat.deleteThread}
        projectRoot={projectRoot}
        projectName={projectName}
        fileTree={fileTree}
        treeLoading={treeLoading}
        attachedPaths={attachedPaths}
        onBrowseFolder={() => void handleBrowseFolder()}
        onOpenFolderPath={(path) => void handleOpenFolderPath(path)}
        onRefreshTree={() => void refreshTree()}
        onAttachFile={(path) => void chat.attachFile(path)}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Always-Visible Deploy & Status Control Bar */}
        <DeployControlBar
          deployMode={deployMode}
          onChangeDeployMode={(mode) => {
            setDeployMode(mode);
            if (mode === 'video' && activeView === 'chat') {
              setActiveView('video');
            }
          }}
          selectedPreset={selectedPreset}
          onSelectPreset={setSelectedPreset}
          customModel={customModel}
          onChangeCustomModel={setCustomModel}
          idleTimeoutMinutes={idleTimeoutMinutes}
          onChangeIdleTimeout={setIdleTimeoutMinutes}
          status={status}
          backendConnected={backendConnected}
          displayUptimeSeconds={displayUptimeSeconds}
          displayIdleSeconds={displayIdleSeconds}
          isDeploying={isDeploying}
          isStopping={isStopping}
          onDeploy={() => void handleDeploy()}
          onStop={() => void handleStop()}
        />

        {activeView === 'chat' ? (
          <ChatView
            messages={chat.messages}
            isStreaming={chat.isStreaming}
            onSend={(text) => void chat.sendMessage(text)}
            onStopGeneration={chat.stopGeneration}
            chatMode={chat.chatMode}
            onChangeChatMode={chat.setChatMode}
            attachments={chat.attachments}
            onRemoveAttachment={chat.removeAttachment}
            focusSignal={chat.focusSignal}
            onApproveAction={(msgId, actId) => void chat.approveAction(msgId, actId)}
            onRejectAction={(msgId, actId) => void chat.rejectAction(msgId, actId)}
            systemPrompt={chat.systemPrompt}
            onChangeSystemPrompt={chat.setSystemPrompt}
            onResetSystemPrompt={chat.resetSystemPrompt}
            temperature={chat.temperature}
            onChangeTemperature={chat.setTemperature}
            activeModel={activeModel}
            workerState={status.state}
            inspectorOpen={inspectorOpen}
            onToggleInspector={() => setInspectorOpen((o) => !o)}
          />
        ) : activeView === 'video' ? (
          <VideoStudio
            status={status}
            videoProvider={videoProvider}
            onChangeVideoProvider={(p) => void handleChangeVideoProvider(p)}
            modalVideoEndpointUrl={modalVideoEndpointUrl}
            hasWorkspace={Boolean(projectRoot)}
            onWorkspaceMutated={() => void refreshTree()}
            onNotify={notify}
          />
        ) : (
          <SettingsView onNotify={notify} onConfigSaved={syncModelSelection} />
        )}
      </div>

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
