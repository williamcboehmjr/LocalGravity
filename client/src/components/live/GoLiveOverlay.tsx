import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Mic,
  MicOff,
  PhoneOff,
  Flame,
  Sparkles,
  Captions,
  X,
  Volume2,
  Send,
  FileCode2,
  ArrowRight,
  Zap,
  Loader2,
  AlertCircle,
} from 'lucide-react';

export interface LiveTranscriptEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  final?: boolean;
}

interface GoLiveOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  apiBaseUrl: string;
  threadId?: string;
  projectId?: string;
  projectName?: string;
  onSyncedMessages?: (messages: any[]) => void;
  onHandoffToChat?: (prompt: string) => void;
}

type LiveStatus = 'connecting' | 'listening' | 'speaking' | 'thinking' | 'error' | 'closed';
type LiveMode = 'grill_me' | 'general';

const LIVE_MODELS = [
  { id: 'gemini-4-live', label: 'Gemini 4 Live' },
  { id: 'gemini-3.8-live', label: 'Gemini 3.8 Live' },
  { id: 'gemini-3.8-live-extended-thinking', label: 'Gemini 3.8 Live Thinking' },
];

const LIVE_VOICES = ['Aoede', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'];

const GRILL_STARTER_PROMPTS = [
  'Grill me on a refactor idea for this project',
  'What looks like the biggest coupling or tech debt in this codebase?',
  'Help me brainstorm a new feature architecture from existing code',
];

const GENERAL_STARTER_PROMPTS = [
  'Walk me through what this workspace does',
  'Let us brainstorm a quick idea together',
];

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function parseSampleRateFromMime(mimeType?: string): number {
  if (!mimeType) return 24000;
  const match = mimeType.match(/rate=(\d+)/i);
  const parsed = match ? Number(match[1]) : 24000;
  return Number.isFinite(parsed) && parsed >= 8000 && parsed <= 48000 ? parsed : 24000;
}

export const GoLiveOverlay: React.FC<GoLiveOverlayProps> = ({
  isOpen,
  onClose,
  apiBaseUrl,
  threadId,
  projectId,
  projectName,
  onSyncedMessages,
  onHandoffToChat,
}) => {
  const [liveModel, setLiveModel] = useState<string>(
    () => localStorage.getItem('lg_live_model') || 'gemini-4-live'
  );
  const [voice, setVoice] = useState<string>(
    () => localStorage.getItem('lg_live_voice') || 'Aoede'
  );
  const [mode, setMode] = useState<LiveMode>(
    () => (localStorage.getItem('lg_live_mode') === 'general' ? 'general' : 'grill_me')
  );

  const [status, setStatus] = useState<LiveStatus>('connecting');
  const [activeModelName, setActiveModelName] = useState<string>(liveModel);
  const [activeProjectName, setActiveProjectName] = useState<string>(projectName || 'Workspace');
  const [isMuted, setIsMuted] = useState(false);
  const [showCaptions, setShowCaptions] = useState(true);
  const [syncToChat, setSyncToChat] = useState(true);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [entries, setEntries] = useState<LiveTranscriptEntry[]>([]);
  const [liveThought, setLiveThought] = useState<string>('');
  const [toolActivity, setToolActivity] = useState<{
    name: string;
    status: 'running' | 'done';
    summary?: string;
  } | null>(null);
  const [textDraft, setTextDraft] = useState('');
  const [inputLevel, setInputLevel] = useState(0);
  const [outputLevel, setOutputLevel] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);

  const isMutedRef = useRef(isMuted);
  isMutedRef.current = isMuted;

  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const captureCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const playCtxRef = useRef<AudioContext | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const transcriptScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (projectName) setActiveProjectName(projectName);
  }, [projectName]);

  const stopAllPlayback = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {}
      try {
        src.disconnect();
      } catch {}
    }
    activeSourcesRef.current.clear();
    nextPlayTimeRef.current = 0;
    setOutputLevel(0);
  }, []);

  const ensurePlaybackContext = useCallback((sampleRate = 24000): AudioContext | null => {
    if (playCtxRef.current && playCtxRef.current.state !== 'closed') {
      if (playCtxRef.current.state === 'suspended') {
        void playCtxRef.current.resume().catch(() => {});
      }
      return playCtxRef.current;
    }
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new Ctx({ sampleRate });
      playCtxRef.current = ctx;
      nextPlayTimeRef.current = 0;
      return ctx;
    } catch {
      try {
        const Ctx = window.AudioContext || (window as any).webkitAudioContext;
        const ctx = new Ctx();
        playCtxRef.current = ctx;
        nextPlayTimeRef.current = 0;
        return ctx;
      } catch {
        return null;
      }
    }
  }, []);

  const enqueuePcmAudio = useCallback(
    (base64Data: string, mimeType?: string) => {
      const sampleRate = parseSampleRateFromMime(mimeType);
      const ctx = ensurePlaybackContext(sampleRate);
      if (!ctx) return;

      const bytes = base64ToUint8Array(base64Data);
      const sampleCount = Math.floor(bytes.byteLength / 2);
      if (sampleCount <= 0) return;

      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const float32 = new Float32Array(sampleCount);
      let sumSq = 0;
      for (let i = 0; i < sampleCount; i++) {
        const s = view.getInt16(i * 2, true) / 32768;
        float32[i] = s;
        sumSq += s * s;
      }
      const rms = Math.min(1, Math.sqrt(sumSq / sampleCount) * 4);
      setOutputLevel(rms);
      setStatus('speaking');

      const buf = ctx.createBuffer(1, sampleCount, sampleRate);
      buf.copyToChannel(float32, 0);

      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);

      const startAt = Math.max(ctx.currentTime + 0.015, nextPlayTimeRef.current);
      nextPlayTimeRef.current = startAt + buf.duration;
      activeSourcesRef.current.add(src);

      src.onended = () => {
        activeSourcesRef.current.delete(src);
        if (activeSourcesRef.current.size === 0) {
          setOutputLevel(0);
          setStatus((prev) => (prev === 'speaking' ? 'listening' : prev));
        }
      };

      try {
        src.start(startAt);
      } catch {
        activeSourcesRef.current.delete(src);
      }
    },
    [ensurePlaybackContext]
  );

  const appendTranscriptDelta = useCallback(
    (role: 'user' | 'assistant', text: string, finished?: boolean) => {
      const clean = text;
      if (!clean) return;
      setEntries((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last && last.role === role && !last.final) {
          next[next.length - 1] = {
            ...last,
            text: `${last.text}${clean}`,
            final: Boolean(finished),
          };
          return next;
        }
        return [
          ...next,
          {
            id: `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            role,
            text: clean.trimStart(),
            final: Boolean(finished),
          },
        ];
      });
    },
    []
  );

  const cleanupMediaAndSocket = useCallback(() => {
    stopAllPlayback();

    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {}
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }
    if (captureCtxRef.current) {
      try {
        void captureCtxRef.current.close();
      } catch {}
      captureCtxRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (playCtxRef.current) {
      try {
        void playCtxRef.current.close();
      } catch {}
      playCtxRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close(1000, 'Live ended');
      } catch {}
      wsRef.current = null;
    }
    setInputLevel(0);
    setOutputLevel(0);
  }, [stopAllPlayback]);

  useEffect(() => {
    if (!isOpen) return;

    let cancelled = false;
    setStatus('connecting');
    setErrorMsg(null);
    setFallbackNotice(null);
    setLiveThought('');
    setToolActivity(null);
    setActiveModelName(liveModel);

    const startLiveSession = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        micStreamRef.current = stream;

        const baseWs = apiBaseUrl.replace(/^http/i, 'ws').replace(/\/+$/, '');
        const qs = new URLSearchParams({
          model: liveModel,
          voice,
          mode,
          googleSearch: '1',
        });
        if (threadId) qs.set('threadId', threadId);
        if (projectId) qs.set('projectId', projectId);

        const ws = new WebSocket(`${baseWs}/ws/gemini-live?${qs.toString()}`);
        wsRef.current = ws;

        ws.onmessage = (ev) => {
          if (cancelled) return;
          let msg: any;
          try {
            msg = JSON.parse(ev.data);
          } catch {
            return;
          }

          switch (msg.type) {
            case 'LIVE_READY':
              setStatus('listening');
              if (msg.model) setActiveModelName(msg.model);
              if (msg.projectName) setActiveProjectName(msg.projectName);
              break;
            case 'LIVE_FALLBACK':
              setFallbackNotice(
                `${msg.from} unavailable on this key — switched to ${msg.to}`
              );
              if (msg.to) setActiveModelName(msg.to);
              break;
            case 'LIVE_ERROR':
              setStatus('error');
              setErrorMsg(msg.error || 'Gemini Live connection error');
              break;
            case 'LIVE_INTERRUPTED':
              stopAllPlayback();
              setStatus('listening');
              setEntries((prev) =>
                prev.map((e, idx) =>
                  idx === prev.length - 1 ? { ...e, final: true } : e
                )
              );
              break;
            case 'LIVE_AUDIO':
              if (msg.data) {
                enqueuePcmAudio(msg.data, msg.mimeType);
              }
              break;
            case 'LIVE_THOUGHT':
              setStatus((prev) => (prev === 'speaking' ? prev : 'thinking'));
              if (msg.text) {
                setLiveThought((prev) => `${prev}${msg.text}`.slice(-500));
              }
              break;
            case 'LIVE_INPUT_TRANSCRIPT':
              if (msg.text) {
                appendTranscriptDelta('user', msg.text, msg.finished);
              }
              break;
            case 'LIVE_OUTPUT_TRANSCRIPT':
              if (msg.text) {
                appendTranscriptDelta('assistant', msg.text, msg.finished);
              }
              break;
            case 'LIVE_TOOL_EVENT':
              setToolActivity({
                name: msg.name,
                status: msg.status === 'done' ? 'done' : 'running',
                summary: msg.summary,
              });
              break;
            case 'LIVE_TURN_COMPLETE':
              setLiveThought('');
              setEntries((prev) =>
                prev.map((e, idx) =>
                  idx === prev.length - 1 ? { ...e, final: true } : e
                )
              );
              if (activeSourcesRef.current.size === 0) {
                setStatus('listening');
              }
              break;
            case 'LIVE_CLOSED':
              setStatus('closed');
              break;
          }
        };

        ws.onerror = () => {
          if (!cancelled) {
            setStatus('error');
            setErrorMsg('WebSocket connection to Central Brain failed.');
          }
        };

        ws.onclose = () => {
          if (!cancelled) {
            setStatus((prev) => (prev === 'error' ? prev : 'closed'));
          }
        };

        // Start 16 kHz PCM16 capture pipeline
        const Ctx = window.AudioContext || (window as any).webkitAudioContext;
        const captureCtx = new Ctx();
        captureCtxRef.current = captureCtx;
        if (captureCtx.state === 'suspended') {
          await captureCtx.resume().catch(() => {});
        }

        const source = captureCtx.createMediaStreamSource(stream);
        const processor = captureCtx.createScriptProcessor(4096, 1, 1);
        const zeroGain = captureCtx.createGain();
        zeroGain.gain.value = 0;

        const inputSampleRate = captureCtx.sampleRate || 48000;
        const targetRate = 16000;
        const ratio = inputSampleRate / targetRate;

        processor.onaudioprocess = (event) => {
          if (cancelled || isMutedRef.current) {
            setInputLevel(0);
            return;
          }
          const sock = wsRef.current;
          if (!sock || sock.readyState !== WebSocket.OPEN) return;

          const input = event.inputBuffer.getChannelData(0);
          let sumSq = 0;
          for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
          const rms = Math.min(1, Math.sqrt(sumSq / input.length) * 5);
          setInputLevel(rms);

          const outLen = Math.max(1, Math.floor(input.length / ratio));
          const pcm = new Int16Array(outLen);
          for (let i = 0; i < outLen; i++) {
            const idx = Math.min(input.length - 1, Math.floor(i * ratio));
            const s = Math.max(-1, Math.min(1, input[idx]));
            pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
          }

          const b64 = bytesToBase64(new Uint8Array(pcm.buffer));
          try {
            sock.send(
              JSON.stringify({
                type: 'AUDIO_CHUNK',
                data: b64,
                mimeType: 'audio/pcm;rate=16000',
              })
            );
          } catch {}
        };

        source.connect(processor);
        processor.connect(zeroGain);
        zeroGain.connect(captureCtx.destination);
        processorRef.current = processor;
      } catch (err: any) {
        if (!cancelled) {
          setStatus('error');
          setErrorMsg(
            err?.message?.includes('Permission') || err?.name === 'NotAllowedError'
              ? 'Microphone permission denied. Allow mic access to use Go Live.'
              : err?.message || 'Unable to start microphone for Go Live.'
          );
        }
      }
    };

    void startLiveSession();

    return () => {
      cancelled = true;
      cleanupMediaAndSocket();
    };
  }, [
    isOpen,
    apiBaseUrl,
    liveModel,
    voice,
    mode,
    threadId,
    projectId,
    appendTranscriptDelta,
    cleanupMediaAndSocket,
    enqueuePcmAudio,
    stopAllPlayback,
  ]);

  useEffect(() => {
    if (transcriptScrollRef.current) {
      transcriptScrollRef.current.scrollTop = transcriptScrollRef.current.scrollHeight;
    }
  }, [entries]);

  const syncEntriesToServer = useCallback(async () => {
    const valid = entriesRef.current
      .filter((e) => e.text.trim().length > 0)
      .map((e) => ({ role: e.role, text: e.text.trim() }));
    if (!syncToChat || !threadId || valid.length === 0) return;
    setIsSyncing(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/live/sync-transcript`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ threadId, entries: valid }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.ok && Array.isArray(data.messages)) {
          onSyncedMessages?.(data.messages);
        }
      }
    } catch {} finally {
      setIsSyncing(false);
    }
  }, [apiBaseUrl, onSyncedMessages, syncToChat, threadId]);

  const handleCloseLive = useCallback(async () => {
    cleanupMediaAndSocket();
    await syncEntriesToServer();
    setEntries([]);
    onClose();
  }, [cleanupMediaAndSocket, onClose, syncEntriesToServer]);

  const handleSendToPlan = useCallback(async () => {
    const snapshot = entriesRef.current
      .filter((e) => e.text.trim().length > 0)
      .map((e) => `**${e.role === 'user' ? 'User' : 'Architect'}:** ${e.text.trim()}`)
      .join('\n\n');
    cleanupMediaAndSocket();
    await syncEntriesToServer();
    setEntries([]);
    onClose();
    if (snapshot && onHandoffToChat) {
      onHandoffToChat(
        `/plan Synthesize our Live ${mode === 'grill_me' ? '/grill-me ' : ''}voice brainstorm into a concrete implementation / refactor plan grounded in the existing codebase:\n\n${snapshot}`
      );
    }
  }, [cleanupMediaAndSocket, mode, onClose, onHandoffToChat, syncEntriesToServer]);

  const sendTextTurn = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    const sock = wsRef.current;
    if (!sock || sock.readyState !== WebSocket.OPEN) return;
    stopAllPlayback();
    appendTranscriptDelta('user', clean, true);
    sock.send(JSON.stringify({ type: 'TEXT_TURN', text: clean }));
    setTextDraft('');
  };

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        void handleCloseLive();
      } else if (
        e.code === 'Space' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA' &&
        document.activeElement?.tagName !== 'SELECT'
      ) {
        if (status === 'speaking') {
          e.preventDefault();
          stopAllPlayback();
          setStatus('listening');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCloseLive, isOpen, status, stopAllPlayback]);

  if (!isOpen) return null;

  const orbIntensity =
    status === 'speaking'
      ? 1 + outputLevel * 0.35
      : status === 'listening'
        ? 1 + inputLevel * 0.28
        : 1;

  const starterChips =
    mode === 'grill_me' ? GRILL_STARTER_PROMPTS : GENERAL_STARTER_PROMPTS;

  return (
    <div
      className="fixed inset-0 z-[100] bg-[#0B0C10]/98 backdrop-blur-2xl text-[#E8EAED] flex flex-col select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Gemini Live Voice Architect"
    >
      {/* Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-6 py-3.5 border-b border-[#22242A] bg-[#101115]/90">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              status === 'speaking'
                ? 'bg-emerald-400 animate-pulse'
                : status === 'listening'
                  ? 'bg-[#8AB4F8] animate-pulse'
                  : status === 'connecting' || status === 'thinking'
                    ? 'bg-amber-400 animate-pulse'
                    : status === 'error'
                      ? 'bg-rose-500'
                      : 'bg-[#5F6368]'
            }`}
          />
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-semibold text-sm tracking-tight text-white">Go Live</span>
            <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-[#1A1B20] border border-[#2C2E36] text-[#9AA0A6] truncate max-w-[180px]">
              <FileCode2 className="w-3 h-3 text-[#8AB4F8] shrink-0" />
              <span className="truncate">{activeProjectName}</span>
            </span>
          </div>

          {/* Mode Toggle: /grill-me vs General */}
          <div className="flex items-center p-0.5 rounded-lg bg-[#17181C] border border-[#272932]">
            <button
              type="button"
              onClick={() => {
                setMode('grill_me');
                localStorage.setItem('lg_live_mode', 'grill_me');
              }}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                mode === 'grill_me'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                  : 'text-[#8E8E93] hover:text-[#E8EAED]'
              }`}
              title="Brainstorm refactors & challenge design decisions against real code"
            >
              <Flame className="w-3 h-3" />
              <span>/grill-me</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('general');
                localStorage.setItem('lg_live_mode', 'general');
              }}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                mode === 'general'
                  ? 'bg-[#8AB4F8]/20 text-[#8AB4F8] border border-[#8AB4F8]/30'
                  : 'text-[#8E8E93] hover:text-[#E8EAED]'
              }`}
              title="General conversational voice assistant"
            >
              <Sparkles className="w-3 h-3" />
              <span>General</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={liveModel}
            onChange={(e) => {
              const val = e.target.value;
              setLiveModel(val);
              localStorage.setItem('lg_live_model', val);
            }}
            className="bg-[#17181C] border border-[#2A2C34] rounded-lg px-2.5 py-1 text-xs text-[#E8EAED] outline-none cursor-pointer"
            title="Live API Model"
          >
            {LIVE_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>

          <select
            value={voice}
            onChange={(e) => {
              const val = e.target.value;
              setVoice(val);
              localStorage.setItem('lg_live_voice', val);
            }}
            className="bg-[#17181C] border border-[#2A2C34] rounded-lg px-2 py-1 text-xs text-[#E8EAED] outline-none cursor-pointer"
            title="Gemini Voice"
          >
            {LIVE_VOICES.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setShowCaptions((v) => !v)}
            className={`p-1.5 rounded-lg border text-xs transition-colors cursor-pointer ${
              showCaptions
                ? 'bg-[#1D2430] border-[#8AB4F8]/40 text-[#8AB4F8]'
                : 'bg-[#17181C] border-[#2A2C34] text-[#8E8E93] hover:text-white'
            }`}
            title="Toggle Live Captions"
          >
            <Captions className="w-4 h-4" />
          </button>

          {threadId && (
            <label
              className="hidden md:flex items-center gap-1.5 text-[11.5px] text-[#9AA0A6] px-2 py-1 rounded-lg bg-[#17181C] border border-[#2A2C34] cursor-pointer"
              title="Automatically save this voice brainstorm back to the chat thread when ending"
            >
              <input
                type="checkbox"
                checked={syncToChat}
                onChange={(e) => setSyncToChat(e.target.checked)}
                className="accent-[#8AB4F8]"
              />
              <span>Sync to chat</span>
            </label>
          )}

          <button
            type="button"
            onClick={() => void handleCloseLive()}
            className="p-1.5 rounded-lg text-[#9AA0A6] hover:text-white hover:bg-[#1E2026] transition-colors cursor-pointer"
            title="Close Live Mode (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Banners */}
      {fallbackNotice && (
        <div className="px-4 py-1.5 bg-amber-500/10 border-b border-amber-500/20 text-amber-300 text-xs text-center">
          {fallbackNotice}
        </div>
      )}
      {errorMsg && (
        <div className="px-4 py-2 bg-rose-500/10 border-b border-rose-500/25 text-rose-300 text-xs flex items-center justify-center gap-2">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Center Stage: Voice Orb + Codebase Activity + Captions */}
      <div className="flex-1 min-h-0 flex flex-col items-center justify-between px-4 sm:px-8 py-5 overflow-hidden max-w-4xl w-full mx-auto">
        <div className="flex flex-col items-center gap-3 shrink-0 pt-2">
          {/* Reactive Orb */}
          <div className="relative flex items-center justify-center w-36 h-36 sm:w-44 sm:h-44">
            <div
              style={{
                transform: `scale(${orbIntensity.toFixed(3)})`,
                transition: 'transform 80ms ease-out',
              }}
              className={`absolute inset-2 rounded-full blur-xl opacity-45 ${
                status === 'speaking'
                  ? 'bg-emerald-400'
                  : status === 'listening'
                    ? mode === 'grill_me'
                      ? 'bg-amber-400'
                      : 'bg-[#8AB4F8]'
                    : status === 'error'
                      ? 'bg-rose-500'
                      : 'bg-indigo-400'
              }`}
            />
            <div
              style={{
                transform: `scale(${(1 + (orbIntensity - 1) * 0.55).toFixed(3)})`,
                transition: 'transform 80ms ease-out',
              }}
              className={`relative w-28 h-28 sm:w-32 sm:h-32 rounded-full flex items-center justify-center border shadow-2xl ${
                status === 'speaking'
                  ? 'bg-gradient-to-br from-emerald-500/30 to-teal-900/40 border-emerald-400/50 text-emerald-200'
                  : status === 'listening'
                    ? mode === 'grill_me'
                      ? 'bg-gradient-to-br from-amber-500/25 to-orange-950/40 border-amber-400/45 text-amber-200'
                      : 'bg-gradient-to-br from-[#8AB4F8]/25 to-indigo-950/40 border-[#8AB4F8]/45 text-[#C5DCFF]'
                    : status === 'error'
                      ? 'bg-rose-950/40 border-rose-500/50 text-rose-300'
                      : 'bg-[#171920] border-[#2E323E] text-[#9AA0A6]'
              }`}
            >
              {status === 'connecting' ? (
                <Loader2 className="w-8 h-8 animate-spin" />
              ) : status === 'speaking' ? (
                <Volume2 className="w-9 h-9" />
              ) : isMuted ? (
                <MicOff className="w-8 h-8 text-rose-400" />
              ) : mode === 'grill_me' ? (
                <Flame className="w-8 h-8" />
              ) : (
                <Mic className="w-8 h-8" />
              )}
            </div>
          </div>

          <div className="text-center space-y-1">
            <div className="text-sm font-medium text-[#F4F4F5]">
              {status === 'connecting'
                ? `Connecting to ${activeModelName}...`
                : status === 'speaking'
                  ? 'Speaking — talk anytime or press Interrupt to barge in'
                  : status === 'thinking'
                    ? 'Inspecting code & reasoning...'
                    : status === 'error'
                      ? 'Live session interrupted'
                      : isMuted
                        ? 'Microphone muted'
                        : mode === 'grill_me'
                          ? 'Listening — pitch an idea or area of code to grill & refactor'
                          : 'Listening — speak naturally'}
            </div>
            <div className="text-[11px] font-mono text-[#7E828A]">
              {activeModelName} • {voice} • {mode === 'grill_me' ? '/grill-me Architect' : 'General Live'}
            </div>
          </div>

          {/* Live Codebase Tool / Thought Pill */}
          {(toolActivity || liveThought) && (
            <div className="flex flex-wrap items-center justify-center gap-2 max-w-xl">
              {toolActivity && (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#16181E] border border-[#2A2D38] text-[11px] text-[#B8C0CC]">
                  {toolActivity.status === 'running' ? (
                    <Loader2 className="w-3 h-3 animate-spin text-[#8AB4F8]" />
                  ) : (
                    <FileCode2 className="w-3 h-3 text-emerald-400" />
                  )}
                  <span className="truncate max-w-[300px]">
                    {toolActivity.summary || `Running ${toolActivity.name}...`}
                  </span>
                </div>
              )}
              {liveThought && (
                <div className="px-2.5 py-1 rounded-full bg-[#16181E] border border-[#2A2D38] text-[11px] text-[#8E929B] truncate max-w-[360px]">
                  {liveThought.slice(-120)}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Starter Chips OR Live Captions */}
        {showCaptions && (
          <div
            ref={transcriptScrollRef}
            className="flex-1 min-h-0 w-full max-w-2xl overflow-y-auto my-3 px-3 py-2 space-y-2.5 select-text"
          >
            {entries.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center gap-2 text-center">
                <p className="text-xs text-[#7E828A] mb-1">
                  {mode === 'grill_me'
                    ? 'Tap a prompt or just start talking — Gemini can inspect your repo in real time:'
                    : 'Start speaking or tap a starter prompt:'}
                </p>
                <div className="flex flex-wrap justify-center gap-2">
                  {starterChips.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      disabled={status === 'connecting' || status === 'error'}
                      onClick={() => sendTextTurn(chip)}
                      className="px-3 py-1.5 rounded-xl bg-[#16181E] hover:bg-[#1E212A] border border-[#2A2D37] text-xs text-[#D4D4D8] transition-colors cursor-pointer disabled:opacity-40"
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              entries.map((entry) => (
                <div
                  key={entry.id}
                  className={`flex ${entry.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-[13px] leading-relaxed ${
                      entry.role === 'user'
                        ? 'bg-[#1D2736] border border-[#2F435E] text-[#E8F0FE]'
                        : 'bg-[#16181D] border border-[#272A33] text-[#E8EAED]'
                    }`}
                  >
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[#8E929B] mb-0.5">
                      {entry.role === 'user' ? 'You' : mode === 'grill_me' ? 'Architect' : 'Gemini'}
                    </div>
                    <div className="whitespace-pre-wrap">{entry.text}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Bottom Dock */}
        <div className="w-full max-w-2xl shrink-0 space-y-2.5 pt-2">
          {/* Optional silent text nudge during voice call */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendTextTurn(textDraft);
            }}
            className="flex items-center gap-2 bg-[#14161B] border border-[#262932] rounded-xl px-3 py-1.5"
          >
            <input
              type="text"
              value={textDraft}
              onChange={(e) => setTextDraft(e.target.value)}
              placeholder="Paste a file path, symbol, or silent follow-up note..."
              className="flex-1 bg-transparent text-xs text-[#E8EAED] placeholder:text-[#6E727A] outline-none"
            />
            <button
              type="submit"
              disabled={!textDraft.trim() || status === 'connecting' || status === 'error'}
              className="p-1.5 rounded-lg text-[#8AB4F8] hover:bg-[#1E222B] disabled:opacity-35 transition-colors cursor-pointer"
              title="Send text turn into live voice session"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>

          <div className="flex items-center justify-center gap-2.5 flex-wrap">
            <button
              type="button"
              onClick={() => setIsMuted((m) => !m)}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                isMuted
                  ? 'bg-rose-500/20 border-rose-500/40 text-rose-300 hover:bg-rose-500/30'
                  : 'bg-[#171920] border-[#2C2F3A] text-[#E8EAED] hover:bg-[#20232C]'
              }`}
            >
              {isMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              <span>{isMuted ? 'Unmute Mic' : 'Mute Mic'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                stopAllPlayback();
                setStatus('listening');
              }}
              disabled={status !== 'speaking'}
              className={`flex items-center gap-1.5 px-4 py-2.5 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                status === 'speaking'
                  ? 'bg-amber-500/20 border-amber-400/45 text-amber-200 hover:bg-amber-500/30'
                  : 'bg-[#14151A] border-[#23252E] text-[#5F6368] cursor-not-allowed'
              }`}
              title="Stop Gemini's current audio immediately (or just speak / press Space)"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>Interrupt</span>
            </button>

            {onHandoffToChat && entries.length > 0 && (
              <button
                type="button"
                disabled={isSyncing}
                onClick={() => void handleSendToPlan()}
                className="flex items-center gap-1.5 px-4 py-2.5 rounded-full text-xs font-medium bg-[#1B2638] hover:bg-[#23324A] border border-[#8AB4F8]/40 text-[#A8C7FA] transition-colors cursor-pointer"
                title="Close Live, save transcript, and send this brainstorm into /plan"
              >
                <span>Send to /plan</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}

            <button
              type="button"
              disabled={isSyncing}
              onClick={() => void handleCloseLive()}
              className="flex items-center gap-2 px-5 py-2.5 rounded-full text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white shadow-lg transition-colors cursor-pointer"
            >
              <PhoneOff className="w-4 h-4" />
              <span>{isSyncing ? 'Saving...' : 'End Live'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
