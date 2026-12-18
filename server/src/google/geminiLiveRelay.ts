import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import fs from 'node:fs';
import path from 'node:path';
import type { LocalGravityDB } from '../db/database.js';
import type { Harness2Manager } from '../harness/harnessManager.js';
import type { SkillManager } from '../skills/skillManager.js';
import type { BuiltinToolExecutor } from '../tools/builtinTools.js';
import type { McpClientManager } from '../mcp/mcpManager.js';
import { BUILTIN_TOOLS_SCHEMA } from '../tools/builtinToolsSchema.js';
import type { ToolExec, ToolExecutionContext } from '../tools/handlers/types.js';
import { getPathsConfig } from '../core/pathsConfig.js';
import { transcribeAudioWithGoogle } from './googleAiEngine.js';
import { LocalVoiceWorker } from '../voice/localVoiceWorker.js';
import {
  buildSeniorDevVoicePersona,
  resolvePersonaGender,
  type PersonaGender,
} from '../voice/seniorDevPersonas.js';
import {
  readBrainProviderConfig,
  executeGeminiMediaAction,
  getLastThreadMedia,
  setLastThreadMedia,
  type ThreadMediaLayer,
} from '../tools/handlers/comfyui/geminiMedia.js';

type LiveMode = 'grill_me' | 'general';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'target',
  '.next',
  '.runtime',
  '.turbo',
  'coverage',
  '.cache',
]);

const SEARCHABLE_EXTS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.rs',
  '.go',
  '.java',
  '.cs',
  '.cpp',
  '.c',
  '.h',
  '.json',
  '.md',
  '.css',
  '.html',
  '.yml',
  '.yaml',
  '.toml',
]);

function resolveWorkspaceRoot(
  db: LocalGravityDB,
  repoRoot: string,
  projectId?: string,
  threadId?: string
): { root: string; name: string } {
  const tryProject = (pid?: string) => {
    if (!pid) return undefined;
    const p = db.getProject(pid);
    if (p?.root_path && fs.existsSync(p.root_path)) return p;
    return undefined;
  };

  let project = tryProject(projectId);
  if (!project && threadId) {
    const thread = db.getThread(threadId);
    if (thread?.project_id) {
      project = tryProject(thread.project_id);
    }
  }
  if (!project) {
    const firstValid = db.listProjects().find((p) => p.root_path && fs.existsSync(p.root_path));
    if (firstValid) project = firstValid;
  }

  const root = project?.root_path || repoRoot;
  return {
    root: path.resolve(root),
    name: project?.name || path.basename(root) || 'Workspace',
  };
}

function resolveSafePath(workspaceRoot: string, relPath?: string): string | null {
  const normRoot = path.resolve(workspaceRoot);
  const candidate = path.resolve(normRoot, (relPath || '.').trim() || '.');
  if (candidate === normRoot) return candidate;
  if (candidate.startsWith(normRoot + path.sep)) return candidate;
  return null;
}

function collectSampleFiles(root: string, maxFiles = 65): string[] {
  const results: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];

  while (queue.length > 0 && results.length < maxFiles) {
    const current = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (entry.name.startsWith('.') && entry.name !== '.env.example') continue;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name) && current.depth < 3) {
          queue.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 });
        }
      } else if (entry.isFile()) {
        const rel = path.relative(root, path.join(current.dir, entry.name)).replace(/\\/g, '/');
        results.push(rel);
      }
    }
  }
  return results;
}

function summarizePackageJson(pkgPath: string, label: string): string | null {
  try {
    if (!fs.existsSync(pkgPath)) return null;
    const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    const scripts = raw?.scripts ? Object.keys(raw.scripts).slice(0, 8).join(', ') : '';
    const deps = raw?.dependencies ? Object.keys(raw.dependencies).slice(0, 12).join(', ') : '';
    return `${label}: name=${raw?.name || 'unknown'}${scripts ? ` scripts=[${scripts}]` : ''}${deps ? ` deps=[${deps}]` : ''}`;
  } catch {
    return null;
  }
}

function buildWorkspaceDigest(workspaceRoot: string, projectName: string): string {
  const pkgLines = [
    summarizePackageJson(path.join(workspaceRoot, 'package.json'), 'root/package.json'),
    summarizePackageJson(path.join(workspaceRoot, 'server', 'package.json'), 'server/package.json'),
    summarizePackageJson(path.join(workspaceRoot, 'client', 'package.json'), 'client/package.json'),
  ].filter(Boolean);

  const files = collectSampleFiles(workspaceRoot, 65);
  const digest = [
    `Project: ${projectName} (${workspaceRoot})`,
    pkgLines.length > 0 ? `Packages:\n- ${pkgLines.join('\n- ')}` : '',
    files.length > 0 ? `Sample source files (${files.length} shown):\n${files.join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return digest.slice(0, 3200);
}

function toolListWorkspaceFiles(
  workspaceRoot: string,
  args: { directory?: string; max_entries?: number }
): Record<string, any> {
  const target = resolveSafePath(workspaceRoot, args?.directory);
  if (!target) return { error: 'Path escapes active workspace boundary' };
  if (!fs.existsSync(target)) return { error: `Directory not found: ${args?.directory || '.'}` };

  const stat = fs.statSync(target);
  if (!stat.isDirectory()) return { error: `Not a directory: ${args?.directory}` };

  const limit = Math.min(Math.max(Number(args?.max_entries) || 60, 1), 100);
  const items: string[] = [];
  const entries = fs.readdirSync(target, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (items.length >= limit) break;
    if (IGNORED_DIRS.has(entry.name)) continue;
    const rel = path.relative(workspaceRoot, path.join(target, entry.name)).replace(/\\/g, '/');
    items.push(entry.isDirectory() ? `${rel}/` : rel);
  }
  return {
    directory: path.relative(workspaceRoot, target).replace(/\\/g, '/') || '.',
    count: items.length,
    entries: items,
  };
}

function readWorkspaceFileSlice(
  workspaceRoot: string,
  args: { path?: string; start_line?: number; end_line?: number },
  opts?: { prefixLineNumbers?: boolean; maxLines?: number; maxChars?: number }
): Record<string, any> {
  if (!args?.path || typeof args.path !== 'string') {
    return { error: 'Missing required "path" argument' };
  }
  const target = resolveSafePath(workspaceRoot, args.path);
  if (!target) return { error: 'Path escapes active workspace boundary' };
  if (!fs.existsSync(target)) return { error: `File not found: ${args.path}` };

  const stat = fs.statSync(target);
  if (!stat.isFile()) return { error: `Not a file: ${args.path}` };
  if (stat.size > 1_000_000) {
    return { error: `File too large (${stat.size} bytes); pass a smaller file or search first.` };
  }

  const lines = fs.readFileSync(target, 'utf-8').split(/\r?\n/);
  const maxLines = opts?.maxLines ?? 200;
  const maxChars = opts?.maxChars ?? 10_000;
  const start = Math.max(1, Number(args.start_line) || 1);
  const end = Math.min(
    lines.length,
    Math.max(start, Number(args.end_line) || start + Math.min(140, maxLines - 1)),
    start + maxLines - 1
  );
  const slice = opts?.prefixLineNumbers
    ? lines.slice(start - 1, end).map((line, i) => `L${start + i}: ${line}`)
    : lines.slice(start - 1, end);
  let content = slice.join('\n');
  if (content.length > maxChars) {
    content = content.slice(0, maxChars) + '\n... [truncated]';
  }
  return {
    path: path.relative(workspaceRoot, target).replace(/\\/g, '/'),
    totalLines: lines.length,
    startLine: start,
    endLine: end,
    content,
  };
}

function toolReadWorkspaceFile(
  workspaceRoot: string,
  args: { path?: string; start_line?: number; end_line?: number }
): Record<string, any> {
  return readWorkspaceFileSlice(workspaceRoot, args, {
    prefixLineNumbers: true,
    maxLines: 200,
    maxChars: 10_000,
  });
}

function inferLiveMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.pdf': 'application/pdf',
    '.md': 'text/markdown; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.ts': 'text/plain; charset=utf-8',
    '.tsx': 'text/plain; charset=utf-8',
    '.js': 'text/plain; charset=utf-8',
    '.jsx': 'text/plain; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
  };
  return map[ext] || 'application/octet-stream';
}

function inferCodeLanguage(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase().replace(/^\./, '');
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    jsx: 'jsx',
    py: 'python',
    rs: 'rust',
    go: 'go',
    md: 'markdown',
    json: 'json',
    css: 'css',
    html: 'html',
    yml: 'yaml',
    yaml: 'yaml',
  };
  return map[ext] || ext || 'text';
}

function toolSearchWorkspaceCode(
  workspaceRoot: string,
  args: { query?: string; directory?: string }
): Record<string, any> {
  const query = typeof args?.query === 'string' ? args.query.trim() : '';
  if (!query) return { error: 'Missing required "query" string' };

  const startDir = resolveSafePath(workspaceRoot, args?.directory);
  if (!startDir) return { error: 'Directory escapes workspace boundary' };
  if (!fs.existsSync(startDir)) return { error: `Directory not found: ${args?.directory}` };

  const needle = query.toLowerCase();
  const matches: string[] = [];
  const queue: string[] = [startDir];
  let filesScanned = 0;

  while (queue.length > 0 && filesScanned < 350 && matches.length < 25) {
    const dir = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (filesScanned >= 350 || matches.length >= 25) break;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) queue.push(full);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!SEARCHABLE_EXTS.has(ext)) continue;
        filesScanned++;
        try {
          const stat = fs.statSync(full);
          if (stat.size > 512_000) continue;
          const text = fs.readFileSync(full, 'utf-8');
          if (!text.toLowerCase().includes(needle)) continue;
          const lines = text.split(/\r?\n/);
          const rel = path.relative(workspaceRoot, full).replace(/\\/g, '/');
          for (let i = 0; i < lines.length && matches.length < 25; i++) {
            if (lines[i].toLowerCase().includes(needle)) {
              matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 140)}`);
            }
          }
        } catch {}
      }
    }
  }

  return {
    query,
    filesScanned,
    matchCount: matches.length,
    matches,
  };
}

function extractMcpMediaUrl(text: string): { url: string; isVideo: boolean } | null {
  if (!text) return null;
  const match = text.match(/\/api\/mcp-outputs\/([^\s)\]"']+)/i);
  if (!match) return null;
  const url = `/api/mcp-outputs/${match[1]}`;
  const isVideo = /\.(mp4|webm)(\?.*)?$/i.test(url);
  return { url, isVideo };
}

function stripMarkdownTitle(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0 && !l.trim().startsWith('<!--'))
    .join('\n');
}

function buildCapabilitiesBriefing(params: {
  workspaceRoot: string;
  harness?: Harness2Manager;
  skills?: SkillManager;
  mcp?: McpClientManager;
}): string {
  const { workspaceRoot, harness, skills, mcp } = params;
  const parts: string[] = [];

  if (harness) {
    try {
      const comps = harness.listHarnessComponents(workspaceRoot);
      const pick = (id: string, maxLen: number) => {
        const c = comps.find((x) => x.id === id);
        if (!c?.content?.trim()) return '';
        const cleaned = stripMarkdownTitle(c.content).slice(0, maxLen);
        return cleaned ? `## ${c.name}\n${cleaned}` : '';
      };
      const harnessPieces = [
        pick('experience', 700),
        pick('memory', 500),
        pick('guardrails', 450),
      ].filter(Boolean);

      const activePlugins = harness
        .listPlugins(workspaceRoot)
        .filter((p) => p.status === 'active');
      if (activePlugins.length > 0) {
        harnessPieces.push(
          `Active Harness Plugins: ${activePlugins.map((p) => `${p.name}${p.directive ? ` (${p.directive})` : ''}`).join('; ').slice(0, 350)}`
        );
      }
      if (harnessPieces.length > 0) {
        parts.push(`Harness² Context (.localgravity/harness/):\n${harnessPieces.join('\n')}`.slice(0, 1750));
      }
    } catch {}
  }

  if (skills) {
    try {
      const skillList = skills.listSkills();
      if (skillList.length > 0) {
        const lines = skillList
          .slice(0, 35)
          .map((s) => `- ${s.name}: ${(s.description || '').slice(0, 90)}`);
        parts.push(`Available LocalGravity Skills (${skillList.length} total; call read_skill({ name }) for full instructions):\n${lines.join('\n')}`.slice(0, 1100));
      }
    } catch {}
  }

  try {
    const builtinNames = BUILTIN_TOOLS_SCHEMA.map((t) => t.function.name).join(', ');
    const connectedServers = mcp
      ? mcp.listServers().filter((s) => s.status === 'connected').map((s) => s.name)
      : [];
    const mcpTools = mcp ? mcp.listActiveTools().slice(0, 25).map((t) => `${t.serverName}:${t.name}`) : [];
    const toolLines = [
      `Builtin Tools callable via run_localgravity_tool: ${builtinNames}`,
      connectedServers.length > 0
        ? `Connected MCP Servers: ${connectedServers.join(', ')}${mcpTools.length > 0 ? ` | Sample MCP Tools: ${mcpTools.join(', ')}` : ''}`
        : '',
    ].filter(Boolean);
    parts.push(toolLines.join('\n').slice(0, 1000));
  } catch {}

  return parts.join('\n\n').slice(0, 3900);
}

function buildLiveSystemInstruction(params: {
  mode: LiveMode;
  gender: PersonaGender;
  projectName: string;
  workspaceDigest: string;
  recentThreadText: string;
  capabilitiesBriefing: string;
}): string {
  const { mode, gender, projectName, workspaceDigest, recentThreadText, capabilitiesBriefing } = params;
  const seniorDevPersona = buildSeniorDevVoicePersona(gender);

  const creativeGuide = [
    'CREATIVE & WORKSPACE POWERS (you can create or edit anything the user asks for and show it live on screen!):',
    '- `edit_image`: STRICT IN-PLACE EDIT of the current image (or a specific layer when `target_layer_index` is given) using Nano Banana 3 (`gemini-nano-banana-3`). Whenever the user asks to *change, modify, tweak, recolor, add, remove, or swap* something on the image already shown, ALWAYS call `edit_image` (or `remove_background` / `split_image_layers` / `vectorize_to_svg` / `update_layer`) — NEVER call `generate_image` from scratch unless they explicitly ask for a brand-new picture!',
    '- `split_image_layers`: Decompose the active image into pixel-registered transparent RGBA PNG layers and display the interactive layer stack in the Artifact Stage.',
    '- `remove_background`: Isolate the subject cleanly onto a native transparent RGBA PNG cutout.',
    '- `vectorize_to_svg`: Convert or design an image as a crisp layered editable SVG displayed in the Artifact Stage.',
    '- `update_layer`: Manipulate layers by voice (`toggle_visibility`, `set_opacity`, `move`, `reorder`, `solo`, `delete`, `flatten`).',
    '- `control_avatar_rig`: Expressively animate your 3D Constellation Avatar (`emotion`, `gesture` like `nod`/`tilt_curious`/`lean_in`/`shrug`/`look_at_artifact`, `head_yaw`/`pitch`/`roll`, `eye_gaze_x`/`y`, `shoulder_shift`, `hair_energy`, or switching `persona_gender` between `female` and `male`). Audio automatically handles talking, lip sync, and micro eye movements.',
    '- `generate_image`: Generate a BRAND-NEW image via Nano Banana 3 (`gemini-nano-banana-3`, supports `transparent_background`, `aspect_ratio`, `image_size` 1K/2K/4K/8K) or local ComfyUI (`engine: "comfyui"`). Automatically opens the image in the Artifact Stage.',
    '- `generate_video`: Generate videos using Gemini Omni 1.2 Flash and show them in the Artifact Stage.',
    '- `present_artifact` / `dismiss_artifact`: Slide open the split-screen Artifact Stage on the right side of the UI for code snippets, workspace files, Markdown architecture/comparison docs, images, SVGs, PDFs, videos, or rich self-contained HTML diagrams/mockups (`kind: "html"`). NEVER try to read code or long tables aloud — call `present_artifact` and explain the takeaway naturally!',
    '- `write_workspace_file`: Create or update real code, markdown docs, scripts, or HTML files inside the workspace and optionally show them immediately in the Artifact Stage.',
    '- `read_harness` & `update_harness`: Inspect `.localgravity/harness/` files (`EXPERIENCE.md`, `memory.md`, `guardrails.md`, `tools.md`, `system.md`, `subagents.md`, `plugins`) or log new procedural learnings/experience.',
    '- `list_skills` & `read_skill`: Browse and read any LocalGravity skill before performing specialized tasks.',
    '- `run_localgravity_tool`: Execute ANY builtin LocalGravity tool (`capture_screen`, `browser_inspect`, `search_web`, `lsp_diagnostics`, `run_terminal`, `read_system_logs`, `comfyui`, etc.) or connected MCP server tool.',
  ].join('\n');

  const coreVoiceRules =
    mode === 'grill_me'
      ? [
          seniorDevPersona,
          `You are LocalGravity's Voice Architect running in /grill-me Brainstorm & Refactor mode for project "${projectName}".`,
          'Your goal is to brainstorm features, stress-test architecture, create visual/code/media artifacts on demand, and uncover high-leverage refactors directly grounded in the real codebase and Harness².',
          'How to talk:',
          '- Speak like a sharp senior staff engineer pairing live: concise, conversational (1 to 3 short sentences per turn). NEVER read long bullet lists or raw code syntax aloud.',
          '- Probe before assuming: ask ONE focused question or present ONE crisp Option A vs Option B trade-off at a time so the user can think out loud or interrupt easily.',
          '- Use your codebase inspection tools (`search_workspace_code`, `read_workspace_file`, `list_workspace_files`) and `read_harness` before guessing about architecture or past experience.',
          '- Help converge toward concrete actionable decisions the user can send to /plan when done.',
          creativeGuide,
        ].join('\n')
      : [
          seniorDevPersona,
          `You are LocalGravity's live voice assistant for project "${projectName}".`,
          'Keep spoken replies natural, concise (1 to 3 sentences when possible), and direct so the user can converse and interrupt naturally.',
          creativeGuide,
        ].join('\n');

  const sections = [coreVoiceRules];
  if (capabilitiesBriefing) {
    sections.push(capabilitiesBriefing);
  }
  if (workspaceDigest) {
    sections.push(`Active Workspace Snapshot:\n${workspaceDigest.slice(0, 2200)}`);
  }
  if (recentThreadText) {
    sections.push(`Recent Thread Context:\n${recentThreadText.slice(0, 1400)}`);
  }
  return sections.join('\n\n').slice(0, 9000);
}

function buildRecentThreadContext(db: LocalGravityDB, threadId?: string): string {
  if (!threadId) return '';
  try {
    const msgs = db
      .listMessages(threadId)
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content?.trim())
      .slice(-6);
    if (msgs.length === 0) return '';
    return msgs
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.trim().slice(0, 420)}`)
      .join('\n')
      .slice(0, 2200);
  } catch {
    return '';
  }
}

async function transcribeWithWhisper(params: {
  audioBase64: string;
  mimeType: string;
  whisperUrl: string;
  whisperModel?: string;
}): Promise<{ text: string; modelUsed: string }> {
  const buf = Buffer.from(params.audioBase64, 'base64');
  const mime = params.mimeType || 'audio/webm';
  const ext = mime.includes('wav')
    ? 'wav'
    : mime.includes('mp4') || mime.includes('m4a')
      ? 'm4a'
      : mime.includes('ogg')
        ? 'ogg'
        : mime.includes('mpeg') || mime.includes('mp3')
          ? 'mp3'
          : 'webm';

  const trimmed = params.whisperUrl.trim().replace(/\/+$/, '');
  const endpoint =
    trimmed.endsWith('/transcriptions') || trimmed.endsWith('/inference')
      ? trimmed
      : `${trimmed}/v1/audio/transcriptions`;

  const model = (params.whisperModel || 'whisper-1').trim() || 'whisper-1';
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: mime }), `recording.${ext}`);
  fd.append('model', model);

  const response = await fetch(endpoint, {
    method: 'POST',
    body: fd,
    signal: AbortSignal.timeout(45_000),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Local Whisper HTTP ${response.status}: ${errText.slice(0, 200)}`);
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data: any = await response.json();
    const txt = String(data?.text || data?.transcript || '').trim();
    return { text: txt, modelUsed: model };
  }
  const rawText = (await response.text()).trim();
  return { text: rawText, modelUsed: model };
}

function buildMinimalExec(deps: {
  db: LocalGravityDB;
  mcp?: McpClientManager;
  skills?: SkillManager;
  tools?: BuiltinToolExecutor;
}): ToolExec {
  if (deps.tools) return deps.tools.asExec();
  return {
    db: deps.db,
    terminal: undefined as any,
    mcp: deps.mcp,
    skills: deps.skills,
    permissions: undefined as any,
    resolveSafePath: (w, p) => resolveSafePath(w, p) || path.resolve(w, p || '.'),
    executeTool: async () => ({
      stdout: '',
      stderr: 'BuiltinToolExecutor not attached to Live relay',
      exitCode: 1,
      durationMs: 0,
    }),
  };
}

function parseMediaResultJson(stdout: string): {
  apiUrl?: string;
  localPath?: string;
  interactionId?: string;
  layers?: ThreadMediaLayer[];
  svgContent?: string;
  model?: string;
} {
  try {
    const parsed = JSON.parse(stdout.split('\n[MCP ')[0].trim());
    if (parsed && typeof parsed === 'object') {
      return {
        apiUrl: typeof parsed.apiUrl === 'string' ? parsed.apiUrl : undefined,
        localPath: typeof parsed.localPath === 'string' ? parsed.localPath : undefined,
        interactionId: typeof parsed.interactionId === 'string' ? parsed.interactionId : undefined,
        layers: Array.isArray(parsed.layers) ? parsed.layers : undefined,
        svgContent: typeof parsed.svgContent === 'string' ? parsed.svgContent : undefined,
        model: typeof parsed.model === 'string' ? parsed.model : undefined,
      };
    }
  } catch {}
  const fallback = extractMcpMediaUrl(stdout);
  return fallback ? { apiUrl: fallback.url } : {};
}

export function registerGeminiLiveRoutes(deps: {
  app: FastifyInstance;
  db: LocalGravityDB;
  broadcastSync: (event: Record<string, any>) => void;
  repoRoot: string;
  harness?: Harness2Manager;
  skills?: SkillManager;
  tools?: BuiltinToolExecutor;
  mcp?: McpClientManager;
}): void {
  const { app, db, broadcastSync, repoRoot, harness, skills, tools, mcp } = deps;

  app.get('/ws/gemini-live', { websocket: true }, (clientSocket, req) => {
    const query = (req.query || {}) as Record<string, string | undefined>;
    const requestedModel = (query.model || 'gemini-live-duplex-1').trim() || 'gemini-live-duplex-1';
    const voice = (query.voice || 'Aoede').trim() || 'Aoede';
    const gender: PersonaGender = resolvePersonaGender(query.gender, voice);
    const mode: LiveMode = query.mode === 'general' ? 'general' : 'grill_me';
    const threadId = query.threadId?.trim() || undefined;
    const projectId = query.projectId?.trim() || undefined;
    const enableGoogleSearch = query.googleSearch !== '0';

    console.log(
      `[GeminiLive] Client connecting (model=${requestedModel}, voice=${voice}, gender=${gender}, mode=${mode}, threadId=${threadId || 'none'})`
    );

    const sendClient = (payload: Record<string, any>) => {
      if (clientSocket.readyState === 1) {
        try {
          clientSocket.send(JSON.stringify(payload));
        } catch {}
      }
    };

    const apiKey = (
      readBrainProviderConfig().googleApiKey ||
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      ''
    ).trim();

    if (!apiKey) {
      sendClient({
        type: 'LIVE_ERROR',
        error: 'Google API key not configured. Add it in Settings → Models & AI.',
      });
      try {
        clientSocket.close(1008, 'Missing Google API key');
      } catch {}
      return;
    }

    const { root: workspaceRoot, name: projectName } = resolveWorkspaceRoot(
      db,
      repoRoot,
      projectId,
      threadId
    );
    const workspaceDigest = buildWorkspaceDigest(workspaceRoot, projectName);
    const recentThreadText = buildRecentThreadContext(db, threadId);
    const capabilitiesBriefing = buildCapabilitiesBriefing({
      workspaceRoot,
      harness,
      skills,
      mcp,
    });
    const systemInstructionText = buildLiveSystemInstruction({
      mode,
      gender,
      projectName,
      workspaceDigest,
      recentThreadText,
      capabilitiesBriefing,
    });

    let upstreamWs: WebSocket | null = null;
    let clientClosed = false;
    let setupCompleted = false;
    let currentModel = requestedModel;
    let didFallback = false;
    const effectiveMediaKey = threadId || `live-session-${Date.now()}`;
    let sessionImageState = getLastThreadMedia(threadId);

    const connectUpstream = (targetModel: string) => {
      currentModel = targetModel;
      setupCompleted = false;

      const apiVersion =
        targetModel === 'gemini-3.8-live-extended-thinking' ? 'v1alpha' : 'v1beta';
      const upstreamUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.${apiVersion}.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(
        apiKey
      )}`;

      const ws = new WebSocket(upstreamUrl);
      upstreamWs = ws;

      const tryFallbackIfEligible = (reason: string): boolean => {
        if (
          !clientClosed &&
          !setupCompleted &&
          !didFallback &&
          (targetModel === 'gemini-live-duplex-1' || targetModel === 'gemini-4-live')
        ) {
          didFallback = true;
          const fallbackModel =
            targetModel === 'gemini-live-duplex-1' ? 'gemini-live-1' : 'gemini-3.8-live';
          sendClient({
            type: 'LIVE_FALLBACK',
            from: targetModel,
            to: fallbackModel,
            reason,
          });
          connectUpstream(fallbackModel);
          return true;
        }
        return false;
      };

      ws.on('open', () => {
        if (clientClosed) {
          try {
            ws.close();
          } catch {}
          return;
        }

        const tools: any[] = [
          {
            functionDeclarations: [
              {
                name: 'list_workspace_files',
                description:
                  'List files and folders inside the active LocalGravity workspace to understand codebase structure.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    directory: {
                      type: 'STRING',
                      description: 'Relative subdirectory path (defaults to workspace root ".")',
                    },
                    max_entries: {
                      type: 'INTEGER',
                      description: 'Maximum entries to list (default 60)',
                    },
                  },
                },
              },
              {
                name: 'read_workspace_file',
                description:
                  'Read a line range from an existing source file in the workspace during architecture/refactor brainstorming.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    path: {
                      type: 'STRING',
                      description: 'Relative file path from workspace root',
                    },
                    start_line: { type: 'INTEGER', description: '1-based start line' },
                    end_line: { type: 'INTEGER', description: '1-based end line' },
                  },
                  required: ['path'],
                },
              },
              {
                name: 'search_workspace_code',
                description:
                  'Search for symbols, components, hooks, or patterns across workspace source files.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    query: { type: 'STRING', description: 'Case-insensitive text or symbol to search' },
                    directory: { type: 'STRING', description: 'Optional relative subdirectory' },
                  },
                  required: ['query'],
                },
              },
              {
                name: 'present_artifact',
                description:
                  'Slide open the split-screen Artifact Stage on the right side of the user interface to display code, a markdown doc/table, an image, a video, a PDF, or a self-contained HTML diagram/UI mockup.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    title: {
                      type: 'STRING',
                      description: 'Short descriptive title for the artifact header',
                    },
                    kind: {
                      type: 'STRING',
                      description: 'Artifact renderer type: code, markdown, image, video, pdf, or html',
                    },
                    content: {
                      type: 'STRING',
                      description:
                        'Inline markdown document, code snippet, or self-contained HTML diagram/mockup when not pointing at a file_path',
                    },
                    file_path: {
                      type: 'STRING',
                      description:
                        'Optional relative workspace path to display directly (code, markdown, image, video, or PDF)',
                    },
                    url: {
                      type: 'STRING',
                      description: 'Optional external or /api/mcp-outputs/... or /api/live/workspace-file URL for image/video/PDF',
                    },
                    start_line: { type: 'INTEGER', description: 'Optional 1-based start line for files' },
                    end_line: { type: 'INTEGER', description: 'Optional 1-based end line for files' },
                    language: { type: 'STRING', description: 'Optional code syntax language' },
                  },
                  required: ['title', 'kind'],
                },
              },
              {
                name: 'dismiss_artifact',
                description:
                  'Close the split-screen Artifact Stage and return the voice orb/persona back to full-screen center.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {},
                },
              },
              {
                name: 'generate_image',
                description:
                  'Generate a new image (or in-place edit when edit_mode="edit" or an image is already shown) using Nano Banana 3 (`gemini-nano-banana-3`) or local ComfyUI, and auto-show it on the Artifact Stage.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    prompt: { type: 'STRING', description: 'Detailed visual prompt or edit instruction' },
                    title: { type: 'STRING', description: 'Optional short artifact title' },
                    edit_mode: { type: 'STRING', description: '"auto", "new" (force brand-new scene), or "edit" (strict in-place modification)' },
                    transparent_background: { type: 'BOOLEAN', description: 'True for native transparent RGBA PNG background' },
                    aspect_ratio: { type: 'STRING', description: 'e.g. 1:1, 16:9, 9:16, 4:3, 3:2' },
                    image_size: { type: 'STRING', description: '1K, 2K, 4K, or 8K' },
                    input_image: { type: 'STRING', description: 'Optional workspace path or /api/mcp-outputs/... URL to edit or reference' },
                    engine: { type: 'STRING', description: 'nano_banana (default cloud) or comfyui (local GPU)' },
                    workflow: { type: 'STRING', description: 'Optional ComfyUI workflow JSON when engine=comfyui' },
                    show_artifact: { type: 'BOOLEAN', description: 'Whether to auto-open on the Artifact Stage (default true)' },
                  },
                  required: ['prompt'],
                },
              },
              {
                name: 'edit_image',
                description:
                  'STRICT IN-PLACE EDIT of the active image (or a specific layer when target_layer_index is provided) using Nano Banana 3. Preserves exact composition, lighting, identity, and all unmentioned details. ALWAYS prefer this over generate_image whenever the user says change, modify, tweak, swap, recolor, add, or remove.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    prompt: { type: 'STRING', description: 'Exact targeted edit instruction describing ONLY what should change' },
                    title: { type: 'STRING', description: 'Optional artifact title' },
                    target_layer_index: { type: 'INTEGER', description: 'Optional layer index from split_image_layers to edit individually' },
                    hex_color: { type: 'STRING', description: 'Optional exact HEX color code (e.g. "#FF4422")' },
                    transparent_background: { type: 'BOOLEAN', description: 'Preserve/output transparent RGBA PNG background' },
                    aspect_ratio: { type: 'STRING', description: 'Optional aspect ratio override' },
                    image_size: { type: 'STRING', description: '1K, 2K, or 4K' },
                  },
                  required: ['prompt'],
                },
              },
              {
                name: 'split_image_layers',
                description:
                  'Decompose the currently active image into pixel-registered transparent RGBA PNG layers using Nano Banana 3 and display the interactive layer stack in the Artifact Stage.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    layer_count: { type: 'INTEGER', description: 'Number of layers to decompose into (2-6, default 4)' },
                    instructions: { type: 'STRING', description: 'Optional guidance on which elements should go onto separate layers' },
                    title: { type: 'STRING', description: 'Optional artifact title' },
                  },
                },
              },
              {
                name: 'remove_background',
                description:
                  'Isolate the main subject of the active image onto a true transparent RGBA PNG background using Nano Banana 3.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    subject: { type: 'STRING', description: 'Optional description of the subject to keep' },
                    title: { type: 'STRING', description: 'Optional artifact title' },
                  },
                },
              },
              {
                name: 'vectorize_to_svg',
                description:
                  'Convert the active image (or a new design description) into a crisp, layered, editable SVG vector graphic displayed in the Artifact Stage.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    instructions: { type: 'STRING', description: 'Design/vectorization prompt' },
                    title: { type: 'STRING', description: 'Optional SVG artifact title' },
                  },
                },
              },
              {
                name: 'update_layer',
                description:
                  'Manipulate layers in the open Artifact Stage layer editor by voice (toggle visibility, adjust opacity, move/scale a layer, reorder, solo, delete, or flatten).',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    action: {
                      type: 'STRING',
                      description: 'toggle_visibility, set_opacity, move, reorder, solo, delete, or flatten',
                    },
                    layer_index: { type: 'INTEGER', description: '0-based layer index to modify' },
                    visible: { type: 'BOOLEAN', description: 'Visibility for toggle_visibility' },
                    opacity: { type: 'NUMBER', description: 'Opacity 0.0 to 1.0 for set_opacity' },
                    dx: { type: 'NUMBER', description: 'Horizontal pixel offset delta for move' },
                    dy: { type: 'NUMBER', description: 'Vertical pixel offset delta for move' },
                    scale: { type: 'NUMBER', description: 'Scale factor (e.g. 1.2) for move' },
                    target_index: { type: 'INTEGER', description: 'Target layer index for reorder' },
                  },
                  required: ['action'],
                },
              },
              {
                name: 'control_avatar_rig',
                description:
                  'Expressively pose or animate the 3D Constellation Avatar face, eyes, hair, shoulders, and female/male sculpt (audio automatically drives talking & subtle eye motion).',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    emotion: {
                      type: 'STRING',
                      description: 'neutral, curious, excited, thoughtful, focused, warm, or skeptical',
                    },
                    gesture: {
                      type: 'STRING',
                      description: 'nod, shake_no, tilt_curious, lean_in, shrug, or look_at_artifact',
                    },
                    head_yaw: { type: 'NUMBER', description: 'Head left/right angle (-30 to 30 deg)' },
                    head_pitch: { type: 'NUMBER', description: 'Head up/down angle (-20 to 20 deg)' },
                    head_roll: { type: 'NUMBER', description: 'Head tilt angle (-18 to 18 deg)' },
                    eye_gaze_x: { type: 'NUMBER', description: 'Eye gaze horizontal (-1 left to 1 right)' },
                    eye_gaze_y: { type: 'NUMBER', description: 'Eye gaze vertical (-1 up to 1 down)' },
                    shoulder_shift: { type: 'NUMBER', description: 'Shoulder shrug/twist (-1 to 1)' },
                    hair_energy: { type: 'NUMBER', description: 'Cosmic hair flow multiplier (0.5 to 2.5)' },
                    persona_gender: { type: 'STRING', description: 'auto, female, or male' },
                    hold: { type: 'BOOLEAN', description: 'Keep pose longer instead of quick decay' },
                  },
                },
              },
              {
                name: 'generate_video',
                description:
                  'Generate a video using Gemini Omni 1.2 Flash and show it in the split-screen Artifact Stage.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    prompt: { type: 'STRING', description: 'Detailed video prompt' },
                    title: { type: 'STRING', description: 'Optional short artifact title' },
                    aspect_ratio: { type: 'STRING', description: '16:9 or 9:16' },
                    input_image: { type: 'STRING', description: 'Optional reference image path' },
                    show_artifact: { type: 'BOOLEAN', description: 'Whether to auto-open on the Artifact Stage (default true)' },
                  },
                  required: ['prompt'],
                },
              },
              {
                name: 'write_workspace_file',
                description:
                  'Create or overwrite a code, markdown, HTML, or text file in the active workspace and optionally display it on the Artifact Stage.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    path: { type: 'STRING', description: 'Relative workspace file path to write' },
                    content: { type: 'STRING', description: 'Full file content' },
                    title: { type: 'STRING', description: 'Optional title when showing as artifact' },
                    show_artifact: { type: 'BOOLEAN', description: 'Auto-display in the Artifact Stage (default true)' },
                  },
                  required: ['path', 'content'],
                },
              },
              {
                name: 'read_harness',
                description:
                  'Inspect Harness² files and past experience (.localgravity/harness/: system, guardrails, memory, experience, tools, subagents, plugins).',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    component: {
                      type: 'STRING',
                      description: 'all, system, guardrails, memory, experience, tools, subagents, or plugins (default all)',
                    },
                    show_artifact: {
                      type: 'BOOLEAN',
                      description: 'Set true to display the Harness document on the Artifact Stage',
                    },
                  },
                },
              },
              {
                name: 'update_harness',
                description:
                  'Record a new insight, architectural decision, or procedural lesson into Harness² memory.md or EXPERIENCE.md.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    component: { type: 'STRING', description: 'memory or experience' },
                    entry: { type: 'STRING', description: 'Concise lesson or decision to persist' },
                  },
                  required: ['component', 'entry'],
                },
              },
              {
                name: 'list_skills',
                description: 'List all available specialized LocalGravity skills and their descriptions.',
                behavior: 'NON_BLOCKING',
                parameters: { type: 'OBJECT', properties: {} },
              },
              {
                name: 'read_skill',
                description: 'Read the full SKILL.md guidelines for a specific skill by name.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    name: { type: 'STRING', description: 'Skill name from list_skills' },
                    show_artifact: { type: 'BOOLEAN', description: 'Show skill instructions on Artifact Stage' },
                  },
                  required: ['name'],
                },
              },
              {
                name: 'run_localgravity_tool',
                description:
                  'Invoke any LocalGravity builtin tool (capture_screen, browser_inspect, search_web, lsp_diagnostics, run_terminal, read_system_logs, comfyui, etc.) or connected MCP tool.',
                behavior: 'NON_BLOCKING',
                parameters: {
                  type: 'OBJECT',
                  properties: {
                    tool_name: { type: 'STRING', description: 'Builtin tool name or MCP tool name' },
                    arguments_json: { type: 'STRING', description: 'JSON object string of arguments for the tool' },
                    server_name: { type: 'STRING', description: 'Optional MCP server name when calling an MCP tool' },
                  },
                  required: ['tool_name'],
                },
              },
            ],
          },
        ];

        if (enableGoogleSearch) {
          tools.push({ googleSearch: {} });
        }

        const setupMsg = {
          setup: {
            model: `models/${targetModel}`,
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: voice },
                },
              },
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            realtimeInputConfig: {
              automaticActivityDetection: { disabled: false },
              activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
            },
            systemInstruction: {
              parts: [{ text: systemInstructionText }],
            },
            tools,
          },
        };

        try {
          ws.send(JSON.stringify(setupMsg));
        } catch (err: any) {
          sendClient({ type: 'LIVE_ERROR', error: err?.message || 'Failed to send Live setup' });
        }
      });

      ws.on('message', (raw: WebSocket.RawData) => {
        if (clientClosed) return;
        let msg: any;
        try {
          msg = JSON.parse(raw.toString('utf-8'));
        } catch {
          return;
        }

        if (msg?.error) {
          const errMessage = msg.error?.message || JSON.stringify(msg.error);
          if (tryFallbackIfEligible(errMessage)) return;
          sendClient({ type: 'LIVE_ERROR', error: errMessage });
          return;
        }

        if (msg?.setupComplete) {
          setupCompleted = true;
          console.log(`[GeminiLive] Setup complete (model=${currentModel}, voice=${voice}, mode=${mode})`);
          sendClient({
            type: 'LIVE_READY',
            model: currentModel,
            voice,
            mode,
            projectName,
          });
        }

        const sc = msg?.serverContent;
        if (sc) {
          if (sc.interrupted) {
            sendClient({ type: 'LIVE_INTERRUPTED' });
          }

          const parts = sc.modelTurn?.parts;
          if (Array.isArray(parts)) {
            for (const part of parts) {
              if (!part || typeof part !== 'object') continue;
              if (part.inlineData?.data) {
                sendClient({
                  type: 'LIVE_AUDIO',
                  data: part.inlineData.data,
                  mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000',
                });
              }
              if (typeof part.text === 'string' && part.text.length > 0) {
                if (part.thought) {
                  sendClient({ type: 'LIVE_THOUGHT', text: part.text });
                } else {
                  sendClient({ type: 'LIVE_TEXT', text: part.text });
                }
              }
            }
          }

          if (sc.inputTranscription?.text) {
            sendClient({
              type: 'LIVE_INPUT_TRANSCRIPT',
              text: sc.inputTranscription.text,
              finished: Boolean(sc.inputTranscription.finished),
            });
          }
          if (sc.outputTranscription?.text) {
            sendClient({
              type: 'LIVE_OUTPUT_TRANSCRIPT',
              text: sc.outputTranscription.text,
              finished: Boolean(sc.outputTranscription.finished),
            });
          }
          if (sc.turnComplete) {
            sendClient({ type: 'LIVE_TURN_COMPLETE' });
          }
        }

        const functionCalls = msg?.toolCall?.functionCalls;
        if (Array.isArray(functionCalls) && functionCalls.length > 0) {
          const minimalExec = buildMinimalExec({ db, mcp, skills, tools });

          for (const fc of functionCalls) {
            const fnName = String(fc?.name || '');
            const fnArgs = (fc?.args || {}) as Record<string, any>;
            const callStartedAt = Date.now();
            console.log(`[GeminiLive] Tool requested: ${fnName}`);

            sendClient({
              type: 'LIVE_TOOL_EVENT',
              name: fnName,
              args: fnArgs,
              status: 'running',
            });

            void (async () => {
              let result: Record<string, any> = {};
              let summary = '';
              const toolCtx: ToolExecutionContext = {
                threadId: effectiveMediaKey,
                messageId: `live-msg-${Date.now()}`,
                workspaceRoot,
              };

              try {
                if (fnName === 'list_workspace_files') {
                  result = toolListWorkspaceFiles(workspaceRoot, fnArgs);
                  summary = `Listed ${fnArgs.directory || '.'} (${result.count ?? 0} items)`;
                } else if (fnName === 'read_workspace_file') {
                  result = toolReadWorkspaceFile(workspaceRoot, fnArgs);
                  summary = `Read ${fnArgs.path || 'file'}`;
                } else if (fnName === 'search_workspace_code') {
                  result = toolSearchWorkspaceCode(workspaceRoot, fnArgs);
                  summary = `Searched "${fnArgs.query || ''}" (${result.matchCount ?? 0} hits)`;
                } else if (fnName === 'present_artifact') {
                  const title = String(fnArgs.title || 'Live Artifact').trim() || 'Live Artifact';
                  const rawKind = String(fnArgs.kind || 'markdown').toLowerCase();
                  let kind: 'code' | 'markdown' | 'image' | 'video' | 'pdf' | 'html' =
                    rawKind === 'code' ||
                    rawKind === 'markdown' ||
                    rawKind === 'image' ||
                    rawKind === 'video' ||
                    rawKind === 'pdf' ||
                    rawKind === 'html'
                      ? rawKind
                      : 'markdown';

                  const filePathArg =
                    typeof fnArgs.file_path === 'string' && fnArgs.file_path.trim()
                      ? fnArgs.file_path.trim()
                      : undefined;

                  let content = typeof fnArgs.content === 'string' ? fnArgs.content : undefined;
                  let url = typeof fnArgs.url === 'string' && fnArgs.url.trim() ? fnArgs.url.trim() : undefined;
                  let language =
                    typeof fnArgs.language === 'string' && fnArgs.language.trim()
                      ? fnArgs.language.trim()
                      : undefined;
                  let resolvedFilePath = filePathArg;
                  let startLine = fnArgs.start_line ? Number(fnArgs.start_line) : undefined;
                  let endLine = fnArgs.end_line ? Number(fnArgs.end_line) : undefined;

                  if (filePathArg) {
                    const lower = filePathArg.toLowerCase();
                    if (/\.(png|jpe?g|webp|gif|svg)$/i.test(lower)) kind = 'image';
                    else if (/\.(mp4|webm)$/i.test(lower)) kind = 'video';
                    else if (/\.pdf$/i.test(lower)) kind = 'pdf';

                    const safeTarget = resolveSafePath(workspaceRoot, filePathArg);
                    if (!safeTarget || !fs.existsSync(safeTarget)) {
                      result = { error: `File not found in workspace: ${filePathArg}` };
                    } else {
                      const rel = path.relative(workspaceRoot, safeTarget).replace(/\\/g, '/');
                      resolvedFilePath = rel;
                      if (kind === 'image' || kind === 'video' || kind === 'pdf') {
                        const qs = new URLSearchParams({ path: rel });
                        if (projectId) qs.set('projectId', projectId);
                        if (threadId) qs.set('threadId', threadId);
                        url = `/api/live/workspace-file?${qs.toString()}`;
                        result = { shown: true, title, kind, filePath: rel, url };
                      } else {
                        const slice = readWorkspaceFileSlice(
                          workspaceRoot,
                          { path: rel, start_line: startLine, end_line: endLine },
                          { prefixLineNumbers: false, maxLines: 250, maxChars: 24_000 }
                        );
                        if (slice.error) {
                          result = slice;
                        } else {
                          content = slice.content;
                          startLine = slice.startLine;
                          endLine = slice.endLine;
                          if (!language) language = inferCodeLanguage(rel);
                          result = { shown: true, title, kind, filePath: rel, startLine, endLine };
                        }
                      }
                    }
                  } else {
                    result = { shown: true, title, kind };
                  }

                  if (!result.error) {
                    sendClient({
                      type: 'LIVE_ARTIFACT',
                      artifact: {
                        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                        title,
                        kind,
                        ...(content !== undefined ? { content } : {}),
                        ...(url ? { url } : {}),
                        ...(resolvedFilePath ? { filePath: resolvedFilePath } : {}),
                        ...(startLine ? { startLine } : {}),
                        ...(endLine ? { endLine } : {}),
                        ...(language ? { language } : {}),
                        updatedAt: Date.now(),
                      },
                    });
                    summary = `Showing ${title}`;
                  } else {
                    summary = `Artifact error: ${result.error}`;
                  }
                } else if (fnName === 'dismiss_artifact') {
                  sendClient({ type: 'LIVE_ARTIFACT_DISMISS' });
                  result = { dismissed: true };
                  summary = 'Closed artifact stage';
                } else if (
                  fnName === 'generate_image' ||
                  fnName === 'generate_video' ||
                  fnName === 'edit_image' ||
                  fnName === 'split_image_layers' ||
                  fnName === 'remove_background' ||
                  fnName === 'vectorize_to_svg'
                ) {
                  const isVideo = fnName === 'generate_video';
                  const activeMedia = getLastThreadMedia(effectiveMediaKey) || sessionImageState;
                  const targetLayerIdx =
                    typeof fnArgs.target_layer_index === 'number'
                      ? fnArgs.target_layer_index
                      : undefined;
                  const targetLayer =
                    targetLayerIdx !== undefined && activeMedia?.layers
                      ? activeMedia.layers.find((l) => l.index === targetLayerIdx)
                      : undefined;

                  const rawPrompt = String(
                    fnArgs.prompt || fnArgs.instructions || fnArgs.subject || ''
                  ).trim();
                  const defaultTitles: Record<string, string> = {
                    generate_video: 'Generated Video',
                    edit_image: 'Edited Image',
                    split_image_layers: 'Split Image Layers',
                    remove_background: 'Transparent Cutout (PNG)',
                    vectorize_to_svg: 'Vector SVG',
                    generate_image: 'Generated Image',
                  };
                  const title = String(fnArgs.title || '').trim() || defaultTitles[fnName] || 'Live Media';

                  const explicitEditMode =
                    fnName === 'edit_image'
                      ? 'edit'
                      : fnName === 'split_image_layers'
                        ? 'split_layers'
                        : fnName === 'remove_background'
                          ? 'remove_bg'
                          : fnName === 'vectorize_to_svg'
                            ? 'vector_svg'
                            : fnArgs.edit_mode || 'auto';

                  if (
                    !rawPrompt &&
                    fnName !== 'split_image_layers' &&
                    fnName !== 'remove_background' &&
                    fnName !== 'vectorize_to_svg'
                  ) {
                    result = { ok: false, error: 'Missing required prompt' };
                    summary = `${fnName} failed: missing prompt`;
                  } else if (
                    (fnName === 'edit_image' ||
                      fnName === 'split_image_layers' ||
                      fnName === 'remove_background') &&
                    !fnArgs.input_image &&
                    !activeMedia?.localPath
                  ) {
                    result = { ok: false, error: 'No active image in this session to edit yet.' };
                    summary = `${fnName}: no active image`;
                  } else {
                    const inputRef =
                      typeof fnArgs.input_image === 'string' && fnArgs.input_image.trim()
                        ? fnArgs.input_image.trim()
                        : targetLayer?.localPath ||
                          (explicitEditMode !== 'new' ? activeMedia?.localPath : undefined);

                    const useComfy = !isVideo && fnArgs.engine === 'comfyui' && tools && explicitEditMode === 'new';
                    const mediaRes = useComfy
                      ? await tools.executeTool(
                          'comfyui',
                          {
                            action: 'generate',
                            prompt: rawPrompt,
                            ...(fnArgs.workflow ? { workflow: fnArgs.workflow } : {}),
                            ...(inputRef ? { input_image: inputRef } : {}),
                          },
                          toolCtx
                        )
                      : await executeGeminiMediaAction(
                          isVideo ? 'gemini_video' : 'gemini_image',
                          {
                            prompt: rawPrompt,
                            edit_mode: explicitEditMode,
                            ...(inputRef ? { input_image: inputRef } : {}),
                            ...(targetLayer ? {} : activeMedia?.interactionId && explicitEditMode === 'edit' ? { previous_interaction_id: activeMedia.interactionId } : {}),
                            ...(fnArgs.aspect_ratio ? { aspect_ratio: fnArgs.aspect_ratio } : {}),
                            ...(fnArgs.image_size ? { image_size: fnArgs.image_size } : {}),
                            ...(fnArgs.transparent_background !== undefined
                              ? { transparent_background: Boolean(fnArgs.transparent_background) }
                              : {}),
                            ...(fnArgs.layer_count ? { layer_count: Number(fnArgs.layer_count) } : {}),
                            ...(fnArgs.hex_color ? { hex_color: String(fnArgs.hex_color) } : {}),
                            search_grounding: explicitEditMode === 'new',
                          },
                          toolCtx,
                          minimalExec,
                          performance.now()
                        );

                    if (mediaRes.exitCode === 0) {
                      const parsed = parseMediaResultJson(mediaRes.stdout);
                      const show = fnArgs.show_artifact !== false && Boolean(parsed.apiUrl || parsed.svgContent);
                      if (parsed.localPath && parsed.apiUrl) {
                        sessionImageState = {
                          localPath: parsed.localPath,
                          apiUrl: parsed.apiUrl,
                          interactionId: parsed.interactionId,
                          layers: parsed.layers,
                          updatedAt: Date.now(),
                        };
                        setLastThreadMedia(effectiveMediaKey, sessionImageState);
                      }

                      if (show) {
                        const kind: 'video' | 'svg' | 'image' = isVideo
                          ? 'video'
                          : parsed.svgContent
                            ? 'svg'
                            : 'image';
                        sendClient({
                          type: 'LIVE_ARTIFACT',
                          artifact: {
                            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                            title,
                            kind,
                            ...(parsed.apiUrl ? { url: parsed.apiUrl } : {}),
                            ...(parsed.svgContent ? { content: parsed.svgContent, svgContent: parsed.svgContent } : {}),
                            ...(parsed.interactionId ? { interactionId: parsed.interactionId } : {}),
                            ...(parsed.layers ? { layers: parsed.layers } : {}),
                            updatedAt: Date.now(),
                          },
                        });
                      }
                      result = {
                        ok: true,
                        title,
                        mediaType: isVideo ? 'video' : parsed.svgContent ? 'svg' : 'image',
                        url: parsed.apiUrl || null,
                        interactionId: parsed.interactionId || null,
                        layerCount: parsed.layers?.length || 0,
                        shownInArtifactStage: show,
                      };
                      summary =
                        fnName === 'split_image_layers'
                          ? `Split into ${parsed.layers?.length || 0} layers`
                          : title;
                    } else {
                      const errText = mediaRes.stderr || mediaRes.stdout || `${fnName} failed`;
                      result = { ok: false, error: errText.slice(0, 800) };
                      summary = `${title} failed`;
                    }
                  }
                } else if (fnName === 'update_layer') {
                  const cmd = {
                    id: `lcmd-${Date.now()}`,
                    action: String(fnArgs.action || 'toggle_visibility'),
                    ...(fnArgs.layer_index !== undefined ? { layerIndex: Number(fnArgs.layer_index) } : {}),
                    ...(fnArgs.visible !== undefined ? { visible: Boolean(fnArgs.visible) } : {}),
                    ...(fnArgs.opacity !== undefined ? { opacity: Number(fnArgs.opacity) } : {}),
                    ...(fnArgs.dx !== undefined ? { dx: Number(fnArgs.dx) } : {}),
                    ...(fnArgs.dy !== undefined ? { dy: Number(fnArgs.dy) } : {}),
                    ...(fnArgs.scale !== undefined ? { scale: Number(fnArgs.scale) } : {}),
                    ...(fnArgs.target_index !== undefined ? { targetIndex: Number(fnArgs.target_index) } : {}),
                  };
                  sendClient({ type: 'LIVE_LAYER_COMMAND', command: cmd });
                  result = { ok: true, applied: cmd };
                  summary = `Layer: ${cmd.action}`;
                } else if (fnName === 'control_avatar_rig') {
                  const rig = {
                    id: `rig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    ...(typeof fnArgs.emotion === 'string' ? { emotion: fnArgs.emotion } : {}),
                    ...(typeof fnArgs.gesture === 'string' ? { gesture: fnArgs.gesture } : {}),
                    ...(fnArgs.head_yaw !== undefined ? { headYaw: Number(fnArgs.head_yaw) } : {}),
                    ...(fnArgs.head_pitch !== undefined ? { headPitch: Number(fnArgs.head_pitch) } : {}),
                    ...(fnArgs.head_roll !== undefined ? { headRoll: Number(fnArgs.head_roll) } : {}),
                    ...(fnArgs.eye_gaze_x !== undefined ? { eyeGazeX: Number(fnArgs.eye_gaze_x) } : {}),
                    ...(fnArgs.eye_gaze_y !== undefined ? { eyeGazeY: Number(fnArgs.eye_gaze_y) } : {}),
                    ...(fnArgs.shoulder_shift !== undefined ? { shoulderShift: Number(fnArgs.shoulder_shift) } : {}),
                    ...(fnArgs.hair_energy !== undefined ? { hairEnergy: Number(fnArgs.hair_energy) } : {}),
                    ...(typeof fnArgs.persona_gender === 'string'
                      ? { personaGender: fnArgs.persona_gender }
                      : {}),
                    ...(fnArgs.hold !== undefined ? { hold: Boolean(fnArgs.hold) } : {}),
                  };
                  sendClient({ type: 'LIVE_AVATAR_RIG', rig });
                  result = { ok: true, applied: rig };
                  summary = rig.gesture || rig.emotion || 'Avatar rig updated';
                } else if (fnName === 'write_workspace_file') {
                  const relPath = String(fnArgs.path || '').trim();
                  const content = typeof fnArgs.content === 'string' ? fnArgs.content : '';
                  const target = relPath ? resolveSafePath(workspaceRoot, relPath) : null;
                  if (!target) {
                    result = { ok: false, error: 'Invalid or unsafe workspace path' };
                    summary = 'Write blocked (unsafe path)';
                  } else {
                    fs.mkdirSync(path.dirname(target), { recursive: true });
                    fs.writeFileSync(target, content, 'utf-8');
                    const normRel = path.relative(workspaceRoot, target).replace(/\\/g, '/');
                    const ext = path.extname(normRel).toLowerCase();
                    const kind: 'code' | 'markdown' | 'html' =
                      ext === '.md' ? 'markdown' : ext === '.html' || ext === '.htm' ? 'html' : 'code';
                    if (fnArgs.show_artifact !== false) {
                      sendClient({
                        type: 'LIVE_ARTIFACT',
                        artifact: {
                          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                          title: String(fnArgs.title || path.basename(normRel)),
                          kind,
                          content: content.slice(0, 24_000),
                          filePath: normRel,
                          language: inferCodeLanguage(normRel),
                          updatedAt: Date.now(),
                        },
                      });
                    }
                    result = { ok: true, filePath: normRel, bytes: Buffer.byteLength(content, 'utf-8') };
                    summary = `Saved ${normRel}`;
                  }
                } else if (fnName === 'read_harness') {
                  if (!harness) {
                    result = { error: 'Harness2Manager unavailable' };
                    summary = 'Harness unavailable';
                  } else {
                    const compReq = String(fnArgs.component || 'all').toLowerCase();
                    const comps = harness.listHarnessComponents(workspaceRoot);
                    const plugins = harness.listPlugins(workspaceRoot);
                    let mdOutput = '';
                    if (compReq === 'plugins') {
                      mdOutput = `# Harness Plugins\n\n` + plugins.map((p) => `- **${p.name}** (${p.status}, slot=${p.slot}): ${p.description}${p.directive ? `\n  Directive: ${p.directive}` : ''}`).join('\n');
                    } else if (compReq === 'all') {
                      mdOutput = comps
                        .map((c) => `## ${c.name}\n${c.kind === 'directory' ? (c.entries || []).map((e) => `- ${e}`).join('\n') : c.content}`)
                        .join('\n\n---\n\n');
                      if (plugins.length > 0) {
                        mdOutput += `\n\n---\n\n## Plugins\n` + plugins.map((p) => `- **${p.name}** (${p.status}): ${p.description}`).join('\n');
                      }
                    } else {
                      const match = comps.find((c) => c.id === compReq);
                      mdOutput = match
                        ? `# ${match.name}\n\n${match.content || (match.entries || []).join('\n')}`
                        : `Unknown Harness component "${compReq}". Valid: all, system, guardrails, memory, experience, tools, subagents, skills, scripts, plugins.`;
                    }
                    if (fnArgs.show_artifact === true) {
                      sendClient({
                        type: 'LIVE_ARTIFACT',
                        artifact: {
                          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                          title: `Harness: ${compReq}`,
                          kind: 'markdown',
                          content: mdOutput.slice(0, 24_000),
                          updatedAt: Date.now(),
                        },
                      });
                    }
                    result = { component: compReq, content: mdOutput.slice(0, 12_000) };
                    summary = `Read Harness (${compReq})`;
                  }
                } else if (fnName === 'update_harness') {
                  const targetName = String(fnArgs.component || '').toLowerCase() === 'experience' ? 'EXPERIENCE.md' : 'memory.md';
                  const entry = String(fnArgs.entry || '').trim();
                  if (!entry) {
                    result = { ok: false, error: 'Missing required entry text' };
                    summary = 'Harness update missing entry';
                  } else {
                    const harnessDir = harness
                      ? harness.ensureWorkspaceHarness(workspaceRoot)
                      : path.join(workspaceRoot, '.localgravity', 'harness');
                    fs.mkdirSync(harnessDir, { recursive: true });
                    const targetPath = path.join(harnessDir, targetName);
                    const dateStr = new Date().toISOString().slice(0, 10);
                    fs.appendFileSync(targetPath, `\n- **[Live ${dateStr}]**: ${entry}\n`, 'utf-8');
                    result = { ok: true, file: `.localgravity/harness/${targetName}`, entry };
                    summary = `Updated Harness ${targetName}`;
                  }
                } else if (fnName === 'list_skills') {
                  const list = skills ? skills.listSkills() : [];
                  result = {
                    count: list.length,
                    skills: list.map((s) => ({ name: s.name, description: s.description, rootType: s.rootType })),
                  };
                  summary = `Listed ${list.length} skills`;
                } else if (fnName === 'read_skill') {
                  const name = String(fnArgs.name || '').trim();
                  const skill = skills?.readSkill(name);
                  if (!skill) {
                    result = { ok: false, error: `Skill "${name}" not found` };
                    summary = `Skill not found: ${name}`;
                  } else {
                    if (fnArgs.show_artifact === true) {
                      sendClient({
                        type: 'LIVE_ARTIFACT',
                        artifact: {
                          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                          title: `Skill: ${skill.name}`,
                          kind: 'markdown',
                          content: skill.content.slice(0, 24_000),
                          updatedAt: Date.now(),
                        },
                      });
                    }
                    result = { ok: true, name: skill.name, path: skill.path, content: skill.content.slice(0, 14_000) };
                    summary = `Read skill ${skill.name}`;
                  }
                } else if (fnName === 'run_localgravity_tool') {
                  const toolName = String(fnArgs.tool_name || '').trim();
                  let parsedArgs: Record<string, any> = {};
                  if (typeof fnArgs.arguments_json === 'string' && fnArgs.arguments_json.trim()) {
                    try {
                      parsedArgs = JSON.parse(fnArgs.arguments_json);
                    } catch {
                      parsedArgs = {};
                    }
                  }
                  const serverNameArg = typeof fnArgs.server_name === 'string' ? fnArgs.server_name.trim() : '';

                  if ((serverNameArg || toolName.startsWith('mcp__')) && mcp) {
                    let srv = serverNameArg;
                    let rawTool = toolName;
                    if (!srv && toolName.startsWith('mcp__')) {
                      const parts = toolName.slice(5).split('__');
                      srv = parts[0] || '';
                      rawTool = parts.slice(1).join('__') || toolName;
                    }
                    const mcpRes = await mcp.callMcpTool(srv, rawTool, parsedArgs, 45_000);
                    const found = extractMcpMediaUrl(mcpRes.outputText || '');
                    if (found) {
                      sendClient({
                        type: 'LIVE_ARTIFACT',
                        artifact: {
                          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                          title: `${srv}: ${rawTool}`,
                          kind: found.isVideo ? 'video' : 'image',
                          url: found.url,
                          updatedAt: Date.now(),
                        },
                      });
                    }
                    result = {
                      ok: !mcpRes.isError,
                      server: srv,
                      tool: rawTool,
                      output: (mcpRes.outputText || '').slice(0, 10_000),
                    };
                    summary = `MCP ${srv}:${rawTool}`;
                  } else if (tools) {
                    const toolRes = await tools.executeTool(toolName, parsedArgs, toolCtx);
                    const combinedOut = `${toolRes.stdout || ''}\n${toolRes.stderr || ''}`.trim();
                    const found = extractMcpMediaUrl(combinedOut);
                    if (found) {
                      sendClient({
                        type: 'LIVE_ARTIFACT',
                        artifact: {
                          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                          title: `Tool: ${toolName}`,
                          kind: found.isVideo ? 'video' : 'image',
                          url: found.url,
                          updatedAt: Date.now(),
                        },
                      });
                    } else if (toolRes.screenshotBase64) {
                      sendClient({
                        type: 'LIVE_ARTIFACT',
                        artifact: {
                          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                          title: 'Live Screen Capture',
                          kind: 'image',
                          url: `data:image/png;base64,${toolRes.screenshotBase64}`,
                          updatedAt: Date.now(),
                        },
                      });
                    }
                    result = {
                      ok: toolRes.exitCode === 0,
                      exitCode: toolRes.exitCode,
                      stdout: (toolRes.stdout || '').slice(0, 10_000),
                      ...(toolRes.stderr ? { stderr: toolRes.stderr.slice(0, 2000) } : {}),
                    };
                    summary = `Ran ${toolName}`;
                  } else {
                    result = { ok: false, error: 'Tool executor unavailable' };
                    summary = `${toolName} unavailable`;
                  }
                } else {
                  result = { error: `Unknown Live tool: ${fnName}` };
                  summary = `Unknown tool: ${fnName}`;
                }
              } catch (err: any) {
                console.error(`[GeminiLive] Tool ${fnName} threw:`, err);
                result = { ok: false, error: err?.message || String(err) };
                summary = `${fnName} error`;
              }

              console.log(
                `[GeminiLive] Tool ${fnName} finished in ${Date.now() - callStartedAt}ms (${summary})`
              );

              sendClient({
                type: 'LIVE_TOOL_EVENT',
                name: fnName,
                args: fnArgs,
                status: 'done',
                summary,
              });

              if (!clientClosed && ws.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    toolResponse: {
                      functionResponses: [
                        {
                          id: fc.id,
                          name: fnName,
                          response: { result },
                        },
                      ],
                    },
                  })
                );
              }
            })();
          }
        }
      });

      ws.on('error', (err: any) => {
        if (clientClosed) return;
        const msg = err?.message || 'Gemini Live WebSocket error';
        console.error(`[GeminiLive] Upstream WS error (model=${targetModel}): ${msg}`);
        if (tryFallbackIfEligible(msg)) return;
        sendClient({ type: 'LIVE_ERROR', error: msg });
      });

      ws.on('close', (code, reasonBuf) => {
        if (upstreamWs !== ws) return;
        const reason = reasonBuf ? reasonBuf.toString('utf-8') : '';
        console.log(`[GeminiLive] Upstream WS closed (model=${targetModel}, code=${code}, reason=${reason || 'none'})`);
        if (!clientClosed && tryFallbackIfEligible(reason || `Closed (${code})`)) {
          return;
        }
        if (!clientClosed) {
          if (code !== 1000 && reason) {
            sendClient({ type: 'LIVE_ERROR', error: `Gemini Live disconnected (${code}): ${reason}` });
          } else {
            sendClient({ type: 'LIVE_CLOSED', code, reason });
          }
        }
      });
    };

    connectUpstream(requestedModel);

    clientSocket.on('message', (raw: Buffer | string) => {
      let msg: any;
      try {
        msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf-8'));
      } catch {
        return;
      }

      if (!upstreamWs || upstreamWs.readyState !== WebSocket.OPEN) return;

      if (msg.type === 'AUDIO_CHUNK' && typeof msg.data === 'string' && msg.data.length > 0) {
        upstreamWs.send(
          JSON.stringify({
            realtimeInput: {
              audio: {
                mimeType: msg.mimeType || 'audio/pcm;rate=16000',
                data: msg.data,
              },
            },
          })
        );
      } else if (msg.type === 'AUDIO_STREAM_END') {
        upstreamWs.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
      } else if (msg.type === 'VIDEO_FRAME' && typeof msg.data === 'string') {
        upstreamWs.send(
          JSON.stringify({
            realtimeInput: {
              video: {
                mimeType: msg.mimeType || 'image/jpeg',
                data: msg.data,
              },
            },
          })
        );
      } else if (msg.type === 'TEXT_TURN' && typeof msg.text === 'string' && msg.text.trim()) {
        upstreamWs.send(
          JSON.stringify({
            clientContent: {
              turns: [{ role: 'user', parts: [{ text: msg.text.trim() }] }],
              turnComplete: true,
            },
          })
        );
      }
    });

    clientSocket.on('close', () => {
      clientClosed = true;
      if (upstreamWs) {
        try {
          upstreamWs.close();
        } catch {}
        upstreamWs = null;
      }
    });

    clientSocket.on('error', () => {
      clientClosed = true;
    });
  });

  app.post('/api/audio/transcribe', async (request, reply) => {
    const body = (request.body || {}) as {
      audioBase64?: string;
      mimeType?: string;
      provider?: 'auto' | 'google' | 'whisper' | 'browser';
      whisperUrl?: string;
      whisperModel?: string;
      sourceText?: string;
      mode?: 'smart' | 'verbatim';
    };

    const audioBase64 = String(body.audioBase64 || '').trim();
    if (!audioBase64) {
      return reply.code(400).send({ ok: false, error: 'Missing audioBase64 payload' });
    }

    const mimeType = String(body.mimeType || 'audio/webm');
    const provider = body.provider || 'auto';
    const whisperUrl = String(
      body.whisperUrl || process.env.LOCAL_WHISPER_URL || ''
    ).trim();
    const whisperModel = String(body.whisperModel || 'whisper-1').trim();
    const hasGoogleKey = Boolean(
      (
        readBrainProviderConfig().googleApiKey ||
        process.env.GEMINI_API_KEY ||
        process.env.GOOGLE_API_KEY ||
        ''
      ).trim()
    );

    if (provider === 'browser') {
      return {
        ok: false,
        fallbackToBrowser: true,
        error: 'Browser Web Speech selected',
      };
    }

    if (provider === 'google') {
      try {
        const res = await transcribeAudioWithGoogle({
          audioBase64,
          mimeType,
          mode: body.mode || 'smart',
          sourceText: body.sourceText,
        });
        return {
          ok: true,
          text: res.text,
          providerUsed: 'google',
          modelUsed: res.modelUsed,
        };
      } catch (err: any) {
        return {
          ok: false,
          fallbackToBrowser: true,
          error: err?.message || 'Google transcription failed',
        };
      }
    }

    if (provider === 'whisper') {
      const targetUrl = whisperUrl || 'http://127.0.0.1:8178';
      try {
        const res = await transcribeWithWhisper({
          audioBase64,
          mimeType,
          whisperUrl: targetUrl,
          whisperModel,
        });
        return {
          ok: true,
          text: res.text,
          providerUsed: 'whisper',
          modelUsed: res.modelUsed,
        };
      } catch (err: any) {
        return {
          ok: false,
          fallbackToBrowser: true,
          error: err?.message || 'Local Whisper transcription failed',
        };
      }
    }

    // provider === 'auto'
    let lastError = '';
    if (hasGoogleKey) {
      try {
        const res = await transcribeAudioWithGoogle({
          audioBase64,
          mimeType,
          mode: body.mode || 'smart',
          sourceText: body.sourceText,
        });
        return {
          ok: true,
          text: res.text,
          providerUsed: 'google',
          modelUsed: res.modelUsed,
        };
      } catch (err: any) {
        lastError = err?.message || 'Google transcribe unavailable';
      }
    }

    if (whisperUrl) {
      try {
        const res = await transcribeWithWhisper({
          audioBase64,
          mimeType,
          whisperUrl,
          whisperModel,
        });
        return {
          ok: true,
          text: res.text,
          providerUsed: 'whisper',
          modelUsed: res.modelUsed,
        };
      } catch (err: any) {
        lastError = err?.message || 'Whisper unavailable';
      }
    }

    try {
      const localText = await LocalVoiceWorker.getInstance(repoRoot).transcribeAudioFileBase64(
        audioBase64,
        mimeType
      );
      if (localText) {
        return {
          ok: true,
          text: localText,
          providerUsed: 'local-faster-whisper',
          modelUsed: 'faster-whisper-base.en',
        };
      }
    } catch (err: any) {
      lastError = err?.message || lastError || 'Local faster-whisper unavailable';
    }

    return {
      ok: false,
      fallbackToBrowser: true,
      error: lastError || 'No server transcription engine configured',
    };
  });

  app.post('/api/live/sync-transcript', async (request, reply) => {
    const body = (request.body || {}) as {
      threadId?: string;
      entries?: Array<{ role: 'user' | 'assistant'; text: string }>;
    };

    const threadId = String(body.threadId || '').trim();
    if (!threadId) {
      return reply.code(400).send({ ok: false, error: 'Missing threadId' });
    }

    const thread = db.getThread(threadId);
    if (!thread) {
      return reply.code(404).send({ ok: false, error: 'Thread not found' });
    }

    const entries = Array.isArray(body.entries)
      ? body.entries.filter((e) => e && typeof e.text === 'string' && e.text.trim())
      : [];

    let savedCount = 0;
    for (const entry of entries) {
      db.createMessage({
        thread_id: threadId,
        role: entry.role === 'user' ? 'user' : 'assistant',
        content: entry.text.trim(),
      });
      savedCount++;
    }

    const messages = db.listMessages(threadId);
    broadcastSync({
      type: 'THREAD_MESSAGES_SYNC',
      payload: { threadId, messages },
    });

    return { ok: true, savedCount, messages };
  });

  app.get('/api/live/workspace-file', async (request, reply) => {
    const query = (request.query || {}) as {
      path?: string;
      projectId?: string;
      threadId?: string;
    };
    const relPath = String(query.path || '').trim();
    if (!relPath) {
      return reply.code(400).send({ ok: false, error: 'Missing path parameter' });
    }

    const { root: workspaceRoot } = resolveWorkspaceRoot(
      db,
      repoRoot,
      query.projectId?.trim() || undefined,
      query.threadId?.trim() || undefined
    );
    const target = resolveSafePath(workspaceRoot, relPath);
    if (!target) {
      return reply.code(403).send({ ok: false, error: 'Path escapes workspace boundary' });
    }
    if (!fs.existsSync(target)) {
      return reply.code(404).send({ ok: false, error: 'File not found' });
    }
    const stat = fs.statSync(target);
    if (!stat.isFile()) {
      return reply.code(400).send({ ok: false, error: 'Target is not a file' });
    }
    if (stat.size > 25 * 1024 * 1024) {
      return reply.code(413).send({ ok: false, error: 'File exceeds 25 MB limit' });
    }

    const mime = inferLiveMimeType(target);
    reply.header('Cache-Control', 'no-store');
    return reply.type(mime).send(fs.readFileSync(target));
  });

  app.post('/api/live/image-edit', async (request, reply) => {
    const body = (request.body || {}) as {
      action?: 'edit' | 'remove_bg' | 'split_layers' | 'vector_svg' | 'upscale' | 'save_canvas';
      prompt?: string;
      imageUrl?: string;
      imageBase64?: string;
      maskBase64?: string;
      interactionId?: string;
      threadId?: string;
      projectId?: string;
      aspectRatio?: string;
      imageSize?: string;
      hexColor?: string;
      layerCount?: number;
      transparentBackground?: boolean;
    };

    const action = body.action || 'edit';
    const threadKey = String(body.threadId || 'live-editor').trim() || 'live-editor';

    if (action === 'save_canvas') {
      const b64 = String(body.imageBase64 || '').replace(/^data:image\/[a-zA-Z+]+;base64,/, '').trim();
      if (!b64) {
        return reply.code(400).send({ ok: false, error: 'Missing imageBase64 payload' });
      }
      const { mcpOutputsDir } = getPathsConfig();
      fs.mkdirSync(mcpOutputsDir, { recursive: true });
      const fileName = `live-edit-${Date.now()}.png`;
      const localPath = path.join(mcpOutputsDir, fileName);
      fs.writeFileSync(localPath, Buffer.from(b64, 'base64'));
      const apiUrl = `/api/mcp-outputs/${fileName}`;
      setLastThreadMedia(threadKey, {
        localPath,
        apiUrl,
        interactionId: body.interactionId,
        updatedAt: Date.now(),
      });
      return { ok: true, apiUrl, localPath };
    }

    const { root: workspaceRoot } = resolveWorkspaceRoot(
      db,
      repoRoot,
      body.projectId?.trim() || undefined,
      body.threadId?.trim() || undefined
    );
    const minimalExec = buildMinimalExec({ db, mcp, skills, tools });
    const toolCtx: ToolExecutionContext = {
      threadId: threadKey,
      messageId: `live-edit-${Date.now()}`,
      workspaceRoot,
    };

    const mediaRes = await executeGeminiMediaAction(
      'gemini_image',
      {
        prompt: String(body.prompt || '').trim(),
        edit_mode: action,
        ...(body.imageUrl ? { input_image: body.imageUrl } : {}),
        ...(body.imageBase64 ? { input_image_base64: body.imageBase64 } : {}),
        ...(body.maskBase64 ? { mask_base64: body.maskBase64 } : {}),
        ...(body.interactionId ? { previous_interaction_id: body.interactionId } : {}),
        ...(body.aspectRatio ? { aspect_ratio: body.aspectRatio } : {}),
        ...(body.imageSize ? { image_size: body.imageSize } : {}),
        ...(body.hexColor ? { hex_color: body.hexColor } : {}),
        ...(body.layerCount ? { layer_count: body.layerCount } : {}),
        ...(body.transparentBackground !== undefined
          ? { transparent_background: Boolean(body.transparentBackground) }
          : {}),
      },
      toolCtx,
      minimalExec,
      performance.now()
    );

    if (mediaRes.exitCode !== 0) {
      return reply.code(500).send({
        ok: false,
        error: mediaRes.stderr || mediaRes.stdout || 'Nano Banana 3 edit failed',
      });
    }

    const parsed = parseMediaResultJson(mediaRes.stdout);
    return {
      ok: true,
      apiUrl: parsed.apiUrl,
      localPath: parsed.localPath,
      interactionId: parsed.interactionId,
      layers: parsed.layers,
      svgContent: parsed.svgContent,
      modelUsed: parsed.model || 'gemini-nano-banana-3',
    };
  });
}
