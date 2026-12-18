import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Mic,
  MicOff,
  PhoneOff,
  Flame,
  Sparkles,
  X,
  Send,
  FileCode2,
  ArrowRight,
  Zap,
  AlertCircle,
  SlidersHorizontal,
  MessageSquare,
  AudioLines,
  UserRound,
  PanelRightOpen,
  Maximize2,
  Minimize2,
  RefreshCw,
} from 'lucide-react';
import {
  LiveVisualCanvas,
  type LiveVisualStyle,
  type AvatarGender,
  type LiveAvatarRigCommand,
} from './LiveVisualCanvas';
import {
  LiveArtifactStage,
  type LiveArtifactItem,
  type LiveImageLayer,
  type LiveLayerCommand,
} from './LiveArtifactStage';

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
  brainProvider?: 'strata' | 'google_ai_studio';
  threadId?: string;
  projectId?: string;
  projectName?: string;
  onSyncedMessages?: (messages: any[]) => void;
  onHandoffToChat?: (prompt: string) => void;
}

type LiveStatus = 'connecting' | 'listening' | 'speaking' | 'thinking' | 'error' | 'closed';
type LiveMode = 'grill_me' | 'general';

const LIVE_MODELS = [
  { id: 'gemini-live-duplex-1', label: 'Gemini Live Duplex 1 (Full-Duplex)' },
  { id: 'gemini-live-1', label: 'Gemini Live 1 (Turn-Based)' },
  { id: 'gemini-4-live', label: 'Gemini 4 Live (Legacy)' },
];

const LOCAL_LIVE_MODELS = [
  { id: 'minicpm-o-4.5', label: 'MiniCPM-o 4.5 (Unified Voice-to-Voice)' },
];

const LIVE_VOICES = ['Aoede', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'];
const LOCAL_LIVE_VOICES = [
  { id: 'female', label: 'Female — Assistant' },
  { id: 'male', label: 'Male — Senior Dev' },
];
const MALE_VOICE_NAMES = new Set(['male', 'Puck', 'Charon', 'Fenrir', 'Adam', 'Michael', 'George']);

function isMaleVoiceName(voiceName: string): boolean {
  return MALE_VOICE_NAMES.has(voiceName);
}

const GRILL_STARTER_PROMPTS = [
  'Grill me on a refactor idea',
  'Find the biggest tech debt here',
  'Brainstorm a new feature',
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
  brainProvider = 'strata',
  threadId,
  projectId,
  projectName,
  onSyncedMessages,
  onHandoffToChat,
}) => {
  const isLocalMode = brainProvider !== 'google_ai_studio';
  const [liveModel, setLiveModel] = useState<string>(
    () => localStorage.getItem('lg_live_model_v2') || 'gemini-live-duplex-1'
  );
  const [localLiveModel, setLocalLiveModel] = useState<string>(
    () => localStorage.getItem('lg_local_live_model_v3') || 'minicpm-o-4.5'
  );
  const [voice, setVoice] = useState<string>(
    () => localStorage.getItem('lg_live_voice') || 'Aoede'
  );
  const [localVoice, setLocalVoice] = useState<'female' | 'male'>(() => {
    const saved = localStorage.getItem('lg_local_live_voice') || '';
    return isMaleVoiceName(saved) ? 'male' : 'female';
  });
  const effectiveModel = isLocalMode ? localLiveModel : liveModel;
  const effectiveVoice = isLocalMode ? localVoice : voice;
  const [mode, setMode] = useState<LiveMode>(
    () => (localStorage.getItem('lg_live_mode') === 'general' ? 'general' : 'grill_me')
  );
  const [visualStyle, setVisualStyle] = useState<LiveVisualStyle>(
    () => (localStorage.getItem('lg_live_visual') === 'aura' ? 'aura' : 'persona')
  );
  const [avatarGenderPref, setAvatarGenderPref] = useState<'auto' | AvatarGender>(() => {
    const saved = localStorage.getItem('lg_live_avatar_gender');
    return saved === 'female' || saved === 'male' ? saved : 'auto';
  });
  const resolvedAvatarGender: AvatarGender =
    avatarGenderPref === 'auto'
      ? isMaleVoiceName(effectiveVoice)
        ? 'male'
        : 'female'
      : avatarGenderPref;
  const resolvedAvatarGenderRef = useRef<AvatarGender>(resolvedAvatarGender);
  resolvedAvatarGenderRef.current = resolvedAvatarGender;
  const [lastAvatarRigCommand, setLastAvatarRigCommand] = useState<LiveAvatarRigCommand | null>(null);
  const [reconnectNonce, setReconnectNonce] = useState(0);

  const [status, setStatus] = useState<LiveStatus>('connecting');
  const [activeModelName, setActiveModelName] = useState<string>(effectiveModel);
  const [activeProjectName, setActiveProjectName] = useState<string>(projectName || 'Workspace');
  const [isMuted, setIsMuted] = useState(false);
  const [syncToChat, setSyncToChat] = useState(true);
  const [showSettings, setShowSettings] = useState(false);
  const [showNoteInput, setShowNoteInput] = useState(false);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [hasEntries, setHasEntries] = useState(false);
  const [toolActivity, setToolActivity] = useState<{
    name: string;
    status: 'running' | 'done';
    summary?: string;
  } | null>(null);
  const [textDraft, setTextDraft] = useState('');
  const [isSyncing, setIsSyncing] = useState(false);
  const [artifacts, setArtifacts] = useState<LiveArtifactItem[]>([]);
  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
  const [isArtifactVisible, setIsArtifactVisible] = useState(false);
  const [lastLayerCommand, setLastLayerCommand] = useState<LiveLayerCommand | null>(null);
  const [loadingState, setLoadingState] = useState<{ progress: number; detail: string }>({
    progress: 10,
    detail: isLocalMode ? 'Preparing local voice engine...' : 'Connecting to Gemini Live...',
  });

  const sessionReadyRef = useRef(false);
  const isMutedRef = useRef(isMuted);
  isMutedRef.current = isMuted;

  // Silently accumulate call transcript without rendering on screen until End Call
  const entriesRef = useRef<LiveTranscriptEntry[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const captureCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const inputAnalyserRef = useRef<AnalyserNode | null>(null);

  const playCtxRef = useRef<AudioContext | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  const [isFullscreen, setIsFullscreen] = useState(
    () => typeof document !== 'undefined' && Boolean(document.fullscreenElement)
  );

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore if browser/webview blocks fullscreen
    }
  }, []);

  useEffect(() => {
    if (projectName) setActiveProjectName(projectName);
  }, [projectName]);

  // Clear stale tool pill shortly after completion so screen stays airy
  useEffect(() => {
    if (!toolActivity || toolActivity.status !== 'done') return;
    const timer = setTimeout(() => {
      setToolActivity((cur) => (cur?.status === 'done' ? null : cur));
    }, 3200);
    return () => clearTimeout(timer);
  }, [toolActivity]);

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
  }, []);

  const ensurePlaybackPipeline = useCallback(
    (sampleRate = 24000): { ctx: AudioContext; destination: AudioNode } | null => {
      if (playCtxRef.current && playCtxRef.current.state !== 'closed') {
        if (playCtxRef.current.state === 'suspended') {
          void playCtxRef.current.resume().catch(() => {});
        }
        if (outputAnalyserRef.current) {
          return { ctx: playCtxRef.current, destination: outputAnalyserRef.current };
        }
      }
      try {
        const Ctx = window.AudioContext || (window as any).webkitAudioContext;
        let ctx: AudioContext;
        try {
          ctx = new Ctx({ sampleRate });
        } catch {
          ctx = new Ctx();
        }
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.68;
        analyser.connect(ctx.destination);

        playCtxRef.current = ctx;
        outputAnalyserRef.current = analyser;
        nextPlayTimeRef.current = 0;
        return { ctx, destination: analyser };
      } catch {
        return null;
      }
    },
    []
  );

  const enqueuePcmAudio = useCallback(
    (base64Data: string, mimeType?: string) => {
      const sampleRate = parseSampleRateFromMime(mimeType);
      const pipeline = ensurePlaybackPipeline(sampleRate);
      if (!pipeline) return;
      const { ctx, destination } = pipeline;

      const bytes = base64ToUint8Array(base64Data);
      const sampleCount = Math.floor(bytes.byteLength / 2);
      if (sampleCount <= 0) return;

      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const float32 = new Float32Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        float32[i] = view.getInt16(i * 2, true) / 32768;
      }
      setStatus('speaking');

      const buf = ctx.createBuffer(1, sampleCount, sampleRate);
      buf.copyToChannel(float32, 0);

      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(destination);

      const leadIn = activeSourcesRef.current.size === 0 ? 0.04 : 0.015;
      const startAt = Math.max(ctx.currentTime + leadIn, nextPlayTimeRef.current);
      nextPlayTimeRef.current = startAt + buf.duration;
      activeSourcesRef.current.add(src);

      src.onended = () => {
        activeSourcesRef.current.delete(src);
        if (activeSourcesRef.current.size === 0) {
          setStatus((prev) => (prev === 'speaking' ? 'listening' : prev));
          try {
            if (wsRef.current?.readyState === WebSocket.OPEN) {
              wsRef.current.send(JSON.stringify({ type: 'PLAYBACK_DONE' }));
            }
          } catch {}
        }
      };

      try {
        src.start(startAt);
      } catch {
        activeSourcesRef.current.delete(src);
      }
    },
    [ensurePlaybackPipeline]
  );

  const appendTranscriptDelta = useCallback(
    (role: 'user' | 'assistant', text: string, finished?: boolean) => {
      if (!text) return;
      const list = entriesRef.current;
      const last = list[list.length - 1];
      if (last && last.role === role && !last.final) {
        last.text = `${last.text}${text}`;
        last.final = Boolean(finished);
      } else {
        list.push({
          id: `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role,
          text: text.trimStart(),
          final: Boolean(finished),
        });
      }
      setHasEntries((prev) => (prev ? prev : list.length > 0));
    },
    []
  );

  const finalizeLastTranscript = useCallback(() => {
    const list = entriesRef.current;
    if (list.length > 0) {
      list[list.length - 1].final = true;
    }
  }, []);

  const cleanupMediaAndSocket = useCallback(() => {
    sessionReadyRef.current = false;
    stopAllPlayback();

    inputAnalyserRef.current = null;
    outputAnalyserRef.current = null;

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
  }, [stopAllPlayback]);

  useEffect(() => {
    if (!isOpen) return;

    let cancelled = false;
    sessionReadyRef.current = false;
    setStatus('connecting');
    setLoadingState({
      progress: 10,
      detail: isLocalMode ? 'Preparing local voice engine...' : 'Connecting to Gemini Live...',
    });
    setErrorMsg(null);
    setFallbackNotice(null);
    setToolActivity(null);
    setActiveModelName(effectiveModel);

    const startLiveSession = async () => {
      try {
        let stream: MediaStream | null = null;
        const hasMediaDevices =
          typeof navigator !== 'undefined' &&
          Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');

        if (hasMediaDevices) {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
                channelCount: 1,
              },
            });
          } catch (micErr: any) {
            if (!cancelled) {
              setFallbackNotice(
                micErr?.message?.includes('Permission') || micErr?.name === 'NotAllowedError'
                  ? 'Microphone permission blocked — using playback + text notes mode.'
                  : `Microphone unavailable (${micErr?.message || 'no input device'}) — using playback + text notes mode.`
              );
            }
          }
        } else if (!cancelled) {
          setFallbackNotice(
            'Mic requires localhost, HTTPS, or desktop app — voice playback & text notes remain active.'
          );
        }

        if (cancelled) {
          if (stream) stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (stream) {
          micStreamRef.current = stream;
        }

        const baseWs = apiBaseUrl.replace(/^http/i, 'ws').replace(/\/+$/, '');
        const qs = new URLSearchParams({
          model: effectiveModel,
          voice: effectiveVoice,
          gender: resolvedAvatarGenderRef.current,
          mode,
          googleSearch: '1',
        });
        if (threadId) qs.set('threadId', threadId);
        if (projectId) qs.set('projectId', projectId);

        const wsEndpoint = isLocalMode ? '/ws/local-live' : '/ws/gemini-live';
        const ws = new WebSocket(`${baseWs}${wsEndpoint}?${qs.toString()}`);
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
            case 'LIVE_LOADING':
              setLoadingState({
                progress:
                  typeof msg.progress === 'number'
                    ? Math.max(5, Math.min(100, msg.progress))
                    : 50,
                detail: String(msg.detail || 'Preparing local live session...'),
              });
              break;
            case 'LIVE_READY':
              sessionReadyRef.current = true;
              setLoadingState({ progress: 100, detail: 'Ready' });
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
              setErrorMsg(
                msg.error ||
                  (isLocalMode ? 'Local Live connection error' : 'Gemini Live connection error')
              );
              break;
            case 'LIVE_INTERRUPTED':
              stopAllPlayback();
              setStatus('listening');
              finalizeLastTranscript();
              break;
            case 'LIVE_AUDIO':
              if (msg.data) {
                enqueuePcmAudio(msg.data, msg.mimeType);
              }
              break;
            case 'LIVE_THOUGHT':
              setStatus((prev) => (prev === 'speaking' ? prev : 'thinking'));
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
            case 'LIVE_ARTIFACT':
              if (msg.artifact && typeof msg.artifact === 'object') {
                const rawArt = msg.artifact;
                const normalizedLayers: LiveImageLayer[] | undefined = Array.isArray(rawArt.layers)
                  ? rawArt.layers.map((l: any, idx: number) => ({
                      id: String(l.id || `layer-${idx}`),
                      index: Number(l.index ?? idx),
                      name: String(l.name || `Layer ${idx}`),
                      apiUrl: String(l.apiUrl),
                      visible: l.visible !== false,
                      opacity: typeof l.opacity === 'number' ? l.opacity : 1,
                      x: typeof l.x === 'number' ? l.x : 0,
                      y: typeof l.y === 'number' ? l.y : 0,
                      scale: typeof l.scale === 'number' ? l.scale : 1,
                    }))
                  : undefined;
                const incoming: LiveArtifactItem = {
                  ...rawArt,
                  ...(normalizedLayers ? { layers: normalizedLayers } : {}),
                };
                setArtifacts((prev) => [
                  incoming,
                  ...prev.filter((a) => a.id !== incoming.id),
                ]);
                setActiveArtifactId(incoming.id);
                setIsArtifactVisible(true);
                setLastAvatarRigCommand({
                  id: `art-look-${Date.now()}`,
                  gesture: 'look_at_artifact',
                });
              }
              break;
            case 'LIVE_AVATAR_RIG':
              if (msg.rig && typeof msg.rig === 'object') {
                const rig = msg.rig as LiveAvatarRigCommand;
                setLastAvatarRigCommand(rig);
                if (
                  rig.personaGender === 'auto' ||
                  rig.personaGender === 'female' ||
                  rig.personaGender === 'male'
                ) {
                  setAvatarGenderPref(rig.personaGender);
                  localStorage.setItem('lg_live_avatar_gender', rig.personaGender);
                }
              }
              break;
            case 'LIVE_LAYER_COMMAND':
              if (msg.command && typeof msg.command === 'object') {
                setLastLayerCommand(msg.command as LiveLayerCommand);
                setIsArtifactVisible(true);
              }
              break;
            case 'LIVE_ARTIFACT_DISMISS':
              setIsArtifactVisible(false);
              break;
            case 'LIVE_TURN_COMPLETE':
              finalizeLastTranscript();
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

        ws.onclose = (ev) => {
          if (!cancelled) {
            if (!sessionReadyRef.current) {
              setStatus((prev) => {
                if (prev === 'error') return prev;
                setErrorMsg(
                  ev.reason ||
                    (isLocalMode
                      ? 'Local Live connection closed before becoming ready.'
                      : 'Live connection closed before becoming ready.')
                );
                return 'error';
              });
            } else {
              setStatus((prev) => (prev === 'error' ? prev : 'closed'));
            }
          }
        };

        // Start 16 kHz PCM16 capture pipeline + live AnalyserNode when mic stream is available
        if (stream) {
          const Ctx = window.AudioContext || (window as any).webkitAudioContext;
          const captureCtx = new Ctx();
          captureCtxRef.current = captureCtx;
          if (captureCtx.state === 'suspended') {
            await captureCtx.resume().catch(() => {});
          }

          const source = captureCtx.createMediaStreamSource(stream);
          const analyser = captureCtx.createAnalyser();
          analyser.fftSize = 256;
          analyser.smoothingTimeConstant = 0.72;
          source.connect(analyser);
          inputAnalyserRef.current = analyser;

          const processor = captureCtx.createScriptProcessor(4096, 1, 1);
          const zeroGain = captureCtx.createGain();
          zeroGain.gain.value = 0;

          const inputSampleRate = captureCtx.sampleRate || 48000;
          const targetRate = 16000;
          const ratio = inputSampleRate / targetRate;

          processor.onaudioprocess = (event) => {
            if (cancelled || isMutedRef.current || !sessionReadyRef.current) return;
            const sock = wsRef.current;
            if (!sock || sock.readyState !== WebSocket.OPEN) return;

            const input = event.inputBuffer.getChannelData(0);
            const outLen = Math.max(1, Math.floor(input.length / ratio));
            const pcm = new Int16Array(outLen);
            for (let i = 0; i < outLen; i++) {
              const startIdx = Math.floor(i * ratio);
              const endIdx = Math.min(input.length, Math.max(startIdx + 1, Math.floor((i + 1) * ratio)));
              let sum = 0;
              for (let j = startIdx; j < endIdx; j++) {
                sum += input[j];
              }
              const s = Math.max(-1, Math.min(1, sum / (endIdx - startIdx)));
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
        }
      } catch (err: any) {
        if (!cancelled) {
          setStatus('error');
          setErrorMsg(
            err?.message ||
              (isLocalMode
                ? 'Unable to connect to Local Live session.'
                : 'Unable to connect to Gemini Live session.')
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
    reconnectNonce,
    apiBaseUrl,
    isLocalMode,
    effectiveModel,
    effectiveVoice,
    mode,
    threadId,
    projectId,
    appendTranscriptDelta,
    cleanupMediaAndSocket,
    enqueuePcmAudio,
    finalizeLastTranscript,
    stopAllPlayback,
  ]);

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
    entriesRef.current = [];
    setHasEntries(false);
    setArtifacts([]);
    setActiveArtifactId(null);
    setIsArtifactVisible(false);
    setShowSettings(false);
    setShowNoteInput(false);
    onClose();
  }, [cleanupMediaAndSocket, onClose, syncEntriesToServer]);

  const handleSendToPlan = useCallback(async () => {
    const snapshot = entriesRef.current
      .filter((e) => e.text.trim().length > 0)
      .map((e) => `**${e.role === 'user' ? 'User' : 'Architect'}:** ${e.text.trim()}`)
      .join('\n\n');
    cleanupMediaAndSocket();
    await syncEntriesToServer();
    entriesRef.current = [];
    setHasEntries(false);
    setArtifacts([]);
    setActiveArtifactId(null);
    setIsArtifactVisible(false);
    setShowSettings(false);
    setShowNoteInput(false);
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
    setShowNoteInput(false);
  };

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (showSettings) {
          setShowSettings(false);
        } else {
          void handleCloseLive();
        }
      } else if (
        e.code === 'Space' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA' &&
        document.activeElement?.tagName !== 'SELECT'
      ) {
        if (status === 'speaking' || status === 'thinking') {
          e.preventDefault();
          stopAllPlayback();
          try {
            if (wsRef.current?.readyState === WebSocket.OPEN) {
              wsRef.current.send(JSON.stringify({ type: 'INTERRUPT' }));
            }
          } catch {}
          setStatus('listening');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCloseLive, isOpen, showSettings, status, stopAllPlayback]);

  if (!isOpen) return null;

  const statusText =
    status === 'connecting'
      ? `CONNECTING // ${activeModelName.toUpperCase()}`
      : status === 'speaking'
        ? 'VOICE ACTIVE // CONSTELLATION RESONANCE'
        : status === 'thinking'
          ? 'SYNTHESIZING // PROCESSING CONTEXT'
          : status === 'error'
            ? isLocalMode
              ? 'LINK INTERRUPTED // LOCAL VOICE ENGINE'
              : 'LINK INTERRUPTED // CHECK API KEY'
            : isMuted
              ? 'MIC MUTED // STANDBY'
              : mode === 'grill_me'
                ? 'LISTENING // PROCESSING AUDIO HARMONICS (/GRILL-ME)'
                : 'LISTENING // PROCESSING AUDIO HARMONICS';

  return (
    <div
      className="fixed inset-0 z-[100] bg-[#040811] text-[#E8EAED] overflow-hidden select-none"
      role="dialog"
      aria-modal="true"
      aria-label={isLocalMode ? 'Local Live Voice Takeover' : 'Gemini Live Voice Takeover'}
    >
      {/* Defer 3D WebGL canvas while connecting so GPU VRAM/DWM stays fast during RAM->VRAM swap */}
      {status === 'connecting' ? (
        <div className="absolute inset-0 flex items-center justify-center bg-[radial-gradient(circle_at_center,#0B1528_0%,#040811_72%)] px-6">
          <div className="w-full max-w-sm rounded-3xl bg-[#0D1320]/85 backdrop-blur-xl border border-white/10 p-7 shadow-2xl flex flex-col items-center text-center gap-4">
            <div className="relative w-16 h-16 flex items-center justify-center">
              <div className="absolute inset-0 rounded-full border-2 border-[#8AB4F8]/20" />
              <div className="absolute inset-0 rounded-full border-2 border-transparent border-t-[#8AB4F8] border-r-cyan-400 animate-spin" />
              <AudioLines className="w-6 h-6 text-[#8AB4F8] animate-pulse" />
            </div>
            <div className="space-y-1">
              <div className="text-xs font-mono uppercase tracking-widest text-[#8AB4F8]">
                {activeModelName}
              </div>
              <div className="text-sm font-medium text-white">{loadingState.detail}</div>
            </div>
            <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#8AB4F8] to-cyan-400 transition-all duration-300 ease-out"
                style={{ width: `${loadingState.progress}%` }}
              />
            </div>
            <div className="text-[11px] text-zinc-400">
              {isLocalMode
                ? 'Loading MiniCPM-o 4.5 into VRAM...'
                : 'Establishing live voice link...'}
            </div>
          </div>
        </div>
      ) : (
        <LiveVisualCanvas
          visualStyle={visualStyle}
          status={status}
          mode={mode}
          isMuted={isMuted}
          isLocalMode={isLocalMode}
          splitActive={isArtifactVisible}
          avatarGender={resolvedAvatarGender}
          avatarRigCommand={lastAvatarRigCommand}
          inputAnalyserRef={inputAnalyserRef}
          outputAnalyserRef={outputAnalyserRef}
        />
      )}

      {/* Slide-In Split-Screen Artifact Stage */}
      <LiveArtifactStage
        artifacts={artifacts}
        activeId={activeArtifactId}
        isVisible={isArtifactVisible}
        apiBaseUrl={apiBaseUrl}
        threadId={threadId}
        lastLayerCommand={lastLayerCommand}
        onSelect={(id) => {
          setActiveArtifactId(id);
          setIsArtifactVisible(true);
        }}
        onClose={() => setIsArtifactVisible(false)}
        onUpdateArtifact={(id, patch) => {
          setArtifacts((prev) =>
            prev.map((a) =>
              a.id === id ? { ...a, ...patch, updatedAt: Date.now() } : a
            )
          );
        }}
      />

      {/* Floating Minimal Top Bar */}
      <div className="relative z-10 flex items-center justify-between gap-2 px-4 sm:px-6 pt-4 pointer-events-none">
        {/* Top-left floating pill */}
        <div className="pointer-events-auto flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#101218]/65 backdrop-blur-xl border border-white/10 shadow-lg">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              status === 'speaking'
                ? 'bg-emerald-400 animate-pulse'
                : status === 'listening'
                  ? mode === 'grill_me'
                    ? 'bg-amber-400 animate-pulse'
                    : 'bg-[#8AB4F8] animate-pulse'
                  : status === 'connecting' || status === 'thinking'
                    ? 'bg-violet-400 animate-pulse'
                    : status === 'error'
                      ? 'bg-rose-500'
                      : 'bg-zinc-500'
            }`}
          />

          <div className="flex items-center p-0.5 rounded-full bg-black/35 border border-white/5">
            <button
              type="button"
              onClick={() => {
                setMode('grill_me');
                localStorage.setItem('lg_live_mode', 'grill_me');
              }}
              className={`flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                mode === 'grill_me'
                  ? 'bg-amber-500/25 text-amber-200'
                  : 'text-zinc-400 hover:text-white'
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
              className={`flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                mode === 'general'
                  ? 'bg-[#8AB4F8]/25 text-[#C5DCFF]'
                  : 'text-zinc-400 hover:text-white'
              }`}
              title="General conversational voice assistant"
            >
              <Sparkles className="w-3 h-3" />
              <span>General</span>
            </button>
          </div>

          <span className="hidden sm:inline-flex items-center gap-1 pl-1 pr-1.5 text-[11px] text-zinc-300 max-w-[170px] truncate">
            <FileCode2 className="w-3 h-3 text-[#8AB4F8] shrink-0" />
            <span className="truncate">{activeProjectName}</span>
          </span>
        </div>

        {/* Top-right floating controls */}
        <div className="pointer-events-auto relative flex items-center gap-2">
          {artifacts.length > 0 && !isArtifactVisible && (
            <button
              type="button"
              onClick={() => setIsArtifactVisible(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#1B2638]/85 hover:bg-[#23324A] backdrop-blur-xl border border-[#8AB4F8]/35 text-[11px] font-medium text-[#B4D0FC] transition-colors cursor-pointer shadow-lg"
              title="Re-open Live Artifact Stage"
            >
              <PanelRightOpen className="w-3.5 h-3.5" />
              <span>Artifacts ({artifacts.length})</span>
            </button>
          )}

          {/* Visual style switcher: Aura vs Holo Persona */}
          <div className="flex items-center p-0.5 rounded-full bg-[#101218]/65 backdrop-blur-xl border border-white/10 shadow-lg">
            <button
              type="button"
              onClick={() => {
                setVisualStyle('aura');
                localStorage.setItem('lg_live_visual', 'aura');
              }}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                visualStyle === 'aura'
                  ? 'bg-white/15 text-white'
                  : 'text-zinc-400 hover:text-white'
              }`}
              title="Liquid Sound-Reactive Aura"
            >
              <AudioLines className="w-3 h-3" />
              <span className="hidden sm:inline">Aura</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setVisualStyle('persona');
                localStorage.setItem('lg_live_visual', 'persona');
              }}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                visualStyle === 'persona'
                  ? 'bg-white/15 text-white'
                  : 'text-zinc-400 hover:text-white'
              }`}
              title="Holographic Talking Companion"
            >
              <UserRound className="w-3 h-3" />
              <span className="hidden sm:inline">Persona</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            className={`p-2 rounded-full backdrop-blur-xl border transition-colors cursor-pointer shadow-lg ${
              showSettings
                ? 'bg-white/15 border-white/25 text-white'
                : 'bg-[#101218]/65 border-white/10 text-zinc-300 hover:text-white hover:bg-[#1A1D26]/80'
            }`}
            title="Live Model, Voice & Sync Settings"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => void handleCloseLive()}
            className="p-2 rounded-full bg-[#101218]/65 backdrop-blur-xl border border-white/10 text-zinc-300 hover:text-white hover:bg-[#1A1D26]/80 transition-colors cursor-pointer shadow-lg"
            title="End & Save to Chat (Esc)"
          >
            <X className="w-4 h-4" />
          </button>

          {/* Compact Floating Settings Popover */}
          {showSettings && (
            <div className="absolute right-0 top-12 w-72 rounded-2xl bg-[#11131A]/95 backdrop-blur-2xl border border-white/12 p-4 shadow-2xl space-y-3 z-30">
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-zinc-400">
                  {isLocalMode ? 'Local Live Model (MiniCPM-o 4.5)' : 'Gemini Live Model'}
                </label>
                <select
                  value={effectiveModel}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (isLocalMode) {
                      setLocalLiveModel(val);
                      localStorage.setItem('lg_local_live_model_v3', val);
                    } else {
                      setLiveModel(val);
                      localStorage.setItem('lg_live_model_v2', val);
                    }
                  }}
                  className="w-full bg-black/50 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none cursor-pointer"
                >
                  {(isLocalMode ? LOCAL_LIVE_MODELS : LIVE_MODELS).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-zinc-400">
                  {isLocalMode ? 'Voice Reference' : 'Voice'}
                </label>
                <select
                  value={effectiveVoice}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (isLocalMode) {
                      const nextLocal: 'female' | 'male' = val === 'male' ? 'male' : 'female';
                      setLocalVoice(nextLocal);
                      localStorage.setItem('lg_local_live_voice', nextLocal);
                      localStorage.setItem('lg_local_live_gender', nextLocal);
                    } else {
                      setVoice(val);
                      localStorage.setItem('lg_live_voice', val);
                    }
                    if (avatarGenderPref !== 'auto' && isMaleVoiceName(val) !== (avatarGenderPref === 'male')) {
                      setAvatarGenderPref('auto');
                      localStorage.setItem('lg_live_avatar_gender', 'auto');
                    }
                  }}
                  className="w-full bg-black/50 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none cursor-pointer"
                >
                  {isLocalMode
                    ? LOCAL_LIVE_VOICES.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.label}
                        </option>
                      ))
                    : LIVE_VOICES.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-zinc-400">
                  Persona &amp; Avatar Gender
                </label>
                <select
                  value={avatarGenderPref}
                  onChange={(e) => {
                    const val = e.target.value as 'auto' | AvatarGender;
                    setAvatarGenderPref(val);
                    localStorage.setItem('lg_live_avatar_gender', val);
                    if (val === 'male' && !isMaleVoiceName(effectiveVoice)) {
                      if (isLocalMode) {
                        setLocalVoice('male');
                        localStorage.setItem('lg_local_live_voice', 'male');
                        localStorage.setItem('lg_local_live_gender', 'male');
                      } else {
                        setVoice('Puck');
                        localStorage.setItem('lg_live_voice', 'Puck');
                      }
                    } else if (val === 'female' && isMaleVoiceName(effectiveVoice)) {
                      if (isLocalMode) {
                        setLocalVoice('female');
                        localStorage.setItem('lg_local_live_voice', 'female');
                        localStorage.setItem('lg_local_live_gender', 'female');
                      } else {
                        setVoice('Aoede');
                        localStorage.setItem('lg_live_voice', 'Aoede');
                      }
                    }
                  }}
                  className="w-full bg-black/50 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none cursor-pointer"
                >
                  <option value="auto">
                    Auto (Matches Voice:{' '}
                    {resolvedAvatarGender === 'male' ? 'Male — Cranky Senior Dev' : 'Female — Senior Dev'})
                  </option>
                  <option value="female">Female — Senior Dev (Warm, Owns Code)</option>
                  <option value="male">Male — Cranky Senior Dev (Anti-AI-Slop)</option>
                </select>
              </div>

              {threadId && (
                <label className="flex items-center justify-between gap-2 pt-2 border-t border-white/10 text-xs text-zinc-300 cursor-pointer">
                  <span>Save transcript to chat on end</span>
                  <input
                    type="checkbox"
                    checked={syncToChat}
                    onChange={(e) => setSyncToChat(e.target.checked)}
                    className="accent-[#8AB4F8]"
                  />
                </label>
              )}

              <div className="text-[10.5px] font-mono text-zinc-500 pt-1">
                Active: {activeModelName} • {effectiveVoice}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Floating Whisper + Controls — shifts cleanly into left column when Artifact Stage is open */}
      <div
        className={`fixed left-0 bottom-5 z-20 flex flex-col items-center gap-2.5 px-4 pointer-events-none transition-all duration-500 ease-out ${
          isArtifactVisible ? 'right-0 md:right-[56%] lg:right-[58%]' : 'right-0'
        }`}
      >
        {/* Error / Fallback / Tool / Status Whispers */}
        {(errorMsg || status === 'error' || status === 'closed') && (
          <div className="pointer-events-auto inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-rose-950/80 backdrop-blur-xl border border-rose-500/35 text-rose-200 text-xs shadow-lg">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{errorMsg || 'Live session disconnected.'}</span>
            <button
              type="button"
              onClick={() => setReconnectNonce((n) => n + 1)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/10 hover:bg-white/20 text-white text-[11px] font-medium transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Reconnect</span>
            </button>
          </div>
        )}

        {fallbackNotice && (
          <div className="px-3 py-1 rounded-full bg-amber-950/75 backdrop-blur-xl border border-amber-500/30 text-amber-200 text-[11px]">
            {fallbackNotice}
          </div>
        )}

        {toolActivity && (
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#101218]/75 backdrop-blur-xl border border-white/10 text-[11px] text-zinc-200 shadow-lg">
            <FileCode2
              className={`w-3 h-3 ${
                toolActivity.status === 'running' ? 'text-[#8AB4F8] animate-pulse' : 'text-emerald-400'
              }`}
            />
            <span className="truncate max-w-[280px]">
              {toolActivity.summary || `Inspecting ${toolActivity.name}...`}
            </span>
          </div>
        )}

        {/* Quiet 1-line status whisper */}
        <div className="text-xs font-medium tracking-wide text-zinc-300/85 drop-shadow">
          {statusText}
        </div>

        {/* Ultra-clean starter nudges shown only before conversation begins */}
        {!hasEntries && mode === 'grill_me' && status === 'listening' && (
          <div className="pointer-events-auto flex flex-wrap justify-center gap-1.5 max-w-xl">
            {GRILL_STARTER_PROMPTS.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => sendTextTurn(chip)}
                className="px-3 py-1 rounded-full bg-[#101218]/65 hover:bg-white/12 backdrop-blur-xl border border-white/10 text-[11px] text-zinc-300 hover:text-white transition-colors cursor-pointer"
              >
                {chip}
              </button>
            ))}
          </div>
        )}

        {/* Discreet Optional Text Note Input (only when toggled) */}
        {showNoteInput && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendTextTurn(textDraft);
            }}
            className="pointer-events-auto flex items-center gap-2 w-full max-w-md bg-[#11131A]/90 backdrop-blur-2xl border border-white/15 rounded-full px-3.5 py-1.5 shadow-2xl"
          >
            <input
              type="text"
              autoFocus
              value={textDraft}
              onChange={(e) => setTextDraft(e.target.value)}
              placeholder="Paste a file path, symbol, or note..."
              className="flex-1 bg-transparent text-xs text-white placeholder:text-zinc-500 outline-none"
            />
            <button
              type="submit"
              disabled={!textDraft.trim() || status === 'connecting' || status === 'error' || status === 'closed'}
              className="p-1.5 rounded-full text-[#8AB4F8] hover:bg-white/10 disabled:opacity-35 transition-colors cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>
        )}

        {/* Floating Glass Call Dock */}
        <div className="pointer-events-auto flex items-center gap-2 bg-[#101218]/75 backdrop-blur-2xl border border-white/12 rounded-full px-3 py-2 shadow-2xl">
          <button
            type="button"
            onClick={() => setIsMuted((m) => !m)}
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium transition-colors cursor-pointer ${
              isMuted
                ? 'bg-rose-500/25 text-rose-200 border border-rose-500/35'
                : 'bg-white/8 hover:bg-white/14 text-white border border-transparent'
            }`}
            title={isMuted ? 'Unmute Mic' : 'Mute Mic'}
          >
            {isMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            <span className="hidden sm:inline">{isMuted ? 'Muted' : 'Mic'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              stopAllPlayback();
              try {
                if (wsRef.current?.readyState === WebSocket.OPEN) {
                  wsRef.current.send(JSON.stringify({ type: 'INTERRUPT' }));
                }
              } catch {}
              setStatus('listening');
            }}
            disabled={status !== 'speaking' && status !== 'thinking'}
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium transition-colors cursor-pointer ${
              status === 'speaking' || status === 'thinking'
                ? 'bg-amber-500/25 hover:bg-amber-500/35 border border-amber-400/40 text-amber-200'
                : 'bg-white/4 text-zinc-600 cursor-not-allowed border border-transparent'
            }`}
            title="Stop audio immediately (or speak / press Space)"
          >
            <Zap className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Interrupt</span>
          </button>

          <button
            type="button"
            onClick={() => setShowNoteInput((v) => !v)}
            className={`p-2 rounded-full transition-colors cursor-pointer ${
              showNoteInput
                ? 'bg-[#8AB4F8]/25 text-[#C5DCFF]'
                : 'bg-white/8 hover:bg-white/14 text-zinc-300 hover:text-white'
            }`}
            title="Paste a file path or silent note into the call"
          >
            <MessageSquare className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            className={`p-2 rounded-full transition-colors cursor-pointer ${
              isFullscreen
                ? 'bg-[#8AB4F8]/25 text-[#C5DCFF]'
                : 'bg-white/8 hover:bg-white/14 text-zinc-300 hover:text-white'
            }`}
            title={isFullscreen ? 'Exit Full Screen' : 'Enter Full Screen'}
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          {onHandoffToChat && hasEntries && (
            <button
              type="button"
              disabled={isSyncing}
              onClick={() => void handleSendToPlan()}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium bg-[#1D2D44]/85 hover:bg-[#253B59] border border-[#8AB4F8]/35 text-[#B4D0FC] transition-colors cursor-pointer"
              title="End call, save to chat, and turn brainstorm into a /plan"
            >
              <span>Send to /plan</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            disabled={isSyncing}
            onClick={() => void handleCloseLive()}
            className="flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white shadow-lg transition-colors cursor-pointer"
            title="End Live & Save Transcript to Chat"
          >
            <PhoneOff className="w-4 h-4" />
            <span>{isSyncing ? 'Saving...' : 'End Call'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
