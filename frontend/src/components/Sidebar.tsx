import { useState, type FormEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Cpu,
  FileCode2,
  FileJson,
  FileText,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
  MessageSquare,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  ChatThread,
  NavView,
  WorkerState,
  WorkspaceNode,
} from '../types/api';

interface SidebarProps {
  activeView: NavView;
  onSelectView: (view: NavView) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  workerState: WorkerState;
  activeModel: string;
  // Chat history
  threads: ChatThread[];
  activeThreadId: string;
  onNewChat: () => void;
  onSelectThread: (id: string) => void;
  onDeleteThread: (id: string) => void;
  // Workspace / Projects
  projectRoot: string | null;
  projectName: string | null;
  fileTree: WorkspaceNode[];
  treeLoading: boolean;
  attachedPaths: Set<string>;
  onBrowseFolder: () => void;
  onOpenFolderPath: (path: string) => void;
  onRefreshTree: () => void;
  onAttachFile: (path: string) => void;
}

const STATE_DOT: Record<WorkerState, string> = {
  Online: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]',
  Booting: 'bg-amber-400 animate-pulse',
  Queued: 'bg-sky-400 animate-pulse',
  Offline: 'bg-zinc-600',
  Error: 'bg-rose-400',
};

function getFileIcon(name: string) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.json')) return FileJson;
  if (
    lower.endsWith('.cs') ||
    lower.endsWith('.ts') ||
    lower.endsWith('.tsx') ||
    lower.endsWith('.js') ||
    lower.endsWith('.jsx') ||
    lower.endsWith('.py') ||
    lower.endsWith('.css') ||
    lower.endsWith('.html')
  ) {
    return FileCode2;
  }
  return FileText;
}

interface TreeRowProps {
  node: WorkspaceNode;
  depth: number;
  expanded: Set<string>;
  onToggleDir: (path: string) => void;
  attachedPaths: Set<string>;
  onAttachFile: (path: string) => void;
}

function TreeRow({
  node,
  depth,
  expanded,
  onToggleDir,
  attachedPaths,
  onAttachFile,
}: TreeRowProps) {
  const isFolder = node.type === 'folder';
  const isOpen = isFolder && expanded.has(node.path);
  const isAttached = !isFolder && attachedPaths.has(node.path);
  const FileIcon = getFileIcon(node.name);

  return (
    <div>
      <div
        className="group flex h-6 items-center gap-1 rounded-md pr-1 text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.05] hover:text-zinc-100"
        style={{ paddingLeft: `${depth * 11 + 6}px` }}
      >
        {isFolder ? (
          <button
            type="button"
            onClick={() => onToggleDir(node.path)}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          >
            {isOpen ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
            )}
            {isOpen ? (
              <FolderOpen className="h-3 w-3 shrink-0 text-violet-400/80" />
            ) : (
              <Folder className="h-3 w-3 shrink-0 text-zinc-500" />
            )}
            <span className="truncate">{node.name}</span>
          </button>
        ) : (
          <>
            <span className="w-3 shrink-0" />
            <FileIcon className="h-3 w-3 shrink-0 text-zinc-500" />
            <span
              title={node.path}
              className={`min-w-0 flex-1 truncate ${isAttached ? 'text-violet-300' : ''}`}
            >
              {node.name}
            </span>
            <button
              type="button"
              onClick={() => onAttachFile(node.path)}
              title={isAttached ? 'Attached to next message' : `Attach ${node.path} as context`}
              aria-label={`Attach ${node.name}`}
              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded transition-colors ${
                isAttached
                  ? 'bg-violet-500/25 text-violet-200'
                  : 'text-zinc-500 opacity-0 hover:bg-violet-500/20 hover:text-violet-200 group-hover:opacity-100'
              }`}
            >
              <Plus className="h-3 w-3" />
            </button>
          </>
        )}
      </div>

      {isFolder && isOpen && node.children && (
        <div>
          {node.children.map((child) => (
            <TreeRow
              key={child.path}
              node={child}
              depth={depth + 1}
              expanded={expanded}
              onToggleDir={onToggleDir}
              attachedPaths={attachedPaths}
              onAttachFile={onAttachFile}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function Sidebar({
  activeView,
  onSelectView,
  collapsed,
  onToggleCollapse,
  workerState,
  activeModel,
  threads,
  activeThreadId,
  onNewChat,
  onSelectThread,
  onDeleteThread,
  projectRoot,
  projectName,
  fileTree,
  treeLoading,
  attachedPaths,
  onBrowseFolder,
  onOpenFolderPath,
  onRefreshTree,
  onAttachFile,
}: SidebarProps) {
  const [showManualInput, setShowManualInput] = useState(false);
  const [manualPath, setManualPath] = useState('');
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set());
  const [projectsOpen, setProjectsOpen] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(true);

  const navItems: Array<{ id: NavView; label: string; icon: typeof MessageSquareText }> = [
    { id: 'chat', label: 'Chat Workspace', icon: MessageSquareText },
    { id: 'video', label: 'Video Studio', icon: Film },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const toggleDir = (path: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleManualSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = manualPath.trim();
    if (!trimmed) return;
    onOpenFolderPath(trimmed);
    setManualPath('');
    setShowManualInput(false);
  };

  return (
    <aside
      className={`flex shrink-0 flex-col border-r border-white/[0.08] bg-[#0e0e11] transition-[width] duration-200 ease-out ${
        collapsed ? 'w-[58px]' : 'w-[260px]'
      }`}
    >
      {/* 1. Brand header */}
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-white/[0.08] px-3">
        {!collapsed && (
          <div className="flex items-center gap-2.5 overflow-hidden">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-violet-400/25 bg-violet-500/15 text-violet-300">
              <Zap className="h-3.5 w-3.5" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold tracking-tight text-zinc-100">
                KaggleLM
              </p>
              <p className="truncate text-[10px] font-medium text-zinc-500">
                T4 ×2 · Local Bridge
              </p>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={onToggleCollapse}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className={`flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 ${
            collapsed ? 'mx-auto' : ''
          }`}
        >
          {collapsed ? (
            <PanelLeftOpen className="h-4 w-4" />
          ) : (
            <PanelLeftClose className="h-4 w-4" />
          )}
        </button>
      </div>

      {/* 2. Primary + New Chat button */}
      <div className="shrink-0 p-2 pb-1">
        <button
          type="button"
          onClick={onNewChat}
          title={collapsed ? 'New Chat' : undefined}
          className={`flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-violet-600 text-xs font-medium text-white shadow-sm shadow-violet-950/60 transition-colors hover:bg-violet-500 ${
            collapsed ? 'px-0' : 'px-3'
          }`}
        >
          <Plus className="h-4 w-4 shrink-0" />
          {!collapsed && <span>New Chat</span>}
        </button>
      </div>

      {/* 3. Navigation */}
      <nav className="shrink-0 space-y-0.5 px-2 pb-2">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeView === item.id;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id)}
              title={collapsed ? item.label : undefined}
              className={`group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                isActive
                  ? 'border border-white/[0.08] bg-white/[0.07] text-zinc-100'
                  : 'border border-transparent text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
              } ${collapsed ? 'justify-center px-0' : ''}`}
            >
              <Icon
                className={`h-3.5 w-3.5 shrink-0 ${
                  isActive ? 'text-violet-300' : 'text-zinc-500 group-hover:text-zinc-300'
                }`}
              />
              {!collapsed && <span className="truncate">{item.label}</span>}
            </button>
          );
        })}
      </nav>

      {/* Scrollable middle sections (Projects + Recent Chats) */}
      {!collapsed ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden border-t border-white/[0.06]">
          {/* 4. Projects / Workspaces Section */}
          <section className="flex min-h-0 flex-1 flex-col overflow-hidden px-2 pt-2.5 pb-1.5">
            <div className="mb-1.5 flex items-center justify-between gap-1 px-1">
              <button
                type="button"
                onClick={() => setProjectsOpen((v) => !v)}
                className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 hover:text-zinc-300"
              >
                {projectsOpen ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
                <span>Projects</span>
              </button>

              <div className="flex items-center gap-0.5">
                {projectRoot && (
                  <button
                    type="button"
                    onClick={onRefreshTree}
                    title="Refresh file tree"
                    aria-label="Refresh file tree"
                    className="rounded p-1 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200"
                  >
                    <RefreshCw className={`h-3 w-3 ${treeLoading ? 'animate-spin' : ''}`} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={onBrowseFolder}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-violet-300 transition-colors hover:bg-violet-500/15"
                >
                  <FolderPlus className="h-3 w-3" />
                  <span>Open Folder</span>
                </button>
              </div>
            </div>

            {projectsOpen && (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {/* Active folder bar + optional manual path fallback */}
                {projectRoot ? (
                  <div className="mb-1 flex items-center justify-between gap-1.5 rounded-md border border-white/[0.06] bg-white/[0.03] px-2 py-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <FolderOpen className="h-3 w-3 shrink-0 text-violet-400" />
                      <span
                        title={projectRoot}
                        className="truncate text-[11px] font-medium text-zinc-200"
                      >
                        {projectName}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowManualInput((v) => !v)}
                      title="Enter path manually"
                      className="text-[10px] text-zinc-500 hover:text-zinc-200"
                    >
                      path
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowManualInput((v) => !v)}
                    className="mb-1 rounded-md border border-dashed border-white/[0.08] px-2 py-1.5 text-left text-[10px] text-zinc-500 transition-colors hover:border-white/[0.18] hover:text-zinc-300"
                  >
                    Or click to paste a folder path…
                  </button>
                )}

                {showManualInput && (
                  <form onSubmit={handleManualSubmit} className="mb-1.5 flex gap-1">
                    <input
                      type="text"
                      value={manualPath}
                      onChange={(e) => setManualPath(e.target.value)}
                      placeholder="C:\Projects\MyApp"
                      className="h-6 min-w-0 flex-1 rounded border border-white/[0.12] bg-[#15151a] px-2 font-mono text-[10px] text-zinc-100 placeholder-zinc-600 outline-none focus:border-violet-500/60"
                    />
                    <button
                      type="submit"
                      className="h-6 rounded bg-white/[0.1] px-2 text-[10px] font-medium text-zinc-200 hover:bg-white/[0.18]"
                    >
                      Go
                    </button>
                  </form>
                )}

                {/* Collapsible File Tree */}
                <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
                  {treeLoading && fileTree.length === 0 ? (
                    <div className="flex items-center gap-1.5 px-2 py-2 text-[11px] text-zinc-500">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Loading tree…
                    </div>
                  ) : fileTree.length > 0 ? (
                    fileTree.map((node) => (
                      <TreeRow
                        key={node.path}
                        node={node}
                        depth={0}
                        expanded={expandedDirs}
                        onToggleDir={toggleDir}
                        attachedPaths={attachedPaths}
                        onAttachFile={onAttachFile}
                      />
                    ))
                  ) : (
                    <p className="px-2 py-1 text-[10px] text-zinc-600">
                      {projectRoot
                        ? 'No readable files found.'
                        : 'Open a folder to browse files & attach context.'}
                    </p>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* 5. Recent Chats Section */}
          <section className="flex max-h-[38%] min-h-[96px] flex-col overflow-hidden border-t border-white/[0.06] px-2 pt-2 pb-1.5">
            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              className="mb-1 flex items-center gap-1 px-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 hover:text-zinc-300"
            >
              {historyOpen ? (
                <ChevronDown className="h-3 w-3" />
              ) : (
                <ChevronRight className="h-3 w-3" />
              )}
              <span>Recent Chats</span>
              {threads.length > 0 && (
                <span className="ml-auto font-mono text-[9px] text-zinc-600">
                  {threads.length}
                </span>
              )}
            </button>

            {historyOpen && (
              <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-0.5">
                {threads.length === 0 ? (
                  <p className="px-2 py-1 text-[10px] text-zinc-600">
                    Your conversations will appear here.
                  </p>
                ) : (
                  threads.map((thread) => {
                    const isActive =
                      activeView === 'chat' && thread.id === activeThreadId;
                    return (
                      <div
                        key={thread.id}
                        className={`group flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] transition-colors ${
                          isActive
                            ? 'bg-white/[0.08] text-zinc-100'
                            : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectThread(thread.id)}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          <MessageSquare className="h-3 w-3 shrink-0 text-zinc-500" />
                          <span className="truncate">{thread.title}</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteThread(thread.id);
                          }}
                          title="Delete chat"
                          aria-label={`Delete ${thread.title}`}
                          className="rounded p-0.5 text-zinc-600 opacity-0 transition-all hover:bg-rose-500/15 hover:text-rose-300 group-hover:opacity-100"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </section>
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center gap-2 border-t border-white/[0.06] pt-3">
          <button
            type="button"
            onClick={onBrowseFolder}
            title="Open Project Folder"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-500 hover:bg-white/[0.06] hover:text-violet-300"
          >
            <FolderPlus className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* 6. Footer GPU summary */}
      <div className="shrink-0 border-t border-white/[0.08] p-2.5">
        {collapsed ? (
          <div
            title={`${workerState} · ${activeModel}`}
            className="flex flex-col items-center gap-2 py-1"
          >
            <span className={`h-2 w-2 rounded-full ${STATE_DOT[workerState]}`} />
            <Cpu className="h-3.5 w-3.5 text-zinc-500" />
          </div>
        ) : (
          <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-2.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                <Cpu className="h-3 w-3" />
                Remote GPU
              </span>
              <span className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-300">
                <span className={`h-1.5 w-1.5 rounded-full ${STATE_DOT[workerState]}`} />
                {workerState}
              </span>
            </div>
            <p className="mt-1.5 truncate font-mono text-[11px] text-zinc-400">
              {activeModel || 'No model selected'}
            </p>
            <p className="mt-0.5 text-[10px] text-zinc-600">Kaggle T4 ×2 · ~30 GB VRAM</p>
          </div>
        )}
      </div>
    </aside>
  );
}
