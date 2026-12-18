import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import type { LocalGravityDB } from '../db/database.js';
import { LlamaMoESidecar } from '../tabby/llamaSidecar.js';
import { MiniCpmLiveWorker } from './minicpmLiveWorker.js';
import {
  buildSeniorDevVoicePersona,
  resolvePersonaGender,
  type PersonaGender,
} from './seniorDevPersonas.js';

type LiveMode = 'grill_me' | 'general';

const CHUNK_BYTES = 32_000; // 1.0s @ 16kHz PCM16 mono
const PREROLL_BYTES = 11_200; // ~0.35s rolling pre-roll (even byte aligned)
const MIN_TAIL_FLUSH_BYTES = 4_000; // ~0.125s minimum speech tail to flush
const FIRST_CHUNK_MIN_PAD_BYTES = 32_000; // 1.0s clean audio frame when ending on first chunk
const SPEECH_RMS_THRESHOLD = 0.022;
const SPEECH_ONSET_FRAMES = 2;
const BARGE_IN_RMS_THRESHOLD = 0.08;
const BARGE_IN_MIN_FRAMES = 3;
const SILENCE_END_TURN_MS = 750;
const ECHO_GUARD_AFTER_PLAYBACK_MS = 450;
const PLAYBACK_FALLBACK_MS = 12_000;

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
  while (queue.length > 0 && files.length < 12) {
    const cur = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= 12) break;
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name) && cur.depth < 1) {
          queue.push({ dir: path.join(cur.dir, entry.name), depth: cur.depth + 1 });
        }
      } else if (entry.isFile()) {
        files.push(path.relative(root, path.join(cur.dir, entry.name)).replace(/\\/g, '/'));
      }
    }
  }

  return {
    projectName,
    digest: `Project: ${projectName}\nTop files: ${files.join(', ')}`.slice(0, 350),
  };
}

function buildRecentThreadSummary(db: LocalGravityDB, threadId?: string): string {
  if (!threadId) return '';
  try {
    const msgs = db.listMessages(threadId).slice(-2);
    if (msgs.length === 0) return '';
    return msgs
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 120)}`)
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
      ? `LIVE /grill-me MODE for "${params.projectName}": challenge vague ideas, ask one sharp follow-up question at a time, and keep responses crisp.`
      : `LIVE VOICE MODE for "${params.projectName}": brainstorm naturally and concisely.`;

  return [
    personaBlock,
    modePrompt,
    params.digest,
    params.recentThread ? `Recent chat:\n${params.recentThread}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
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

function appendPrerollRing(existing: Buffer, incoming: Buffer): Buffer {
  const combined = existing.length > 0 ? Buffer.concat([existing, incoming]) : incoming;
  if (combined.length <= PREROLL_BYTES) return combined;
  const start = combined.length - PREROLL_BYTES;
  const alignedStart = start + (start % 2);
  return combined.subarray(alignedStart);
}

export function registerLocalLiveRoutes(deps: {
  app: FastifyInstance;
  db: LocalGravityDB;
  repoRoot: string;
}): void {
  const { app, db, repoRoot } = deps;

  app.get('/ws/local-live', { websocket: true }, (clientSocket, req) => {
    const query = (req.query || {}) as Record<string, string | undefined>;
    const voiceName = (query.voice || 'Bella').trim() || 'Bella';
    const gender: PersonaGender = resolvePersonaGender(query.gender, voiceName);
    const mode: LiveMode = query.mode === 'general' ? 'general' : 'grill_me';
    const threadId = query.threadId?.trim() || undefined;
    const projectId = query.projectId?.trim() || undefined;

    console.log(
      `[LocalLive] Client connecting to MiniCPM-o 4.5 (voice=${voiceName}, gender=${gender}, mode=${mode}, threadId=${threadId || 'none'})`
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
    let generatingTurn = false;
    let clientPlaying = false;
    let echoGuardUntil = 0;
    let inSpeech = false;
    let speechOnsetFrames = 0;
    let onsetChunks: Buffer[] = [];
    let sentSpeechChunksInTurn = 0;
    let bargeInFrames = 0;
    let bargeInChunks: Buffer[] = [];
    let prerollBuf: Buffer = Buffer.alloc(0);
    let pcmChunks: Buffer[] = [];
    let pcmTotalBytes = 0;
    let silenceTimer: NodeJS.Timeout | null = null;
    let playbackFallbackTimer: NodeJS.Timeout | null = null;

    const isAssistantActive = () =>
      generatingTurn || clientPlaying || Date.now() < echoGuardUntil;

    const clearPlaybackFallbackTimer = () => {
      if (playbackFallbackTimer) {
        clearTimeout(playbackFallbackTimer);
        playbackFallbackTimer = null;
      }
    };

    const schedulePlaybackFallback = () => {
      clearPlaybackFallbackTimer();
      playbackFallbackTimer = setTimeout(() => {
        playbackFallbackTimer = null;
        if (clientPlaying) {
          clientPlaying = false;
          echoGuardUntil = Date.now() + ECHO_GUARD_AFTER_PLAYBACK_MS;
        }
      }, PLAYBACK_FALLBACK_MS);
      playbackFallbackTimer.unref?.();
    };

    const clearSilenceTimer = () => {
      if (silenceTimer) {
        clearTimeout(silenceTimer);
        silenceTimer = null;
      }
    };

    const resetSpeechState = (keepPreroll = false) => {
      clearSilenceTimer();
      inSpeech = false;
      speechOnsetFrames = 0;
      onsetChunks = [];
      sentSpeechChunksInTurn = 0;
      pcmChunks = [];
      pcmTotalBytes = 0;
      if (!keepPreroll) {
        prerollBuf = Buffer.alloc(0);
      }
    };

    const worker = MiniCpmLiveWorker.getInstance(repoRoot);
    worker.cancelIdleUnload();

    const dispatchAudioSlice = (slice: Buffer, isLastChunk: boolean) => {
      void worker.sendAudioChunk(slice, 16000, isLastChunk).catch((err: any) => {
        if (isLastChunk) {
          generatingTurn = false;
        }
        if (!clientClosed) {
          console.warn('[LocalLive] MiniCPM audio_chunk error:', err?.message || err);
          if (isLastChunk) {
            sendClient({
              type: 'LIVE_ERROR',
              error: err?.message || 'MiniCPM-o 4.5 audio turn failed',
            });
          }
        }
      });
    };

    const appendPcm = (buf: Buffer) => {
      if (buf.length === 0) return;
      pcmChunks.push(buf);
      pcmTotalBytes += buf.length;
    };

    const drainFullChunks = (): number => {
      if (pcmTotalBytes < CHUNK_BYTES) return 0;
      let merged = pcmChunks.length === 1 ? pcmChunks[0] : Buffer.concat(pcmChunks);
      let drained = 0;
      while (merged.length >= CHUNK_BYTES) {
        const slice = Buffer.from(merged.subarray(0, CHUNK_BYTES));
        merged = merged.subarray(CHUNK_BYTES);
        drained++;
        sentSpeechChunksInTurn++;
        dispatchAudioSlice(slice, false);
      }
      if (merged.length > 0) {
        pcmChunks = [Buffer.from(merged)];
        pcmTotalBytes = merged.length;
      } else {
        pcmChunks = [];
        pcmTotalBytes = 0;
      }
      return drained;
    };

    const finishUserUtterance = () => {
      if (!inSpeech || isAssistantActive() || clientClosed) return;
      inSpeech = false;
      speechOnsetFrames = 0;
      onsetChunks = [];
      const hadPriorChunks = sentSpeechChunksInTurn > 0;
      sentSpeechChunksInTurn = 0;

      if (pcmTotalBytes >= MIN_TAIL_FLUSH_BYTES) {
        const merged = pcmChunks.length === 1 ? pcmChunks[0] : Buffer.concat(pcmChunks);
        pcmChunks = [];
        pcmTotalBytes = 0;

        let outBuf = merged;
        if (!hadPriorChunks && outBuf.length < FIRST_CHUNK_MIN_PAD_BYTES) {
          const padded = Buffer.alloc(FIRST_CHUNK_MIN_PAD_BYTES);
          outBuf.copy(padded, 0, 0, outBuf.length);
          outBuf = padded;
        }
        console.log(`[LocalLive] VAD turn end -> generating (tailBytes=${outBuf.length}, hadPrior=${hadPriorChunks})`);
        generatingTurn = true;
        sendClient({ type: 'LIVE_THOUGHT' });
        dispatchAudioSlice(outBuf, true);
      } else {
        pcmChunks = [];
        pcmTotalBytes = 0;
        if (hadPriorChunks) {
          console.log('[LocalLive] VAD turn end -> generating (endTurn)');
          generatingTurn = true;
          sendClient({ type: 'LIVE_THOUGHT' });
          void worker.endTurn().catch((err: any) => {
            generatingTurn = false;
            if (!clientClosed) {
              console.warn('[LocalLive] MiniCPM end_turn error:', err?.message || err);
            }
          });
        }
      }
    };

    const resetSilenceTimer = () => {
      clearSilenceTimer();
      silenceTimer = setTimeout(() => {
        silenceTimer = null;
        finishUserUtterance();
      }, SILENCE_END_TURN_MS);
      silenceTimer.unref?.();
    };

    const { projectName, digest } = resolveWorkspaceDigest(db, repoRoot, projectId, threadId);
    const recentThread = buildRecentThreadSummary(db, threadId);
    const systemPrompt = buildLocalLiveSystemPrompt({
      mode,
      gender,
      projectName,
      digest,
      recentThread,
    });

    const initializeSession = async () => {
      const tStart = Date.now();
      try {
        const sidecar = LlamaMoESidecar.getInstance();
        if (sidecar.isGpuLocked()) {
          sendClient({
            type: 'LIVE_ERROR',
            error:
              'GPU is locked in Gaming Mode (0 MB VRAM). Disable Gaming Mode in the LocalGravity Tray to start Local Live.',
          });
          try {
            clientSocket.close(1008, 'GPU locked in Gaming Mode');
          } catch {}
          return;
        }

        sendClient({
          type: 'LIVE_LOADING',
          stage: 'gpu',
          progress: 15,
          detail: 'Releasing Strata from GPU VRAM...',
        });
        const state = await sidecar.getState();
        if (state === 'active' || state === 'waking' || (await sidecar.isHealthy())) {
          await sidecar.offloadFromGpu('minicpm_live_session');
          await new Promise((r) => setTimeout(r, 300));
        }
        if (clientClosed) return;

        sendClient({
          type: 'LIVE_LOADING',
          stage: 'minicpm',
          progress: 50,
          detail: worker.isLoaded()
            ? 'MiniCPM-o 4.5 ready in VRAM...'
            : 'Loading MiniCPM-o 4.5 (Unified Voice-to-Voice)...',
        });
        const tWarmup = Date.now();
        await worker.warmup();
        console.log(`[LocalLive] MiniCPM warmup ready in ${Date.now() - tWarmup}ms`);
        if (clientClosed) {
          worker.scheduleIdleUnload(30_000);
          return;
        }

        sendClient({
          type: 'LIVE_LOADING',
          stage: 'prepare',
          progress: 85,
          detail: 'Preparing voice session...',
        });
        const tPrep = Date.now();
        await worker.prepare(systemPrompt, gender);
        console.log(`[LocalLive] MiniCPM prepare ready in ${Date.now() - tPrep}ms (total ${Date.now() - tStart}ms)`);
        if (clientClosed) {
          worker.scheduleIdleUnload(30_000);
          return;
        }

        worker.setStreamHandlers({
          onAudio: (pcm16Base64, sampleRate, text) => {
            if (clientClosed || !pcm16Base64) return;
            generatingTurn = true;
            clientPlaying = true;
            clearPlaybackFallbackTimer();
            resetSpeechState(true);
            sendClient({
              type: 'LIVE_AUDIO',
              data: pcm16Base64,
              mimeType: `audio/pcm;rate=${sampleRate}`,
            });
            if (text) {
              sendClient({
                type: 'LIVE_OUTPUT_TRANSCRIPT',
                text,
                finished: false,
              });
            }
          },
          onText: (text) => {
            if (clientClosed || !text) return;
            sendClient({
              type: 'LIVE_OUTPUT_TRANSCRIPT',
              text,
              finished: false,
            });
          },
          onTurnComplete: () => {
            generatingTurn = false;
            bargeInFrames = 0;
            bargeInChunks = [];
            if (clientPlaying) {
              schedulePlaybackFallback();
            }
            if (clientClosed) return;
            sendClient({
              type: 'LIVE_OUTPUT_TRANSCRIPT',
              text: '',
              finished: true,
            });
            sendClient({ type: 'LIVE_TURN_COMPLETE' });
          },
        });

        sendClient({
          type: 'LIVE_LOADING',
          stage: 'ready',
          progress: 100,
          detail: 'Ready',
        });
        sessionReady = true;
        sendClient({
          type: 'LIVE_READY',
          model: 'MiniCPM-o-4.5',
          voice: voiceName,
          gender,
          mode,
          projectName,
        });
      } catch (err: any) {
        console.error('[LocalLive] Initialization failed:', err?.message || err);
        if (!clientClosed) {
          sendClient({
            type: 'LIVE_ERROR',
            error: err?.message || 'Unable to start MiniCPM-o 4.5 Local Live session.',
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

      if (msg.type === 'PLAYBACK_DONE') {
        clearPlaybackFallbackTimer();
        clientPlaying = false;
        echoGuardUntil = Date.now() + ECHO_GUARD_AFTER_PLAYBACK_MS;
        bargeInFrames = 0;
        bargeInChunks = [];
        return;
      }

      if (msg.type === 'AUDIO_CHUNK' && typeof msg.data === 'string' && msg.data.length > 0) {
        const chunkBuf = Buffer.from(msg.data, 'base64');
        if (chunkBuf.length < 2) return;
        const rms = computePcm16Rms(chunkBuf);

        if (isAssistantActive()) {
          if (rms >= BARGE_IN_RMS_THRESHOLD) {
            bargeInFrames++;
            bargeInChunks.push(chunkBuf);
            if (bargeInChunks.length > 4) {
              bargeInChunks.shift();
            }
            if (bargeInFrames >= BARGE_IN_MIN_FRAMES) {
              console.log(`[LocalLive] Barge-in triggered (rms=${rms.toFixed(3)})`);
              clearPlaybackFallbackTimer();
              generatingTurn = false;
              clientPlaying = false;
              echoGuardUntil = 0;
              inSpeech = true;
              speechOnsetFrames = SPEECH_ONSET_FRAMES;
              onsetChunks = [];
              sentSpeechChunksInTurn = 0;
              bargeInFrames = 0;
              worker.interrupt();
              sendClient({ type: 'LIVE_INTERRUPTED' });
              pcmChunks = bargeInChunks;
              pcmTotalBytes = pcmChunks.reduce((acc, b) => acc + b.length, 0);
              bargeInChunks = [];
              drainFullChunks();
              resetSilenceTimer();
            }
          } else {
            bargeInFrames = 0;
            bargeInChunks = [];
            prerollBuf = appendPrerollRing(prerollBuf, chunkBuf);
          }
          return;
        }

        if (rms >= SPEECH_RMS_THRESHOLD) {
          if (!inSpeech) {
            speechOnsetFrames++;
            onsetChunks.push(chunkBuf);
            if (speechOnsetFrames >= SPEECH_ONSET_FRAMES) {
              console.log(`[LocalLive] VAD speech start (rms=${rms.toFixed(3)})`);
              inSpeech = true;
              sentSpeechChunksInTurn = 0;
              if (prerollBuf.length > 0) {
                appendPcm(prerollBuf);
                prerollBuf = Buffer.alloc(0);
              }
              for (const c of onsetChunks) appendPcm(c);
              onsetChunks = [];
              drainFullChunks();
              resetSilenceTimer();
            }
          } else {
            appendPcm(chunkBuf);
            drainFullChunks();
            resetSilenceTimer();
          }
        } else if (inSpeech) {
          appendPcm(chunkBuf);
          drainFullChunks();
        } else {
          if (onsetChunks.length > 0) {
            for (const c of onsetChunks) {
              prerollBuf = appendPrerollRing(prerollBuf, c);
            }
            speechOnsetFrames = 0;
            onsetChunks = [];
          }
          prerollBuf = appendPrerollRing(prerollBuf, chunkBuf);
        }
      } else if (msg.type === 'TEXT_TURN' && typeof msg.text === 'string' && msg.text.trim()) {
        if (generatingTurn || clientPlaying) {
          worker.interrupt();
        }
        clearPlaybackFallbackTimer();
        generatingTurn = true;
        clientPlaying = false;
        echoGuardUntil = 0;
        resetSpeechState(false);
        bargeInFrames = 0;
        bargeInChunks = [];
        sendClient({ type: 'LIVE_THOUGHT' });
        void worker.sendTextTurn(msg.text.trim()).catch((err: any) => {
          generatingTurn = false;
          if (!clientClosed) {
            sendClient({
              type: 'LIVE_ERROR',
              error: err?.message || 'MiniCPM-o 4.5 text turn failed',
            });
          }
        });
      } else if (msg.type === 'INTERRUPT') {
        clearPlaybackFallbackTimer();
        generatingTurn = false;
        clientPlaying = false;
        echoGuardUntil = Date.now() + ECHO_GUARD_AFTER_PLAYBACK_MS;
        resetSpeechState(false);
        bargeInFrames = 0;
        bargeInChunks = [];
        worker.interrupt();
        sendClient({ type: 'LIVE_INTERRUPTED' });
      }
    });

    clientSocket.on('close', () => {
      clientClosed = true;
      sessionReady = false;
      generatingTurn = false;
      clientPlaying = false;
      clearPlaybackFallbackTimer();
      bargeInFrames = 0;
      bargeInChunks = [];
      resetSpeechState(false);
      worker.interrupt();
      worker.setStreamHandlers({});
      worker.scheduleIdleUnload(30_000);
    });

    clientSocket.on('error', () => {
      clientClosed = true;
    });
  });
}
