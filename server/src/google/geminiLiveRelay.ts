import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import fs from 'node:fs';
import path from 'node:path';
import type { LocalGravityDB } from '../db/database.js';
import { transcribeAudioWithGoogle } from './googleAiEngine.js';
import { readBrainProviderConfig } from '../tools/handlers/comfyui/geminiMedia.js';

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

function toolReadWorkspaceFile(
  workspaceRoot: string,
  args: { path?: string; start_line?: number; end_line?: number }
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
  const start = Math.max(1, Number(args.start_line) || 1);
  const end = Math.min(lines.length, Math.max(start, Number(args.end_line) || start + 140), start + 199);
  const slice = lines.slice(start - 1, end).map((line, i) => `L${start + i}: ${line}`);
  let content = slice.join('\n');
  if (content.length > 10_000) {
    content = content.slice(0, 10_000) + '\n... [truncated]';
  }
  return {
    path: path.relative(workspaceRoot, target).replace(/\\/g, '/'),
    totalLines: lines.length,
    startLine: start,
    endLine: end,
    content,
  };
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

function buildLiveSystemInstruction(params: {
  mode: LiveMode;
  projectName: string;
  workspaceDigest: string;
  recentThreadText: string;
}): string {
  const { mode, projectName, workspaceDigest, recentThreadText } = params;

  const coreVoiceRules =
    mode === 'grill_me'
      ? [
          `You are LocalGravity's Voice Architect running in /grill-me Brainstorm & Refactor mode for project "${projectName}".`,
          'Your goal is to brainstorm features, stress-test architecture, and uncover high-leverage refactors directly grounded in the real codebase.',
          'How to talk:',
          '- Speak like a sharp senior staff engineer pairing live: energetic, concise, conversational (1 to 3 short sentences per turn). NEVER read long bullet lists or raw code syntax aloud.',
          '- Probe before assuming: ask ONE focused question or present ONE crisp Option A vs Option B trade-off at a time so the user can think out loud or interrupt easily.',
          '- Use your read-only codebase tools (`search_workspace_code`, `read_workspace_file`, `list_workspace_files`) to inspect actual files before commenting on existing architecture, then summarize findings in plain spoken English (e.g., "I checked PromptBar.tsx and noticed dictation and model selection are tightly coupled — want to split those first?").',
          '- Help converge toward concrete actionable decisions the user can send to /plan when done.',
        ].join('\n')
      : [
          `You are LocalGravity's live voice assistant for project "${projectName}".`,
          'Keep spoken replies natural, concise (1 to 3 sentences when possible), and direct so the user can converse and interrupt naturally.',
          'You have read-only workspace inspection tools and Google Search when needed.',
        ].join('\n');

  const sections = [coreVoiceRules];
  if (workspaceDigest) {
    sections.push(`Active Workspace Snapshot:\n${workspaceDigest}`);
  }
  if (recentThreadText) {
    sections.push(`Recent Thread Context:\n${recentThreadText}`);
  }
  return sections.join('\n\n');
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

export function registerGeminiLiveRoutes(deps: {
  app: FastifyInstance;
  db: LocalGravityDB;
  broadcastSync: (event: Record<string, any>) => void;
  repoRoot: string;
}): void {
  const { app, db, broadcastSync, repoRoot } = deps;

  app.get('/ws/gemini-live', { websocket: true }, (clientSocket, req) => {
    const query = (req.query || {}) as Record<string, string | undefined>;
    const requestedModel = (query.model || 'gemini-4-live').trim() || 'gemini-4-live';
    const voice = (query.voice || 'Aoede').trim() || 'Aoede';
    const mode: LiveMode = query.mode === 'general' ? 'general' : 'grill_me';
    const threadId = query.threadId?.trim() || undefined;
    const projectId = query.projectId?.trim() || undefined;
    const enableGoogleSearch = query.googleSearch !== '0';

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
    const systemInstructionText = buildLiveSystemInstruction({
      mode,
      projectName,
      workspaceDigest,
      recentThreadText,
    });

    let upstreamWs: WebSocket | null = null;
    let clientClosed = false;
    let setupCompleted = false;
    let currentModel = requestedModel;
    let didFallback = false;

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
        if (!clientClosed && !setupCompleted && !didFallback && targetModel === 'gemini-4-live') {
          didFallback = true;
          sendClient({
            type: 'LIVE_FALLBACK',
            from: 'gemini-4-live',
            to: 'gemini-3.8-live',
            reason,
          });
          connectUpstream('gemini-3.8-live');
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
          const functionResponses: any[] = [];
          for (const fc of functionCalls) {
            const fnName = String(fc?.name || '');
            const fnArgs = (fc?.args || {}) as Record<string, any>;
            sendClient({
              type: 'LIVE_TOOL_EVENT',
              name: fnName,
              args: fnArgs,
              status: 'running',
            });

            let result: Record<string, any>;
            if (fnName === 'list_workspace_files') {
              result = toolListWorkspaceFiles(workspaceRoot, fnArgs);
            } else if (fnName === 'read_workspace_file') {
              result = toolReadWorkspaceFile(workspaceRoot, fnArgs);
            } else if (fnName === 'search_workspace_code') {
              result = toolSearchWorkspaceCode(workspaceRoot, fnArgs);
            } else {
              result = { error: `Unknown workspace tool: ${fnName}` };
            }

            const summary =
              fnName === 'read_workspace_file'
                ? `Read ${fnArgs.path || 'file'}`
                : fnName === 'search_workspace_code'
                  ? `Searched "${fnArgs.query || ''}" (${result.matchCount ?? 0} hits)`
                  : `Listed ${fnArgs.directory || '.'} (${result.count ?? 0} items)`;

            sendClient({
              type: 'LIVE_TOOL_EVENT',
              name: fnName,
              args: fnArgs,
              status: 'done',
              summary,
            });

            functionResponses.push({
              id: fc.id,
              name: fnName,
              response: { result },
            });
          }

          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
          }
        }
      });

      ws.on('error', (err: any) => {
        if (clientClosed) return;
        const msg = err?.message || 'Gemini Live WebSocket error';
        if (tryFallbackIfEligible(msg)) return;
        sendClient({ type: 'LIVE_ERROR', error: msg });
      });

      ws.on('close', (code, reasonBuf) => {
        if (upstreamWs !== ws) return;
        const reason = reasonBuf ? reasonBuf.toString('utf-8') : '';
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
}
