import type { AgentAction, WorkspaceNode } from '../types/api';

function uid(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function summarizeTreePaths(nodes: WorkspaceNode[], maxPaths = 100): string {
  const lines: string[] = [];
  const walk = (items: WorkspaceNode[]) => {
    for (const item of items) {
      if (lines.length >= maxPaths) return;
      lines.push(item.type === 'folder' ? `${item.path}/` : item.path);
      if (item.children) walk(item.children);
    }
  };
  walk(nodes);
  if (lines.length === maxPaths) {
    lines.push('... (truncated)');
  }
  return lines.join('\n');
}

export function buildAgentSystemPrompt(
  userSystemPrompt: string,
  projectRoot: string | null,
  treeNodes: WorkspaceNode[],
): string {
  const workspaceSection = projectRoot
    ? `Active Workspace Root: ${projectRoot}\n\nProject Files:\n${summarizeTreePaths(treeNodes) || '(empty)'}`
    : 'No workspace folder is currently open. If file access is needed, ask the user to click "+ Open Folder" in the sidebar.';

  const toolInstructions = `You are operating in AGENT mode inside KaggleLM. You can inspect and modify the user's local workspace using these exact XML action blocks:

1. Read a file (auto-executed, file contents are returned to you):
<read_file path="relative/path/to/file.cs" />

2. Create or overwrite a file (user clicks Apply/Reject before writing — provide FULL file content):
<write_file path="relative/path/to/file.cs">
...complete file content...
</write_file>

3. Run a PowerShell command in the project root (user clicks Run/Cancel before executing):
<run_command>dotnet build</run_command>

Rules:
- Always use forward slashes in relative paths inside the project root. Never use absolute paths or "../".
- Emit XML action blocks directly (do NOT wrap the XML tag itself in markdown code fences).
- Read a file before modifying it if its full content is not already in the conversation.
- After emitting action blocks, stop and wait for the tool output. Never fabricate file contents or command output.`;

  return [userSystemPrompt.trim(), toolInstructions, workspaceSection]
    .filter(Boolean)
    .join('\n\n---\n\n');
}

const XML_READ_REGEX =
  /<read_file\s+[^>]*?path\s*=\s*["']([^"']+)["'][^>]*?(?:\/>|>\s*<\/read_file>)/gi;
const XML_WRITE_REGEX =
  /<write_file\s+[^>]*?path\s*=\s*["']([^"']+)["'][^>]*?>([\s\S]*?)<\/write_file>/gi;
const XML_RUN_REGEX = /<run_command\b[^>]*?>([\s\S]*?)<\/run_command>/gi;

function trimSingleWrapperNewlines(body: string): string {
  let result = body;
  if (result.startsWith('\r\n')) result = result.slice(2);
  else if (result.startsWith('\n')) result = result.slice(1);
  if (result.endsWith('\r\n')) result = result.slice(0, -2);
  else if (result.endsWith('\n')) result = result.slice(0, -1);
  return result;
}

export function parseXmlActions(rawText: string): {
  actions: AgentAction[];
  cleanedText: string;
} {
  const matches: Array<{ index: number; length: number; action: AgentAction }> = [];

  for (const m of rawText.matchAll(XML_READ_REGEX)) {
    const filePath = m[1]?.trim();
    if (!filePath || m.index === undefined) continue;
    matches.push({
      index: m.index,
      length: m[0].length,
      action: {
        id: uid('read'),
        type: 'read_file',
        path: filePath.replace(/\\/g, '/'),
        status: 'pending',
      },
    });
  }

  for (const m of rawText.matchAll(XML_WRITE_REGEX)) {
    const filePath = m[1]?.trim();
    if (!filePath || m.index === undefined) continue;
    matches.push({
      index: m.index,
      length: m[0].length,
      action: {
        id: uid('write'),
        type: 'write_file',
        path: filePath.replace(/\\/g, '/'),
        content: trimSingleWrapperNewlines(m[2] ?? ''),
        status: 'pending',
      },
    });
  }

  for (const m of rawText.matchAll(XML_RUN_REGEX)) {
    const command = m[1]?.trim();
    if (!command || m.index === undefined) continue;
    matches.push({
      index: m.index,
      length: m[0].length,
      action: {
        id: uid('cmd'),
        type: 'run_command',
        command,
        status: 'pending',
      },
    });
  }

  matches.sort((a, b) => a.index - b.index);

  let cleaned = '';
  let cursor = 0;
  for (const item of matches) {
    if (item.index < cursor) continue;
    cleaned += rawText.slice(cursor, item.index);
    cursor = item.index + item.length;
  }
  cleaned += rawText.slice(cursor);

  return {
    actions: matches.map((m) => m.action),
    cleanedText: cleaned.replace(/\n{3,}/g, '\n\n').trim(),
  };
}

export function hideStreamingActionTags(rawText: string): string {
  let out = rawText
    .replace(XML_READ_REGEX, '')
    .replace(XML_WRITE_REGEX, '\n_Preparing file change proposal…_\n')
    .replace(XML_RUN_REGEX, '\n_Preparing command…_\n');

  const partialWrite = out.search(/<write_file\b[^>]*>/i);
  if (partialWrite >= 0) {
    out = out.slice(0, partialWrite) + '\n_Drafting file change…_\n';
  }
  const partialCmd = out.search(/<run_command\b[^>]*>/i);
  if (partialCmd >= 0) {
    out = out.slice(0, partialCmd) + '\n_Drafting command…_\n';
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}
