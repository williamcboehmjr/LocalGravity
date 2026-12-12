import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import type { LocalGravityDB } from '../db/database.js';
import { getPathsConfig } from '../core/pathsConfig.js';
import { LlamaMoESidecar } from '../tabby/llamaSidecar.js';
import {
  ensureOllamaServerRunning,
  listOllamaModels,
  prewarmOllamaModel,
  unloadOllamaModel,
} from '../tools/handlers/comfyui/ollamaClient.js';
import { LocalVoiceWorker } from './localVoiceWorker.js';
import { LocalLiveRamWarmer } from './localLiveRamWarmer.js';
import {
  buildSeniorDevVoicePersona,
  resolvePersonaGender,
  type PersonaGender,
} from './seniorDevPersonas.js';

type LiveMode = 'grill_me' | 'general';

const VOICE_MAP: Record<string, string> = {
  bella: 'af_bella',
  heart: 'af_heart',
  sky: 'af_sky',
  nicole: 'af_nicole',
  adam: 'am_adam',
  michael: 'am_michael',
  george: 'bm_george',
  // Graceful fallback if client still holds a Gemini voice name in localStorage
  aoede: 'af_bella',
  kore: 'af_heart',
  zephyr: 'af_sky',
  puck: 'am_adam',
  charon: 'bm_george',
  fenrir: 'am_michael',
};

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

function resolveVoiceId(voiceName: string): string {
  const key = voiceName.trim().toLowerCase();
  if (VOICE_MAP[key]) return VOICE_MAP[key];
  if (/^[ab][fm]_[a-z]+$/i.test(key)) return key;
  return 'af_bella';
}

function resolveWorkspaceDigest(
  db: LocalGravityDB,
  repoRoot: string,
  projectId?: string,
  threadId?: string
): { projectName: string; digest: string } {
  let project = projectId ? db.getProject(projectId) : undefined;
  if (!project && threadId) {
    const t = db.getThread(threadId);
    if (t?.project_id) project = db.getProject(t.project_id);
  }
  if (!project) {
    project = db.listProjects().find((p) => p.root_path && fs.existsSync(p.root_path));
  }
  const root = path.resolve(project?.root_path || repoRoot);
  const projectName = project?.name || path.basename(root) || 'Workspace';

  const files: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length > 0 && files.length < 40) {
    const cur = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= 40) break;
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name) && cur.depth < 2) {
          queue.push({ dir: path.join(cur.dir, entry.name), depth: cur.depth + 1 });
        }
      } else if (entry.isFile()) {
        files.push(path.relative(root, path.join(cur.dir, entry.name)).replace(/\\/g, '/'));
      }
    }
  }

  return {
    projectName,
    digest: `Project: ${projectName} (${root})\nKey files:\n${files.join('\n')}`.slice(0, 2000),
  };
}

function buildRecentThreadSummary(db: LocalGravityDB, threadId?: string): string {
  if (!threadId) return '';
  try {
    const msgs = db.listMessages(threadId).slice(-6);
    if (msgs.length === 0) return '';
    return msgs
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.content || '').slice(0, 260)}`)
      .join('\n');
  } catch {
    return '';
  }
}

function buildLocalLiveSystemPrompt(params: {
  mode: LiveMode;
  gender: PersonaGender;
  projectName: string;
  digest: string;
  recentThread: string;
}): string {
  const personaBlock = buildSeniorDevVoicePersona(params.gender);
  const modePrompt =
    params.mode === 'grill_me'
      ? `You are in LIVE /grill-me ARCHITECT MODE for "${params.projectName}". Challenge vague ideas, ask sharp follow-up questions one at a time, take charge of the conversation, and push the design toward concrete engineering choices.`
      : `You are in LIVE VOICE MODE for "${params.projectName}". Drive the conversation decisively and help the user brainstorm, debug, or review ideas.`;

  return [
    personaBlock,
    modePrompt,
    'Voice Output Rules (CRITICAL):',
    '- Your responses are direct and spoken aloud via TTS.',
    '- Use practical, unpoetic language in 1 to 3 crisp conversational sentences per turn.',
    '- NEVER output markdown formatting, bullet lists, code blocks, backticks, emojis, or asterisk stage directions.',
    `Workspace context:\n${params.digest}`,
    params.recentThread ? `Recent thread context:\n${params.recentThread}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\*[^*]{1,80}\*/g, ' ')
    .replace(/[`*_#>~]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function computePcm16Rms(pcmBuf: Buffer): number {
  const sampleCount = Math.floor(pcmBuf.length / 2);
  if (sampleCount <= 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < sampleCount; i++) {
    const sample = pcmBuf.readInt16LE(i * 2) / 32768;
    sumSq += sample * sample;
  }
  return Math.sqrt(sumSq / sampleCount);
}

function popCompleteSentence(buffer: string): { sentence: string; remainder: string } | null {
  const match = /^([\s\S]+?(?:[.!?]+(?:\s+|$)|\n+))([\s\S]*)$/.exec(buffer);
  if (!match) return null;
  const candidate = match[1].trim();
  if (candidate.length < 18 && !/\n/.test(match[1])) {
    return null;
  }
  return { sentence: candidate, remainder: match[2] };
}

export function registerLocalLiveRoutes(deps: {
  app: FastifyInstance;
  db: LocalGravityDB;
  repoRoot: string;
}): void {
  const { app, db, repoRoot } = deps;
  LocalLiveRamWarmer.getInstance().scheduleBackgroundWarmup(repoRoot);

  app.get('/ws/local-live', { websocket: true }, (clientSocket, req) => {
    const query = (req.query || {}) as Record<string, string | undefined>;
    const requestedModel = (query.model || 'qwen2.5:14b').trim() || 'qwen2.5:14b';
    const voiceName = (query.voice || 'Bella').trim() || 'Bella';
    const kokoroVoice = resolveVoiceId(voiceName);
    const gender: PersonaGender = resolvePersonaGender(query.gender, voiceName);
    const mode: LiveMode = query.mode === 'general' ? 'general' : 'grill_me';
    const threadId = query.threadId?.trim() || undefined;
    const projectId = query.projectId?.trim() || undefined;

    console.log(
      `[LocalLive] Client connecting (model=${requestedModel}, voice=${voiceName}->${kokoroVoice}, gender=${gender}, mode=${mode}, threadId=${threadId || 'none'})`
    );

    const sendClient = (payload: Record<string, any>) => {
      if (clientSocket.readyState === 1) {
        try {
          clientSocket.send(JSON.stringify(payload));
        } catch {}
      }
    };

    let clientClosed = false;
    let sessionReady = false;
    let activeModel = requestedModel;
    let activeTurnAbort: AbortController | null = null;
    let turnQueue: Promise<void> = Promise.resolve();

    const { projectName, digest } = resolveWorkspaceDigest(db, repoRoot, projectId, threadId);
    const recentThread = buildRecentThreadSummary(db, threadId);
    const systemPrompt = buildLocalLiveSystemPrompt({
      mode,
      gender,
      projectName,
      digest,
      recentThread,
    });
    const history: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: systemPrompt },
    ];

    // Simple RMS Voice Activity Detection state for 16kHz PCM16 audio chunks
    const preRollChunks: Buffer[] = [];
    let speechChunks: Buffer[] = [];
    let inSpeech = false;
    let totalSpeechBytes = 0;
    let silenceMs = 0;
    let consecutiveBargeInChunks = 0;

    const resetVad = () => {
      preRollChunks.length = 0;
      speechChunks = [];
      inSpeech = false;
      totalSpeechBytes = 0;
      silenceMs = 0;
      consecutiveBargeInChunks = 0;
    };

    const abortActiveTurn = (notifyClient: boolean) => {
      if (activeTurnAbort) {
        activeTurnAbort.abort();
        activeTurnAbort = null;
      }
      if (notifyClient) {
        sendClient({ type: 'LIVE_INTERRUPTED' });
      }
    };

    const runAssistantTurn = (userText: string) => {
      const cleanUser = userText.trim();
      if (!cleanUser || clientClosed || !sessionReady) return;

      abortActiveTurn(false);
      const controller = new AbortController();
      activeTurnAbort = controller;

      turnQueue = turnQueue
        .catch(() => {})
        .then(async () => {
          if (controller.signal.aborted || clientClosed) return;

          history.push({ role: 'user', content: cleanUser });
          // Keep bounded conversational window inside 8K context
          while (history.length > 21) {
            history.splice(1, 2);
          }

          sendClient({ type: 'LIVE_THOUGHT' });

          const ollamaUrl = getPathsConfig(repoRoot).ollamaUrl;
          const worker = LocalVoiceWorker.getInstance(repoRoot);
          let assistantFull = '';
          let sentenceBuffer = '';
          let ttsQueue: Promise<void> = Promise.resolve();

          const enqueueSentenceTts = (sentenceText: string) => {
            const spoken = cleanTextForSpeech(sentenceText);
            if (!spoken || controller.signal.aborted || clientClosed) return;

            ttsQueue = ttsQueue
              .catch(() => {})
              .then(async () => {
                if (controller.signal.aborted || clientClosed) return;
                const { pcm16Base64, sampleRate } = await worker.synthesizePcm16(
                  spoken,
                  kokoroVoice,
                  1.05
                );
                if (controller.signal.aborted || clientClosed || !pcm16Base64) return;
                const pcmBuf = Buffer.from(pcm16Base64, 'base64');
                const MAX_PCM_CHUNK_BYTES = 48000;
                for (let offset = 0; offset < pcmBuf.length; offset += MAX_PCM_CHUNK_BYTES) {
                  if (controller.signal.aborted || clientClosed) return;
                  const slice = pcmBuf.subarray(offset, Math.min(pcmBuf.length, offset + MAX_PCM_CHUNK_BYTES));
                  sendClient({
                    type: 'LIVE_AUDIO',
                    data: slice.toString('base64'),
                    mimeType: `audio/pcm;rate=${sampleRate}`,
                  });
                }
                sendClient({
                  type: 'LIVE_OUTPUT_TRANSCRIPT',
                  text: spoken + ' ',
                  finished: false,
                });
              });
          };

          try {
            const ollamaChatBody: Record<string, any> = {
              model: activeModel,
              messages: history,
              stream: true,
              keep_alive: '10m',
              options: {
                num_ctx: 4096,
                temperature: 0.65,
                top_p: 0.9,
                repeat_penalty: 1.1,
              },
            };
            if (/qwen3|gemma4|deepseek-r1|dommymommy/i.test(activeModel)) {
              ollamaChatBody.think = false;
            }
            const res = await fetch(`${ollamaUrl}/api/chat`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(ollamaChatBody),
              signal: controller.signal,
            });

            if (!res.ok || !res.body) {
              const errTxt = await res.text().catch(() => res.statusText);
              throw new Error(`Ollama (${activeModel}) error ${res.status}: ${errTxt.slice(0, 240)}`);
            }

            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let rawBuf = '';

            while (true) {
              if (controller.signal.aborted || clientClosed) {
                try {
                  await reader.cancel();
                } catch {}
                break;
              }
              const { value, done } = await reader.read();
              if (done) break;
              rawBuf += decoder.decode(value, { stream: true });
              const lines = rawBuf.split('\n');
              rawBuf = lines.pop() ?? '';

              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                let parsed: any;
                try {
                  parsed = JSON.parse(trimmed);
                } catch {
                  continue;
                }
                if (parsed?.error) {
                  throw new Error(String(parsed.error));
                }
                const delta = parsed?.message?.content;
                if (typeof delta === 'string' && delta.length > 0) {
                  assistantFull += delta;
                  sentenceBuffer += delta;
                  let popped = popCompleteSentence(sentenceBuffer);
                  while (popped) {
                    enqueueSentenceTts(popped.sentence);
                    sentenceBuffer = popped.remainder;
                    popped = popCompleteSentence(sentenceBuffer);
                  }
                }
              }
            }

            if (!controller.signal.aborted && !clientClosed && sentenceBuffer.trim()) {
              enqueueSentenceTts(sentenceBuffer);
            }
            await ttsQueue;

            if (!controller.signal.aborted && !clientClosed) {
              const cleanFinal = cleanTextForSpeech(assistantFull);
              if (cleanFinal) {
                history.push({ role: 'assistant', content: cleanFinal });
                sendClient({
                  type: 'LIVE_OUTPUT_TRANSCRIPT',
                  text: '',
                  finished: true,
                });
              }
              sendClient({ type: 'LIVE_TURN_COMPLETE' });
            }
          } catch (err: any) {
            if (!controller.signal.aborted && !clientClosed && err?.name !== 'AbortError') {
              sendClient({
                type: 'LIVE_ERROR',
                error: err?.message || 'Local Live generation failed',
              });
            }
          } finally {
            if (activeTurnAbort === controller) {
              activeTurnAbort = null;
            }
          }
        });
    };

    const initializeSession = async () => {
      try {
        const sidecar = LlamaMoESidecar.getInstance();
        if (sidecar.isGpuLocked()) {
          sendClient({
            type: 'LIVE_ERROR',
            error: 'GPU is locked in Gaming Mode (0 MB VRAM). Disable Gaming Mode in the LocalGravity Tray to start Local Live.',
          });
          try {
            clientSocket.close(1008, 'GPU locked in Gaming Mode');
          } catch {}
          return;
        }

        // Offload Strata (~15 GB) so Qwen 2.5 14B (~9 GB) fits comfortably in VRAM with headroom
        sendClient({
          type: 'LIVE_LOADING',
          stage: 'gpu',
          progress: 15,
          detail: 'Releasing Strata from GPU VRAM...',
        });
        const state = await sidecar.getState();
        if (state === 'active' || state === 'waking' || (await sidecar.isHealthy())) {
          await sidecar.offloadFromGpu('local_live_session');
          await new Promise((r) => setTimeout(r, 300));
        }
        if (clientClosed) return;

        const ollamaStart = await ensureOllamaServerRunning();
        if (!ollamaStart.running) {
          throw new Error(ollamaStart.error || 'Failed to start local Ollama server.');
        }
        if (clientClosed) return;

        const installed = await listOllamaModels();
        const matchExact = installed.find(
          (m) => m.name.toLowerCase() === requestedModel.toLowerCase()
        );
        const matchPrefix = installed.find((m) =>
          m.name.toLowerCase().startsWith(`${requestedModel.toLowerCase()}:`)
        );
        const matchQwen14 = installed.find((m) => /^qwen2\.5:14b\b/i.test(m.name));
        const matchNonEmbed = installed.find((m) => !/embed|bge|nomic|rerank/i.test(m.name));
        const chosen =
          matchExact?.name || matchPrefix?.name || matchQwen14?.name || matchNonEmbed?.name;
        if (!chosen) {
          throw new Error('No Ollama models found. Install qwen2.5:14b first.');
        }

        if (chosen !== requestedModel) {
          sendClient({
            type: 'LIVE_FALLBACK',
            from: requestedModel,
            to: chosen,
            reason: 'Selected local voice model',
          });
        }
        activeModel = chosen;

        sendClient({
          type: 'LIVE_LOADING',
          stage: 'ollama',
          progress: 45,
          detail: `Hot-swapping ${activeModel} from RAM → VRAM...`,
        });
        const warmRes = await prewarmOllamaModel(activeModel, '10m');
        if (!warmRes.loaded) {
          throw new Error(warmRes.error || `Failed to load ${activeModel} in Ollama.`);
        }
        if (clientClosed) {
          await unloadOllamaModel(activeModel).catch(() => {});
          return;
        }

        const worker = LocalVoiceWorker.getInstance(repoRoot);
        sendClient({
          type: 'LIVE_LOADING',
          stage: 'voice',
          progress: 80,
          detail: worker.isWarmed()
            ? 'Local voice engine ready in RAM...'
            : 'Loading CPU voice engine (Whisper + Kokoro)...',
        });
        await worker.warmup();
        if (clientClosed) {
          await unloadOllamaModel(activeModel).catch(() => {});
          return;
        }

        sendClient({
          type: 'LIVE_LOADING',
          stage: 'ready',
          progress: 100,
          detail: 'Ready',
        });
        sessionReady = true;
        sendClient({
          type: 'LIVE_READY',
          model: activeModel,
          voice: voiceName,
          gender,
          mode,
          projectName,
        });
      } catch (err: any) {
        if (!clientClosed) {
          sendClient({
            type: 'LIVE_ERROR',
            error: err?.message || 'Unable to start Local Live voice session.',
          });
        }
      }
    };

    void initializeSession();

    clientSocket.on('message', (raw: Buffer | string) => {
      if (!sessionReady || clientClosed) return;
      let msg: any;
      try {
        msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf-8'));
      } catch {
        return;
      }

      if (msg.type === 'AUDIO_CHUNK' && typeof msg.data === 'string' && msg.data.length > 0) {
        const chunkBuf = Buffer.from(msg.data, 'base64');
        const chunkMs = (chunkBuf.length / 2 / 16000) * 1000;
        const rms = computePcm16Rms(chunkBuf);

        // Barge-in if user speaks continuously while assistant is responding
        if (activeTurnAbort) {
          if (rms > 0.022) {
            consecutiveBargeInChunks++;
            if (consecutiveBargeInChunks >= 3) {
              abortActiveTurn(true);
              inSpeech = true;
              speechChunks = [chunkBuf];
              totalSpeechBytes = chunkBuf.length;
              silenceMs = 0;
              consecutiveBargeInChunks = 0;
            }
          } else {
            consecutiveBargeInChunks = 0;
          }
          return;
        }

        if (!inSpeech) {
          preRollChunks.push(chunkBuf);
          if (preRollChunks.length > 3) preRollChunks.shift();
          if (rms > 0.016) {
            inSpeech = true;
            speechChunks = [...preRollChunks];
            totalSpeechBytes = speechChunks.reduce((acc, b) => acc + b.length, 0);
            silenceMs = 0;
          }
        } else {
          speechChunks.push(chunkBuf);
          totalSpeechBytes += chunkBuf.length;
          if (rms > 0.012) {
            silenceMs = 0;
          } else {
            silenceMs += chunkMs;
          }

          if (silenceMs >= 720 || totalSpeechBytes >= 16000 * 2 * 18) {
            const utteranceBuf = Buffer.concat(speechChunks);
            const minBytes = Math.floor(16000 * 2 * 0.32);
            resetVad();

            if (utteranceBuf.length >= minBytes) {
              void LocalVoiceWorker.getInstance(repoRoot)
                .transcribePcm16(utteranceBuf, 16000)
                .then((transcript) => {
                  const clean = transcript.trim();
                  if (!clean || clean.length < 2 || /^[.\s,!?]+$/.test(clean) || clientClosed) return;
                  sendClient({
                    type: 'LIVE_INPUT_TRANSCRIPT',
                    text: clean,
                    finished: true,
                  });
                  runAssistantTurn(clean);
                })
                .catch((sttErr: any) => {
                  console.warn('[LocalLive] STT failed:', sttErr?.message || sttErr);
                });
            }
          }
        }
      } else if (msg.type === 'TEXT_TURN' && typeof msg.text === 'string' && msg.text.trim()) {
        resetVad();
        runAssistantTurn(msg.text.trim());
      } else if (msg.type === 'INTERRUPT') {
        resetVad();
        abortActiveTurn(true);
      } else if (msg.type === 'END_TURN') {
        if (inSpeech && speechChunks.length > 0) {
          const utteranceBuf = Buffer.concat(speechChunks);
          resetVad();
          void LocalVoiceWorker.getInstance(repoRoot)
            .transcribePcm16(utteranceBuf, 16000)
            .then((transcript) => {
              const clean = transcript.trim();
              if (clean && !clientClosed) {
                sendClient({ type: 'LIVE_INPUT_TRANSCRIPT', text: clean, finished: true });
                runAssistantTurn(clean);
              }
            })
            .catch(() => {});
        }
      }
    });

    clientSocket.on('close', () => {
      clientClosed = true;
      abortActiveTurn(false);
      resetVad();
      void unloadOllamaModel(activeModel).catch(() => {});
    });

    clientSocket.on('error', () => {
      clientClosed = true;
      abortActiveTurn(false);
    });
  });
}
