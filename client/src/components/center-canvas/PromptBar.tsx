import React, { useState, useRef, useEffect } from 'react';
import {
  Image as ImageIcon,
  Zap,
  Square,
  Plus,
  ChevronDown,
  FileCode2,
  Folder,
  Plug,
  ShieldAlert,
  ArrowUp,
  Check,
  Target,
  Map,
  Sparkles,
  MessageSquareMore,
  Users,
  Globe,
  BookOpen,
  Minimize2,
  Clock,
  Trash2,
  Slash,
  Eye,
  RefreshCw,
  Wrench,
  ShieldCheck,
  Network,
  Palette,
  Download,
  Activity,
  Mic,
  MicOff,
  AudioLines,
  Loader2,
  Film,
  Wand2,
} from 'lucide-react';
import {
  useSessionStore,
  QueuedMessage,
  FileAttachmentItem,
  GOOGLE_MODEL_OPTIONS,
  getGoogleModelOption,
  isGoogleOrchestratorModel,
  GoogleModelId,
} from '../../store/useSessionStore';
import { useArtifactStore } from '../../store/useArtifactStore';
import { useTelemetryStore } from '../../store/useTelemetryStore';
import { ModelTier, ThinkingBudget, GoogleThinkingLevel } from '../../types/protocol';
import { MessageQueueList } from './MessageQueueList';
import { AttachmentStrip } from './AttachmentStrip';

interface PromptBarProps {
  onSend: (
    text: string,
    images?: string[],
    tierOverride?: ModelTier,
    thinkingBudgetOverride?: ThinkingBudget,
    attachments?: FileAttachmentItem[]
  ) => void;
  onTierChange?: (tier: ModelTier) => void;
  onStop?: () => void;
  onQueue?: (text: string, images?: string[], attachments?: FileAttachmentItem[]) => void;
  onInterruptAndSend?: (item: QueuedMessage) => void;
  onClearContext?: () => void;
  onOpenGoLive?: () => void;
}

const TIER_LABELS: Record<ModelTier, { name: string; sub: string }> = {
  high: { name: 'Qwen4 35B-A3B Unbound v1.4', sub: 'Unbound v1.4 Compact + PLE-Q8 + MTP + Vision • 131K' },
  medium: { name: 'Orchestrator - Qwen4 Unbound v1.4', sub: 'Think Once (Thinking ON) → Execute Fast (Thinking OFF)' },
  low: { name: 'Orchestrator - Qwen4 Unbound v1.4', sub: 'Think Once (Thinking ON) → Execute Fast (Thinking OFF)' },
  inkling: { name: 'Inkling 2 Mini', sub: 'Strata SQ-10 + DSpark + Vision • 100% VRAM' },
  inkling_orch: {
    name: 'Orchestrator - Inkling 2 Mini',
    sub: 'Think Fast (Thinking ON) → Execute Fast (Thinking OFF)',
  },
  senior_dev: {
    name: 'Orchestrator - Senior Dev 14B → Qwen4 Unbound v1.4',
    sub: 'Qwen 2.5 14B (Chat/Prose) → Qwen4 Unbound v1.4 (Code)',
  },
};

const BUDGET_LABELS: Record<ThinkingBudget, string> = {
  off: 'Off',
  fast: 'Fast',
  deep: 'Deep',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'X-High',
};

function isSmallInstalledOllama(m: { name: string; sizeGb: number; installed: boolean }): boolean {
  if (!m.installed) return false;
  const lower = m.name.toLowerCase();
  if (/embed|bge|nomic|rerank|dommymommy|qwen2\.5:14b/i.test(lower)) return false;
  if (m.sizeGb > 12) return false;
  if (/(^|[:\-_])(27b|30b|32b|34b|35b|70b|72b|110b|405b)\b/i.test(lower)) return false;
  return true;
}

const GOOGLE_THINKING_LEVELS: Record<string, GoogleThinkingLevel[]> = {
  'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'],
  'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
  'gemini-4-argon': ['low', 'medium', 'high'],
  'gemini-4-carbon': ['low', 'medium', 'high'],
  'gemini-3.8-flash': ['low', 'medium', 'high'],
};

const GOOGLE_LEVEL_LABELS: Record<GoogleThinkingLevel, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
};

function normalizeGoogleThinkingLevel(
  budget: ThinkingBudget,
  modelId: string
): GoogleThinkingLevel {
  const supported = GOOGLE_THINKING_LEVELS[modelId] || ['low', 'medium', 'high'];
  if (budget === 'xhigh') return supported.includes('xhigh') ? 'xhigh' : 'high';
  if (budget === 'high' || budget === 'deep') return 'high';
  if (budget === 'low' || budget === 'fast' || budget === 'off') return 'low';
  return 'medium';
}

export interface SlashCommandItem {
  command: string;
  title: string;
  description: string;
  badge: string;
  icon: React.ReactNode;
}

export const ANTIGRAVITY_SLASH_COMMANDS: SlashCommandItem[] = [
  {
    command: '/goal',
    title: 'Autonomous Goal Mode',
    description: 'Run a thorough, multi-step task with self-catching continuation until 100% achieved',
    badge: '50 steps',
    icon: <Target className="w-3.5 h-3.5 text-emerald-400 shrink-0" />,
  },
  {
    command: '/plan',
    title: 'Step-by-Step Architectural Plan',
    description: 'Design a structured implementation plan & sync to the Plan Workbench before coding',
    badge: 'Planner',
    icon: <Map className="w-3.5 h-3.5 text-[#60A5FA] shrink-0" />,
  },
  {
    command: '/boost',
    title: 'Deep Multi-Perspective & Verification',
    description: 'Engage goal-directed Deep Thinking, multi-angle analysis, and rigorous verification',
    badge: 'Deep Verify',
    icon: <Sparkles className="w-3.5 h-3.5 text-[#C084FC] shrink-0" />,
  },
  {
    command: '/grill-me',
    title: 'Interactive Design Interview',
    description: 'Align on requirements & resolve design trade-offs through focused questions first',
    badge: 'Interview',
    icon: <MessageSquareMore className="w-3.5 h-3.5 text-amber-400 shrink-0" />,
  },
  {
    command: '/swarm',
    title: 'Multi-Agent Swarm Board',
    description: 'Coordinate parallel specialist agents on a shared @mention board with live feed & roster',
    badge: 'Swarm',
    icon: <Network className="w-3.5 h-3.5 text-violet-400 shrink-0" />,
  },
  {
    command: '/teamwork',
    title: 'Autonomous Multi-Subagent Team',
    description: 'Coordinate Researcher, Architect, Builder, and QA Verifier subagents in sequence',
    badge: '4 Agents',
    icon: <Users className="w-3.5 h-3.5 text-cyan-400 shrink-0" />,
  },
  {
    command: '/browser',
    title: 'Headless Playwright Web Agent',
    description: 'Browse the web, inspect live pages, or scrape documentation with Playwright',
    badge: 'Web',
    icon: <Globe className="w-3.5 h-3.5 text-sky-400 shrink-0" />,
  },
  {
    command: '/learn',
    title: 'Persist Rule to Harness² Memory',
    description: 'Save a lesson, correction, or engineering pattern into .localgravity/harness/EXPERIENCE.md',
    badge: 'Memory',
    icon: <BookOpen className="w-3.5 h-3.5 text-pink-400 shrink-0" />,
  },
  {
    command: '/compact',
    title: 'Compact Context Window',
    description: 'Distill and compact conversation history to free up the model context window',
    badge: 'Context',
    icon: <Minimize2 className="w-3.5 h-3.5 text-teal-400 shrink-0" />,
  },
  {
    command: '/schedule',
    title: 'Schedule Recurring Automation',
    description: 'Design a recurring cron automation or scheduled background task',
    badge: 'Cron',
    icon: <Clock className="w-3.5 h-3.5 text-orange-400 shrink-0" />,
  },
  {
    command: '/vision',
    title: 'Strata Multimodal Vision & Screen Check',
    description: 'Inspect live desktop screen or verify Qwen4 35B-A3B Vision on Strata port 8080',
    badge: 'Vision',
    icon: <Eye className="w-3.5 h-3.5 text-indigo-400 shrink-0" />,
  },
  {
    command: '/restart',
    title: 'Self-Restart Central Brain',
    description: 'Signal Windows Taskbar Supervisor to gracefully restart the server & reload state',
    badge: 'Watchdog',
    icon: <RefreshCw className="w-3.5 h-3.5 text-emerald-400 shrink-0" />,
  },
  {
    command: '/lean',
    title: 'Pi Minimal-Core Fast Mode',
    description: 'Shrink system prompt & tool schemas and batch edits with run_code_batch',
    badge: 'Fast',
    icon: <Zap className="w-3.5 h-3.5 text-amber-400 shrink-0" />,
  },
  {
    command: '/reload',
    title: 'Hot-Reload Skills, Harness & MCP',
    description: 'Reload skills, .localgravity/harness/, MCP configs, and permissions live without restarting',
    badge: 'Hot Reload',
    icon: <RefreshCw className="w-3.5 h-3.5 text-cyan-400 shrink-0" />,
  },
  {
    command: '/comfy',
    title: 'ComfyUI Studio Fast Turn',
    description: 'Generate with 0-VRAM fast companion & selected workflow without GPU swap',
    badge: 'Studio',
    icon: <Palette className="w-3.5 h-3.5 text-fuchsia-400 shrink-0" />,
  },
  {
    command: '/image',
    title: 'Generate Image',
    description: 'Create an image using MOSS locally or Nano Banana 3 on Google',
    badge: 'Image',
    icon: <ImageIcon className="w-3.5 h-3.5 text-fuchsia-400 shrink-0" />,
  },
  {
    command: '/edit',
    title: 'Edit Last Image In-Place',
    description: 'Modify objects/details or split layers on the current image (Nano Banana 3 / Qwen Edit)',
    badge: 'Edit',
    icon: <Wand2 className="w-3.5 h-3.5 text-violet-400 shrink-0" />,
  },
  {
    command: '/video',
    title: 'Generate Video',
    description: 'Create video via Gemini Omni 1.2 Flash or MiniMax H3 Video',
    badge: 'Video',
    icon: <Film className="w-3.5 h-3.5 text-cyan-400 shrink-0" />,
  },
  {
    command: '/banana',
    title: 'Nano Banana 3 (Cloud Image/Layers)',
    description: 'Generate, edit, remove background, split RGBA layers, or vectorize to SVG',
    badge: 'Cloud',
    icon: <Sparkles className="w-3.5 h-3.5 text-amber-300 shrink-0" />,
  },
  {
    command: '/omni',
    title: 'Gemini Omni 1.2 Flash (Cloud Video)',
    description: 'Generate or animate 1080p video + audio from text or reference images',
    badge: 'Cloud',
    icon: <Film className="w-3.5 h-3.5 text-sky-400 shrink-0" />,
  },
  {
    command: '/moss',
    title: 'ComfyUI MOSS Image (Local)',
    description: 'Generate with local 25-step MOSS Image workflow',
    badge: 'Local',
    icon: <Palette className="w-3.5 h-3.5 text-fuchsia-400 shrink-0" />,
  },
  {
    command: '/zimage',
    title: 'ComfyUI Z-Image Turbo (Draft)',
    description: 'Ultra-fast 9-step local draft image generation',
    badge: 'Local',
    icon: <Zap className="w-3.5 h-3.5 text-emerald-400 shrink-0" />,
  },
  {
    command: '/krea',
    title: 'ComfyUI Krea 2 Spice Turbo',
    description: 'High-detail 8-step local ComfyUI image generation',
    badge: 'Local',
    icon: <Palette className="w-3.5 h-3.5 text-pink-400 shrink-0" />,
  },
  {
    command: '/h3',
    title: 'ComfyUI MiniMax H3 (Image/Video)',
    description: 'Heavy local MiniMax H3 workflow (auto-manages VRAM)',
    badge: 'Local',
    icon: <Palette className="w-3.5 h-3.5 text-indigo-400 shrink-0" />,
  },
  {
    command: '/export',
    title: 'Export Session Bundle',
    description: 'Download full conversation, tool logs, and artifacts as JSON or Markdown',
    badge: 'Export',
    icon: <Download className="w-3.5 h-3.5 text-sky-400 shrink-0" />,
  },
  {
    command: '/clear',
    title: 'Clear Conversation Thread',
    description: 'Immediately wipe messages in the current conversation thread',
    badge: 'Reset',
    icon: <Trash2 className="w-3.5 h-3.5 text-rose-400 shrink-0" />,
  },
];

export const PromptBar: React.FC<PromptBarProps> = ({
  onSend,
  onTierChange,
  onStop,
  onQueue,
  onInterruptAndSend,
  onClearContext,
  onOpenGoLive,
}) => {
  const {
    selectedTier,
    setSelectedTier,
    thinkingBudget,
    setThinkingBudget,
    executionPolicy,
    setExecutionPolicy,
    isGenerating: isGeneratingLegacy,
    activeTurn,
    brainProvider,
    selectedGoogleModel,
    setBrainProviderState,
    sessionId,
    apiBaseUrl,
    comfyConfig,
    comfyCapabilities,
    comfyApiUnsupported,
    comfySwitchingStatus,
    updateComfyConfigRemote,
    restartBrainRemote,
  } = useSessionStore();
  // Stop button / queue mode follow the authoritative server turn state.
  const isGenerating = activeTurn ? activeTurn.isActive : isGeneratingLegacy;

  const { workspaceFiles, setWorkspaceFiles } = useArtifactStore();
  const {
    mcpServers,
    tokensPerSec,
    lastGenTokPerSec,
    lastPromptEvalTokPerSec,
    lastPromptTokens,
    lastCompletionTokens,
    lastCacheTokens,
    lastLatencyMs,
    kvBudgetTokens,
    activeProfile,
  } = useTelemetryStore();

  const [input, setInput] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [attachments, setAttachments] = useState<FileAttachmentItem[]>([]);

  const formatFileSize = (bytes: number): string => {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
  };
  const [showMentionPopover, setShowMentionPopover] = useState(false);
  const [mentionFilter, setMentionFilter] = useState('');
  const [mentionSelectedIndex, setMentionSelectedIndex] = useState(0);
  const [showSlashPopover, setShowSlashPopover] = useState(false);
  const [slashFilter, setSlashFilter] = useState('');
  const [slashSelectedIndex, setSlashSelectedIndex] = useState(0);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [showModelMenu, setShowModelMenu] = useState(false);
  const [showBudgetMenu, setShowBudgetMenu] = useState(false);
  const [showAttachMenu, setShowAttachMenu] = useState(false);
  const [showTelemetryPopover, setShowTelemetryPopover] = useState(false);
  const [isDictating, setIsDictating] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [sttNotice, setSttNotice] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastCompositionEndAtRef = useRef<number | null>(null);
  const speechRecRef = useRef<any>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const sttNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flashSttNotice = (msg: string, durationMs = 3000) => {
    setSttNotice(msg);
    if (sttNoticeTimerRef.current) clearTimeout(sttNoticeTimerRef.current);
    sttNoticeTimerRef.current = setTimeout(() => {
      sttNoticeTimerRef.current = null;
      setSttNotice(null);
    }, durationMs);
  };

  useEffect(() => {
    const onPrefill = (e: Event) => {
      const text = (e as CustomEvent<{ text?: string }>).detail?.text;
      if (typeof text === 'string') {
        setInput(text);
        requestAnimationFrame(() => {
          textareaRef.current?.focus();
        });
      }
    };
    window.addEventListener('localgravity:prefill-prompt', onPrefill);
    return () => {
      window.removeEventListener('localgravity:prefill-prompt', onPrefill);
      if (sttNoticeTimerRef.current) clearTimeout(sttNoticeTimerRef.current);
    };
  }, []);

  // Close open popovers on outside click
  useEffect(() => {
    const hasOpenPopover =
      showMentionPopover ||
      showSlashPopover ||
      showModelMenu ||
      showBudgetMenu ||
      showAttachMenu ||
      showTelemetryPopover;
    if (!hasOpenPopover) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowMentionPopover(false);
        setShowSlashPopover(false);
        setShowModelMenu(false);
        setShowBudgetMenu(false);
        setShowAttachMenu(false);
        setShowTelemetryPopover(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [showMentionPopover, showSlashPopover, showModelMenu, showBudgetMenu, showAttachMenu, showTelemetryPopover]);

  useEffect(() => {
    return () => {
      try {
        speechRecRef.current?.stop?.();
      } catch {}
      try {
        if (mediaRecRef.current && mediaRecRef.current.state !== 'inactive') {
          mediaRecRef.current.stop();
        }
      } catch {}
    };
  }, []);

  // Fetch /api/workspace/files for @ mentions when opening @ menu if empty
  useEffect(() => {
    if (!showMentionPopover || workspaceFiles.length > 0) return;
    const wsPath = useSessionStore.getState().workspacePath || '.';
    fetch(`${apiBaseUrl}/api/workspace/files?root_path=${encodeURIComponent(wsPath)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (Array.isArray(data?.files)) {
          setWorkspaceFiles(data.files);
        }
      })
      .catch(() => {});
  }, [showMentionPopover, workspaceFiles.length, apiBaseUrl, setWorkspaceFiles]);

  useEffect(() => {
    if (textareaRef.current && !CSS.supports('field-sizing', 'content')) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 160)}px`;
    }
  }, [input]);

  const filteredSlashCommands = ANTIGRAVITY_SLASH_COMMANDS.filter(
    (c) =>
      c.command.toLowerCase().includes(slashFilter) ||
      c.title.toLowerCase().includes(slashFilter)
  );

  const handleInputChange = (val: string) => {
    setInput(val);

    const cursor = textareaRef.current?.selectionStart ?? val.length;
    const beforeCursor = val.slice(0, cursor);

    // Trigger `/` slash commands at start of prompt or mid-sentence after whitespace
    const slashMatch = beforeCursor.match(/(?:^|\s)\/([a-zA-Z0-9_-]*)$/);
    if (slashMatch) {
      setSlashFilter(slashMatch[1].toLowerCase());
      setSlashSelectedIndex(0);
      setShowSlashPopover(true);
      setShowMentionPopover(false);
      return;
    } else {
      setShowSlashPopover(false);
    }

    // Trigger `@` context mentions at start of prompt or mid-sentence after whitespace
    const atMatch = beforeCursor.match(/(?:^|\s)@([a-zA-Z0-9_./-]*)$/);
    if (atMatch) {
      setMentionFilter(atMatch[1].toLowerCase());
      setMentionSelectedIndex(0);
      setShowMentionPopover(true);
    } else {
      setShowMentionPopover(false);
    }
  };

  const selectSlashCommand = (cmd: SlashCommandItem) => {
    if (cmd.command === '/clear') {
      setInput('');
      setShowSlashPopover(false);
      onClearContext?.();
      return;
    }
    if (cmd.command === '/compact') {
      setInput('');
      setShowSlashPopover(false);
      onSend('/compact', undefined, selectedTier, thinkingBudget);
      return;
    }
    if (cmd.command === '/boost') {
      setThinkingBudget(brainProvider === 'google_ai_studio' ? 'deep' : 'xhigh');
    }

    const cursor = textareaRef.current?.selectionStart ?? input.length;
    const beforeCursor = input.slice(0, cursor);
    const afterCursor = input.slice(cursor);
    const replacedBefore = /(?:^|\s)\/([a-zA-Z0-9_-]*)$/.test(beforeCursor)
      ? beforeCursor.replace(/\/([a-zA-Z0-9_-]*)$/, `${cmd.command} `)
      : `${beforeCursor}${beforeCursor && !/\s$/.test(beforeCursor) ? ' ' : ''}${cmd.command} `;
    const nextVal = `${replacedBefore}${afterCursor.replace(/^\s+/, '')}`;
    setInput(nextVal);
    setShowSlashPopover(false);
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(replacedBefore.length, replacedBefore.length);
      }
    });
  };

  const insertMention = (token: string) => {
    const cursor = textareaRef.current?.selectionStart ?? input.length;
    const beforeCursor = input.slice(0, cursor);
    const afterCursor = input.slice(cursor);
    const replacedBefore = /(?:^|\s)@([a-zA-Z0-9_./-]*)$/.test(beforeCursor)
      ? beforeCursor.replace(/@([a-zA-Z0-9_./-]*)$/, `@${token} `)
      : `${beforeCursor}${beforeCursor && !/\s$/.test(beforeCursor) ? ' ' : ''}@${token} `;
    const nextVal = `${replacedBefore}${afterCursor.replace(/^\s+/, '')}`;
    setInput(nextVal);
    setShowMentionPopover(false);
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(replacedBefore.length, replacedBefore.length);
      }
    });
  };

  const addFile = (file: File) => {
    const isImg = file.type.startsWith('image/');
    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      if (!dataUrl) return;
      const item: FileAttachmentItem = {
        name: file.name,
        type: file.type || 'application/octet-stream',
        size: file.size,
        sizeHuman: formatFileSize(file.size),
        base64DataUrl: dataUrl,
        isImage: isImg,
      };
      setAttachments((prev) => [...prev, item]);
      if (isImg) {
        setImages((prev) => [...prev, dataUrl]);
      }
    };
    reader.readAsDataURL(file);
  };

  const addFiles = (files: FileList | File[]) => {
    Array.from(files).forEach(addFile);
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData.items;
    for (let i = 0; i < items.length; i++) {
      if (items[i].kind === 'file') {
        const file = items[i].getAsFile();
        if (file) addFile(file);
      }
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(false);
    const files = e.dataTransfer.files;
    if (files && files.length > 0) addFiles(files);
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      addFiles(e.target.files);
      e.target.value = ''; // allow re-attaching the same file later
    }
  };

  const handleEditInInput = (
    text: string,
    imgs?: string[],
    atts?: FileAttachmentItem[]
  ) => {
    setInput(text);
    if (atts && atts.length > 0) {
      setAttachments(atts);
      const derivedImages = atts
        .filter((a) => a.isImage || (a.type && a.type.startsWith('image/')))
        .map((a) => a.base64DataUrl || a.url)
        .filter((u): u is string => Boolean(u));
      setImages(derivedImages.length > 0 ? derivedImages : imgs || []);
    } else if (imgs && imgs.length > 0) {
      setImages(imgs);
      setAttachments(
        imgs.map((url, i) => ({
          name: `image-${i + 1}.png`,
          type: 'image/png',
          size: 0,
          base64DataUrl: url,
          url,
          isImage: true,
        }))
      );
    }
    textareaRef.current?.focus();
  };

  const handleSubmit = () => {
    const trimmed = input.trim();
    if (!trimmed && images.length === 0 && attachments.length === 0) return;

    if (trimmed.toLowerCase() === '/clear') {
      setInput('');
      setImages([]);
      setAttachments([]);
      setShowSlashPopover(false);
      onClearContext?.();
      return;
    }

    if (trimmed.toLowerCase().startsWith('/export')) {
      const fmt = trimmed.toLowerCase().includes('md') ? '?format=md' : '';
      const exportUrl = `${apiBaseUrl}/api/threads/${encodeURIComponent(sessionId)}/export${fmt}`;
      const a = document.createElement('a');
      a.href = exportUrl;
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setInput('');
      setShowSlashPopover(false);
      return;
    }

    if (isGenerating) {
      if (onQueue) {
        onQueue(
          trimmed,
          images.length > 0 ? images : undefined,
          attachments.length > 0 ? attachments : undefined
        );
        setInput('');
        setImages([]);
        setAttachments([]);
      }
      return;
    }

    const effectiveBudget: ThinkingBudget = /(?:^|\s)\/boost(?=\s|$)/i.test(trimmed)
      ? 'deep'
      : thinkingBudget;

    onSend(
      trimmed,
      images.length > 0 ? images : undefined,
      selectedTier,
      effectiveBudget,
      attachments.length > 0 ? attachments : undefined
    );
    setInput('');
    setImages([]);
    setAttachments([]);
    setShowMentionPopover(false);
    setShowSlashPopover(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (showSlashPopover && filteredSlashCommands.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashSelectedIndex((prev) => (prev + 1) % filteredSlashCommands.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashSelectedIndex(
          (prev) => (prev - 1 + filteredSlashCommands.length) % filteredSlashCommands.length
        );
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        const chosen = filteredSlashCommands[slashSelectedIndex] || filteredSlashCommands[0];
        if (chosen) {
          selectSlashCommand(chosen);
        }
        return;
      }
    }

    const visibleMentions = mentionCandidates.slice(0, 10);
    if (showMentionPopover && visibleMentions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionSelectedIndex((prev) => (prev + 1) % visibleMentions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionSelectedIndex(
          (prev) => (prev - 1 + visibleMentions.length) % visibleMentions.length
        );
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        const chosen = visibleMentions[mentionSelectedIndex] || visibleMentions[0];
        if (chosen) {
          insertMention(chosen.label);
        }
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (e.nativeEvent.isComposing) return;
      if (
        lastCompositionEndAtRef.current !== null &&
        Math.abs(e.nativeEvent.timeStamp - lastCompositionEndAtRef.current) < 50
      ) {
        return;
      }
      handleSubmit();
    } else if (e.key === 'Escape') {
      setShowMentionPopover(false);
      setShowSlashPopover(false);
      setShowModelMenu(false);
      setShowBudgetMenu(false);
      setShowAttachMenu(false);
    }
  };

  const handleSelectTier = (tier: ModelTier) => {
    setSelectedTier(tier);
    onTierChange?.(tier);
    if (comfyConfig.studioMode) {
      void updateComfyConfigRemote({ studioMode: false });
    }
    setShowModelMenu(false);
  };

  const handleSelectGoogleModel = async (modelId: GoogleModelId) => {
    setBrainProviderState({ selectedGoogleModel: modelId });
    if (!isGoogleOrchestratorModel(modelId)) {
      setThinkingBudget(normalizeGoogleThinkingLevel(thinkingBudget, modelId));
    }
    if (comfyConfig.studioMode) {
      void updateComfyConfigRemote({ studioMode: false });
    }
    setShowModelMenu(false);
    try {
      const res = await fetch(`${apiBaseUrl}/api/brain/provider`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selectedGoogleModel: modelId }),
      });
      if (res.ok) {
        const data = await res.json();
        setBrainProviderState(data);
      }
    } catch {}
  };

  const handleSelectOllamaModel = (modelName: string) => {
    setShowModelMenu(false);
    void updateComfyConfigRemote({
      studioMode: true,
      companionBrain: 'ollama_vision',
      ollamaModel: modelName,
    });
  };

  const isComfyOllamaMode =
    comfyConfig.studioMode &&
    (comfyConfig.companionBrain === 'ollama_vision' ||
      comfyCapabilities?.resolvedEffectiveBrain === 'ollama_vision');
  const activeComfyOllamaModel =
    comfyConfig.ollamaModel || comfyCapabilities?.resolvedOllamaModel || 'qwen3.5:4b';

  const smallOllamaModels = (() => {
    const installed = (comfyCapabilities?.ollamaModels || []).filter(isSmallInstalledOllama);
    const sorted = [...installed].sort((a, b) => {
      const score = (m: typeof a) =>
        (m.isVision ? 4 : 0) + (m.recommended ? 2 : 0) + (m.supportsTools ? 1 : 0);
      const diff = score(b) - score(a);
      return diff !== 0 ? diff : a.sizeGb - b.sizeGb;
    });
    if (sorted.length > 0) return sorted.slice(0, 4);
    return activeComfyOllamaModel
      ? [
          {
            name: activeComfyOllamaModel,
            sizeGb: 0,
            isVision: true,
            supportsTools: true,
            installed: true,
            hint: 'Co-resident Ollama model',
          },
        ]
      : [];
  })();

  const mentionCandidates = [
    { type: 'skill' as const, label: 'git-diff' },
    { type: 'skill' as const, label: 'problems' },
    { type: 'skill' as const, label: 'repo-map' },
    { type: 'skill' as const, label: 'session' },
    { type: 'rule' as const, label: 'rule:RULES.md' },
    { type: 'rule' as const, label: 'rule:ARCHITECTURE.md' },
    { type: 'rule' as const, label: 'rule:EXPERIENCE.md' },
    { type: 'skill' as const, label: 'skill:workspace_search' },
    { type: 'skill' as const, label: 'skill:git_workflow' },
    { type: 'skill' as const, label: 'skill:vision_grounding' },
    ...mcpServers.map((s) => ({ type: 'mcp' as const, label: `mcp:${s.name}` })),
    ...(workspaceFiles.length > 0
      ? workspaceFiles.slice(0, 25).map((f) => ({
          type: f.type === 'directory' ? ('folder' as const) : ('file' as const),
          label: f.path,
        }))
      : [
          { type: 'file' as const, label: 'README.md' },
          { type: 'file' as const, label: 'launch.mjs' },
          { type: 'file' as const, label: 'mcp_config.json' },
          { type: 'folder' as const, label: 'server/src' },
          { type: 'folder' as const, label: 'client/src' },
        ]),
  ].filter((c) => c.label.toLowerCase().includes(mentionFilter));

  const activeSlashCmd = ANTIGRAVITY_SLASH_COMMANDS.find((c) =>
    new RegExp(`(?:^|\\s)${c.command}(?=\\s|$)`, 'i').test(input)
  );

  const hasContent = Boolean(input.trim() || images.length > 0 || attachments.length > 0);

  const startBrowserSpeechFallback = () => {
    const SpeechRec =
      typeof window !== 'undefined'
        ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
        : null;
    if (!SpeechRec) {
      flashSttNotice('Speech recognition unavailable on this device', 3000);
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.continuous = true;
      rec.interimResults = false;
      rec.lang = 'en-US';
      rec.onresult = (event: any) => {
        let transcript = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) {
            transcript += event.results[i][0]?.transcript || '';
          }
        }
        const clean = transcript.trim();
        if (clean) {
          setInput((prev) => (prev ? `${prev.trimEnd()} ${clean}` : clean));
        }
      };
      rec.onerror = () => setIsDictating(false);
      rec.onend = () => setIsDictating(false);
      speechRecRef.current = rec;
      rec.start();
      setIsDictating(true);
    } catch {
      setIsDictating(false);
    }
  };

  const toggleDictation = async () => {
    if (isTranscribing) return;
    if (isDictating) {
      setIsDictating(false);
      try {
        speechRecRef.current?.stop?.();
      } catch {}
      try {
        if (mediaRecRef.current && mediaRecRef.current.state !== 'inactive') {
          mediaRecRef.current.stop();
        }
      } catch {}
      return;
    }

    const sttProvider =
      (typeof window !== 'undefined'
        ? window.localStorage.getItem('lg_stt_provider')
        : null) || 'auto';
    const whisperUrl =
      (typeof window !== 'undefined'
        ? window.localStorage.getItem('lg_whisper_url') ||
          window.localStorage.getItem('localgravity_stt_url')
        : null) || 'http://127.0.0.1:8178';
    const whisperModel =
      (typeof window !== 'undefined'
        ? window.localStorage.getItem('lg_whisper_model')
        : null) || 'whisper-1';

    if (
      sttProvider !== 'browser' &&
      typeof navigator !== 'undefined' &&
      navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== 'undefined'
    ) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const preferredMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : MediaRecorder.isTypeSupported('audio/webm')
            ? 'audio/webm'
            : '';
        const rec = preferredMime
          ? new MediaRecorder(stream, { mimeType: preferredMime })
          : new MediaRecorder(stream);
        const chunks: BlobPart[] = [];
        rec.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunks.push(ev.data);
        };
        rec.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          setIsDictating(false);
          if (chunks.length === 0) return;

          setIsTranscribing(true);
          try {
            const mimeType = rec.mimeType || 'audio/webm';
            const blob = new Blob(chunks, { type: mimeType });
            const buf = await blob.arrayBuffer();
            const bytes = new Uint8Array(buf);
            let binary = '';
            const chunkSize = 0x8000;
            for (let i = 0; i < bytes.length; i += chunkSize) {
              binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunkSize, bytes.length)));
            }
            const audioBase64 = btoa(binary);

            const res = await fetch(`${apiBaseUrl}/api/audio/transcribe`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                audioBase64,
                mimeType,
                provider: sttProvider,
                whisperUrl,
                whisperModel,
                sourceText: input.trim() || undefined,
                mode: 'smart',
              }),
            });

            if (res.ok) {
              const data = await res.json();
              if (data?.ok && typeof data.text === 'string') {
                const txt = data.text.trim();
                if (txt) {
                  setInput((prev) =>
                    data.mode === 'voice_edit' ? txt : prev ? `${prev.trimEnd()} ${txt}` : txt
                  );
                }
                return;
              }
              if (data?.fallbackToBrowser) {
                flashSttNotice(data.error || 'Server STT unavailable — try Browser Speech in Settings', 3500);
              }
            }
          } catch {
            flashSttNotice('Transcription request failed', 3000);
          } finally {
            setIsTranscribing(false);
          }
        };
        mediaRecRef.current = rec;
        rec.start();
        setIsDictating(true);
        return;
      } catch {
        // Fall through to browser speech if MediaRecorder fails
      }
    }

    startBrowserSpeechFallback();
  };

  return (
    <div
      ref={containerRef}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingOver(true);
      }}
      onDragLeave={() => setIsDraggingOver(false)}
      onDrop={handleDrop}
      className={`relative px-3.5 pt-3 pb-2.5 bg-[#1E1F22] border rounded-2xl shadow-lg space-y-2 shrink-0 transition-colors ${
        isDraggingOver
          ? 'border-[#8AB4F8] bg-[#8AB4F8]/5'
          : 'border-[#34363A] focus-within:border-[#4E5157]'
      }`}
    >
      {/* LocalGravity `/` Slash Commands Popover */}
      {showSlashPopover && filteredSlashCommands.length > 0 && (
        <div className="fixed sm:absolute inset-x-3 sm:inset-x-auto bottom-20 sm:bottom-full sm:left-3 sm:mb-2 sm:w-96 max-h-[60vh] overflow-y-auto bg-[#1B1B1E] border border-[#2E2E34] rounded-xl shadow-2xl p-1.5 z-50 space-y-0.5 select-none">
          <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-[#6E6E73] px-2.5 py-1">
            <span>LocalGravity Slash Commands</span>
            <span className="font-mono text-[9px] text-[#55555A]">↑↓ Navigate • Tab/Enter</span>
          </div>
          {filteredSlashCommands.map((item, idx) => {
            const isSelected = idx === slashSelectedIndex;
            return (
              <button
                key={item.command}
                type="button"
                onClick={() => selectSlashCommand(item)}
                onMouseEnter={() => setSlashSelectedIndex(idx)}
                className={`w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                  isSelected ? 'bg-[#28282E] text-[#E3E3E3]' : 'text-[#A0A0A6] hover:bg-[#232328]'
                }`}
              >
                <div className="mt-0.5">{item.icon}</div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[13px] font-semibold text-[#E3E3E3]">
                        {item.command}
                      </span>
                      <span className="text-[13px] text-[#9A9A9E]">{item.title}</span>
                    </div>
                    <span className="px-1.5 py-0.5 rounded bg-[#141417] border border-[#2C2C32] text-[10px] font-mono text-[#8E8E93] shrink-0">
                      {item.badge}
                    </span>
                  </div>
                  <div className="text-[12px] text-[#6E6E73] leading-snug mt-0.5 truncate">
                    {item.description}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* @file / @folder / @mcp Autocomplete Popover */}
      {showMentionPopover && mentionCandidates.length > 0 && (
        <div className="fixed sm:absolute inset-x-3 sm:inset-x-auto bottom-20 sm:bottom-full sm:left-3 sm:mb-2 sm:w-72 max-h-52 overflow-y-auto bg-[#1E1E20] border border-[#2E2E32] rounded-xl shadow-2xl p-1.5 z-40 space-y-0.5 select-none">
          <div className="text-[10px] font-medium uppercase tracking-wider text-[#6E6E73] px-2 py-1">
            Context Mentions
          </div>
          {mentionCandidates.slice(0, 10).map((item, idx) => {
            const isSelected = idx === mentionSelectedIndex;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => insertMention(item.label)}
                onMouseEnter={() => setMentionSelectedIndex(idx)}
                className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-mono text-left transition-colors ${
                  isSelected
                    ? 'bg-[#28282C] text-[#E3E3E3]'
                    : 'text-[#C4C7C5] hover:bg-[#28282C]/60'
                }`}
              >
                {item.type === 'mcp' ? (
                  <Plug className="w-3.5 h-3.5 text-[#C084FC] shrink-0" />
                ) : item.type === 'rule' ? (
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                ) : item.type === 'skill' ? (
                  <Wrench className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                ) : item.type === 'folder' ? (
                  <Folder className="w-3.5 h-3.5 text-[#FBBF24] shrink-0" />
                ) : (
                  <FileCode2 className="w-3.5 h-3.5 text-[#60A5FA] shrink-0" />
                )}
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Queued Messages List */}
      <MessageQueueList
        onInterruptAndSend={(item) => onInterruptAndSend?.(item)}
        onEditInInput={handleEditInInput}
      />

      {/* Active Slash Command Indicator Pill */}
      {activeSlashCmd && (
        <div className="flex items-center justify-between px-2.5 py-1 rounded-lg bg-[#151518] border border-[#2A2A30] text-xs select-none">
          <div className="flex items-center gap-1.5 min-w-0">
            {activeSlashCmd.icon}
            <span className="font-mono font-semibold text-[#E3E3E3]">
              {activeSlashCmd.command}
            </span>
            <span className="text-[#6E6E73]">•</span>
            <span className="text-[11px] text-[#9A9A9E] truncate">{activeSlashCmd.title}</span>
          </div>
          <span className="text-[10px] font-mono text-emerald-400 shrink-0 ml-2">
            {activeSlashCmd.badge}
          </span>
        </div>
      )}

      {/* Attached Files & Screenshots Tray */}
      <AttachmentStrip
        attachments={attachments}
        formatFileSize={formatFileSize}
        onRemoveAttachment={(idx) => {
          const nextAttachments = attachments.filter((_, i) => i !== idx);
          setAttachments(nextAttachments);
          setImages(
            nextAttachments
              .filter((a) => a.isImage || (a.type && a.type.startsWith('image/')))
              .map((a) => a.base64DataUrl || a.url)
              .filter((u): u is string => Boolean(u))
          );
        }}
      />

      {/* Multi-line Prompt Input */}
      <textarea
        ref={textareaRef}
        rows={1}
        value={input}
        onChange={(e) => handleInputChange(e.target.value)}
        onCompositionEnd={(e) => {
          lastCompositionEndAtRef.current = e.nativeEvent.timeStamp;
        }}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        placeholder="Ask anything, @ to mention, / for actions"
        className="auto-fit-textarea bg-transparent resize-none outline-none text-[15.5px] sm:text-[16.5px] text-[#E8EAED] placeholder:text-[#80868B] font-sans leading-relaxed"
      />

      {/* Bottom Toolbar inside Composer (LocalGravity layout) */}
      <div className="flex items-center justify-between pt-1 gap-1 sm:gap-2 select-none">
        {/* Left side: + button, / Slash button, Model Dropdown, Thinking Budget Dropdown */}
        <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 flex-1">
          <input
            ref={fileInputRef}
            type="file"
            accept="*/*"
            multiple
            onChange={handleImageUpload}
            className="hidden"
          />

          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShowAttachMenu((v) => !v);
                setShowMentionPopover(false);
                setShowSlashPopover(false);
              }}
              className="p-1.5 rounded-md text-[#9AA0A6] hover:text-[#E8EAED] hover:bg-[#282A2E] transition-colors"
              title="Add photos, files, or context (@file / @mcp)"
            >
              <Plus className="w-4 h-4" />
            </button>

            {showAttachMenu && (
              <div className="absolute bottom-full left-0 mb-1.5 w-60 bg-[#1E1E20] border border-[#2E2E32] rounded-xl shadow-2xl p-1 z-50 space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setShowAttachMenu(false);
                    fileInputRef.current?.click();
                  }}
                  className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left text-xs text-[#E3E3E3] hover:bg-[#282A2E] transition-colors"
                >
                  <ImageIcon className="w-4 h-4 text-sky-400 shrink-0" />
                  <span>Attach photos or files</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowAttachMenu(false);
                    setInput((prev) =>
                      prev.endsWith('@') ? prev : prev.length === 0 || /\s$/.test(prev) ? `${prev}@` : `${prev} @`
                    );
                    setMentionFilter('');
                    setShowMentionPopover(true);
                    setShowSlashPopover(false);
                    textareaRef.current?.focus();
                  }}
                  className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left text-xs text-[#E3E3E3] hover:bg-[#282A2E] transition-colors"
                >
                  <FileCode2 className="w-4 h-4 text-violet-400 shrink-0" />
                  <span>Mention context (@file / @mcp)</span>
                </button>

                <p className="px-2.5 py-1 text-[10px] leading-snug text-[#6E6E73]">
                  Images go to vision; code &amp; text files are inlined into your prompt. Paste or drag-drop also works.
                </p>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              const nextOpen = !showSlashPopover;
              if (nextOpen && !/(?:^|\s)\/$/.test(input)) {
                setInput((prev) =>
                  prev.length === 0 || /\s$/.test(prev) ? `${prev}/` : `${prev} /`
                );
              }
              setSlashFilter('');
              setSlashSelectedIndex(0);
              setShowSlashPopover(nextOpen);
              setShowMentionPopover(false);
              textareaRef.current?.focus();
            }}
            className="inline-flex p-1.5 rounded-md text-[#9AA0A6] hover:text-[#E8EAED] hover:bg-[#282A2E] transition-colors shrink-0"
            title="Slash Commands (/goal, /plan, /boost, /teamwork, /swarm...)"
          >
            <Slash className="w-3.5 h-3.5" />
          </button>

          {/* Model Tier Pill (Strata, Google AI Studio, or Direct ComfyUI Ollama Vision) */}
          <div className="relative flex items-center gap-1 min-w-0">
            <button
              type="button"
              onClick={() => {
                setShowModelMenu(!showModelMenu);
                setShowBudgetMenu(false);
              }}
              title={comfySwitchingStatus || undefined}
              className={`flex items-center gap-1 sm:gap-1.5 min-w-0 max-w-full px-2 sm:px-3 py-1 rounded-full text-xs font-medium border transition-all ${
                comfyConfig.studioMode
                  ? 'text-violet-100 bg-violet-950/60 border-violet-500/50 hover:bg-violet-900/70'
                  : 'text-[#E8EAED] bg-[#222327] border-[#34363B] hover:bg-[#2A2B30] hover:border-[#42444A]'
              }`}
            >
              {comfySwitchingStatus ? (
                <RefreshCw className="w-3 h-3 text-violet-300 animate-spin shrink-0" />
              ) : (
                comfyConfig.studioMode && <Palette className="w-3 h-3 text-fuchsia-300 shrink-0" />
              )}
              <span className="truncate max-w-[96px] sm:max-w-[200px]">
                {comfySwitchingStatus
                  ? comfySwitchingStatus
                  : comfyConfig.studioMode
                    ? comfyConfig.companionBrain === 'gemini_flash'
                      ? 'Gemini 3.8 Flash'
                      : comfyConfig.companionBrain === 'gemma4_litert'
                        ? 'Gemma 4 E4B'
                        : comfyConfig.companionBrain === 'strata'
                          ? 'Qwen4 Unbound v1.4'
                          : activeComfyOllamaModel
                    : brainProvider === 'google_ai_studio'
                      ? getGoogleModelOption(selectedGoogleModel).name
                      : TIER_LABELS[selectedTier].name}
              </span>
              <ChevronDown className="w-3 h-3 text-[#9AA0A6] shrink-0" />
            </button>

            {comfyApiUnsupported && (
              <button
                type="button"
                onClick={() => void restartBrainRemote()}
                className="flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium bg-amber-950/70 border border-amber-500/40 text-amber-200 hover:bg-amber-900/70 transition-colors cursor-pointer shrink-0"
                title="Central Brain server is outdated (404 on /api/comfyui/config). Click to restart Central Brain."
              >
                <RefreshCw className="w-3 h-3 text-amber-300" />
                <span>Restart Brain</span>
              </button>
            )}

            {showModelMenu && (
              <div className="fixed sm:absolute inset-x-3 sm:inset-x-auto bottom-20 sm:bottom-full sm:left-0 sm:mb-1.5 sm:w-80 bg-[#1E1E20] border border-[#2E2E32] rounded-xl shadow-2xl p-1.5 z-50 space-y-0.5 max-h-[70vh] overflow-y-auto">
                <div className="grid grid-cols-2 gap-1 p-1 mb-1 rounded-lg bg-[#141518] border border-[#2A2B30]">
                  <button
                    type="button"
                    onClick={() => {
                      setBrainProviderState({ provider: 'strata' });
                      void fetch(`${apiBaseUrl}/api/brain/provider`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ provider: 'strata' }),
                      }).catch(() => {});
                    }}
                    className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                      brainProvider !== 'google_ai_studio'
                        ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                        : 'text-[#8E8E93] hover:text-[#E3E3E3]'
                    }`}
                  >
                    Local GPU
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBrainProviderState({ provider: 'google_ai_studio' });
                      void fetch(`${apiBaseUrl}/api/brain/provider`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ provider: 'google_ai_studio' }),
                      }).catch(() => {});
                    }}
                    className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                      brainProvider === 'google_ai_studio'
                        ? 'bg-sky-500/20 text-sky-200 border border-sky-500/40'
                        : 'text-[#8E8E93] hover:text-[#E3E3E3]'
                    }`}
                  >
                    Google AI
                  </button>
                </div>
                <div className="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-300/90">
                  Chat & Coding
                </div>
                {brainProvider === 'google_ai_studio' ? (
                  GOOGLE_MODEL_OPTIONS.map((opt) => {
                    const isActive = !comfyConfig.studioMode && selectedGoogleModel === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleSelectGoogleModel(opt.id)}
                        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors ${
                          isActive
                            ? 'bg-[#28282C] text-[#E3E3E3]'
                            : 'text-[#9A9A9E] hover:bg-[#242428] hover:text-[#E3E3E3]'
                        }`}
                      >
                        <div className="min-w-0 pr-2">
                          <div className="font-medium truncate">{opt.name}</div>
                          <div className="text-[10px] text-sky-400 font-mono truncate">{opt.sub}</div>
                        </div>
                        {isActive && <Check className="w-3.5 h-3.5 text-sky-400 shrink-0" />}
                      </button>
                    );
                  })
                ) : (
                  (['high', 'medium', 'inkling', 'inkling_orch', 'senior_dev'] as ModelTier[]).map((tier) => {
                    const isActive = !comfyConfig.studioMode && selectedTier === tier;
                    return (
                      <button
                        key={tier}
                        type="button"
                        onClick={() => handleSelectTier(tier)}
                        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors ${
                          isActive
                            ? 'bg-[#28282C] text-[#E3E3E3]'
                            : 'text-[#9A9A9E] hover:bg-[#242428] hover:text-[#E3E3E3]'
                        }`}
                      >
                        <div className="min-w-0 pr-2">
                          <div className="font-medium truncate">{TIER_LABELS[tier].name}</div>
                          <div className="text-[10px] text-emerald-400 font-mono truncate">{TIER_LABELS[tier].sub}</div>
                        </div>
                        {isActive && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
                      </button>
                    );
                  })
                )}

                <div className="my-1 border-t border-[#2E2E32]" />
                <div className="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-violet-300/90 flex items-center justify-between">
                  <span>Ollama (Small & Fast)</span>
                  <span className="font-mono text-[9px] text-[#7E828A]">Co-Resident</span>
                </div>
                {smallOllamaModels.map((om) => {
                  const isActive = comfyConfig.studioMode && activeComfyOllamaModel === om.name;
                  const meta = [
                    om.sizeGb > 0 ? `${om.sizeGb.toFixed(1)} GB` : null,
                    om.isVision ? 'Vision' : null,
                    om.supportsTools ? 'Tools' : null,
                  ]
                    .filter(Boolean)
                    .join(' • ');
                  return (
                    <button
                      key={om.name}
                      type="button"
                      onClick={() => handleSelectOllamaModel(om.name)}
                      className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors ${
                        isActive
                          ? 'bg-violet-950/60 text-violet-100 border border-violet-500/30'
                          : 'text-[#9A9A9E] hover:bg-[#242428] hover:text-[#E3E3E3]'
                      }`}
                    >
                      <div className="min-w-0 pr-2">
                        <div className="font-medium truncate">{om.name}</div>
                        <div className="text-[10px] text-violet-300/80 font-mono truncate">
                          {meta || om.hint || 'Lightweight Local Model'}
                        </div>
                      </div>
                      {isActive && <Check className="w-3.5 h-3.5 text-violet-400 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Thinking Effort Dropdown (hidden for Google/Strata Orchestrators and fast ComfyUI Ollama Vision) */}
          {!isComfyOllamaMode && !((brainProvider === 'google_ai_studio' && isGoogleOrchestratorModel(selectedGoogleModel)) || (brainProvider !== 'google_ai_studio' && (selectedTier === 'medium' || selectedTier === 'low' || selectedTier === 'inkling_orch' || selectedTier === 'senior_dev'))) && (() => {
            const isGoogle = brainProvider === 'google_ai_studio';
            const googleLevels =
              GOOGLE_THINKING_LEVELS[selectedGoogleModel] || ['low', 'medium', 'high'];
            const activeGoogleLevel = isGoogle
              ? normalizeGoogleThinkingLevel(thinkingBudget, selectedGoogleModel)
              : null;
            const localBudget: ThinkingBudget =
              thinkingBudget === 'fast'
                ? 'low'
                : thinkingBudget === 'deep'
                  ? 'xhigh'
                  : thinkingBudget;
            const buttonLabel = isGoogle && activeGoogleLevel
              ? GOOGLE_LEVEL_LABELS[activeGoogleLevel]
              : BUDGET_LABELS[localBudget] || 'High';

            return (
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setShowBudgetMenu(!showBudgetMenu);
                    setShowModelMenu(false);
                  }}
                  className="flex items-center gap-0.5 sm:gap-1 px-1.5 sm:px-2 py-1 rounded-md text-xs text-[#9AA0A6] hover:text-[#E3E3E3] hover:bg-[#28282C] transition-colors whitespace-nowrap"
                  title={isGoogle ? 'Thinking Level' : 'Qwen4 Thinking Effort'}
                >
                  <span>{buttonLabel}</span>
                  <ChevronDown className="w-3 h-3" />
                </button>

                {showBudgetMenu && (
                  <div className="fixed sm:absolute inset-x-3 sm:inset-x-auto bottom-20 sm:bottom-full sm:right-0 sm:mb-1.5 sm:w-44 bg-[#1E1E20] border border-[#2E2E32] rounded-xl shadow-2xl p-1 z-50 space-y-0.5">
                    {isGoogle
                      ? googleLevels.map((lvl) => (
                          <button
                            key={lvl}
                            type="button"
                            onClick={() => {
                              setThinkingBudget(lvl);
                              setShowBudgetMenu(false);
                            }}
                            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors ${
                              activeGoogleLevel === lvl
                                ? 'bg-[#28282C] text-[#E3E3E3]'
                                : 'text-[#9A9A9E] hover:bg-[#242428] hover:text-[#E3E3E3]'
                            }`}
                          >
                            <span>{GOOGLE_LEVEL_LABELS[lvl]}</span>
                            {activeGoogleLevel === lvl && (
                              <Check className="w-3.5 h-3.5 text-[#E3E3E3]" />
                            )}
                          </button>
                        ))
                      : (['off', 'low', 'high', 'xhigh'] as ThinkingBudget[]).map((b) => (
                          <button
                            key={b}
                            type="button"
                            onClick={() => {
                              setThinkingBudget(b);
                              setShowBudgetMenu(false);
                            }}
                            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors ${
                              localBudget === b
                                ? 'bg-[#28282C] text-[#E3E3E3]'
                                : 'text-[#9A9A9E] hover:bg-[#242428] hover:text-[#E3E3E3]'
                            }`}
                          >
                            <span>{BUDGET_LABELS[b]}</span>
                            {localBudget === b && (
                              <Check className="w-3.5 h-3.5 text-[#E3E3E3]" />
                            )}
                          </button>
                        ))}
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        {/* Right side: Telemetry Pill, Turbo / Policy Toggle, Voice Mic, Image Upload, Send / Stop Button */}
        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          {/* Live Inference Telemetry Pill */}
          {(() => {
            const genRate = lastGenTokPerSec || tokensPerSec || 0;
            const kvBudget = kvBudgetTokens || (brainProvider === 'google_ai_studio' ? 1048576 : 131072);
            const promptToks = lastPromptTokens || 0;
            const kvPct = kvBudget > 0 ? Math.round((promptToks / kvBudget) * 100) : 0;
            const kvWarn = kvPct >= 85;
            return (
              <div className="relative hidden md:block shrink-0">
                <button
                  type="button"
                  onClick={() => setShowTelemetryPopover((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-mono transition-colors ${
                    kvWarn
                      ? 'bg-amber-950/50 text-amber-300 border border-amber-500/30 hover:bg-amber-950/70'
                      : 'text-[#8E8E93] hover:text-[#E3E3E3] hover:bg-[#28282C]'
                  }`}
                  title="Live Inference & KV Cache Telemetry"
                >
                  <Activity className="w-3 h-3 text-emerald-400 shrink-0" />
                  <span>{genRate > 0 ? `${genRate.toFixed(0)} t/s` : 'Standby'}</span>
                  {promptToks > 0 && (
                    <span className="text-[10px] text-[#6E6E73]">
                      · KV {kvPct}%
                    </span>
                  )}
                </button>

                {showTelemetryPopover && (
                  <div className="absolute bottom-full right-0 mb-1.5 w-64 bg-[#1E1E20] border border-[#2E2E32] rounded-xl shadow-2xl p-3 z-50 text-xs space-y-1.5">
                    <div className="flex items-center justify-between text-[#E8EAED] font-medium pb-1 border-b border-[#2A2B30]">
                      <span>Inference Telemetry</span>
                      <span className="text-[10px] font-mono text-emerald-400">
                        {activeProfile || 'active'}
                      </span>
                    </div>
                    <div className="flex justify-between text-[#9AA0A6]">
                      <span>Generation Speed</span>
                      <span className="font-mono text-[#E8EAED]">{genRate.toFixed(1)} tok/s</span>
                    </div>
                    <div className="flex justify-between text-[#9AA0A6]">
                      <span>Prompt Eval Speed</span>
                      <span className="font-mono text-[#E8EAED]">
                        {lastPromptEvalTokPerSec ? `${lastPromptEvalTokPerSec.toFixed(1)} tok/s` : '—'}
                      </span>
                    </div>
                    <div className="flex justify-between text-[#9AA0A6]">
                      <span>Last Prompt / KV Cap</span>
                      <span className="font-mono text-[#E8EAED]">
                        {promptToks.toLocaleString()} / {kvBudget.toLocaleString()} ({kvPct}%)
                      </span>
                    </div>
                    <div className="flex justify-between text-[#9AA0A6]">
                      <span>KV Prefix Cache</span>
                      <span className="font-mono text-emerald-300">
                        {lastCacheTokens && promptToks > 0
                          ? `${lastCacheTokens.toLocaleString()} tok (${Math.min(100, Math.round((lastCacheTokens / promptToks) * 100))}%)`
                          : lastCacheTokens
                            ? `${lastCacheTokens.toLocaleString()} tok`
                            : '—'}
                      </span>
                    </div>
                    <div className="flex justify-between text-[#9AA0A6]">
                      <span>Last Completion</span>
                      <span className="font-mono text-[#E8EAED]">
                        {(lastCompletionTokens || 0).toLocaleString()} tok
                      </span>
                    </div>
                    <div className="flex justify-between text-[#9AA0A6]">
                      <span>Last Step Latency</span>
                      <span className="font-mono text-[#E8EAED]">
                        {lastLatencyMs ? `${(lastLatencyMs / 1000).toFixed(2)}s` : '—'}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          <button
            type="button"
            onClick={() =>
              setExecutionPolicy(
                executionPolicy === 'always_proceed' ? 'request_review' : 'always_proceed'
              )
            }
            className={`hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs transition-colors ${
              executionPolicy === 'always_proceed'
                ? 'text-[#9A9A9E] hover:text-[#E3E3E3] hover:bg-[#28282C]'
                : 'text-amber-400 bg-amber-500/10 hover:bg-amber-500/20'
            }`}
            title={
              executionPolicy === 'always_proceed'
                ? 'Execution Policy (Turbo Guidance): Instructs the agent to proceed autonomously without pausing for plan review'
                : 'Execution Policy (Review Guidance): Guides the agent to present an implementation plan and request review before major edits'
            }
          >
            {executionPolicy === 'always_proceed' ? (
              <>
                <Zap className="w-3 h-3" />
                <span>Turbo</span>
              </>
            ) : (
              <>
                <ShieldAlert className="w-3 h-3" />
                <span>Plan Review</span>
              </>
            )}
          </button>

          {sttNotice && (
            <span className="hidden md:inline-block text-[10.5px] text-amber-300/90 max-w-[160px] truncate">
              {sttNotice}
            </span>
          )}

          {onOpenGoLive && (
            <button
              type="button"
              onClick={onOpenGoLive}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-300 text-[11.5px] font-medium transition-colors cursor-pointer shrink-0"
              title={
                brainProvider === 'google_ai_studio'
                  ? 'Go Live — Gemini 4 Live Voice Takeover'
                  : 'Go Live — Local Voice-to-Voice (MiniCPM-o 4.5)'
              }
            >
              <AudioLines className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Live</span>
            </button>
          )}

          <button
            type="button"
            disabled={isTranscribing}
            onClick={() => void toggleDictation()}
            className={`inline-flex p-1.5 rounded-md transition-colors cursor-pointer ${
              isDictating
                ? 'bg-rose-500/20 text-rose-400 animate-pulse'
                : isTranscribing
                  ? 'bg-[#8AB4F8]/15 text-[#8AB4F8]'
                  : 'text-[#8E8E93] hover:text-[#E3E3E3] hover:bg-[#28282C]'
            }`}
            title={
              isTranscribing
                ? 'Transcribing audio (Gemini 3.5 Transcribe / Whisper)...'
                : isDictating
                  ? 'Stop Recording & Transcribe'
                  : 'Talk to Text (Gemini 3.5 Transcribe / Whisper / Browser)'
            }
          >
            {isTranscribing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : isDictating ? (
              <MicOff className="w-3.5 h-3.5" />
            ) : (
              <Mic className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="hidden sm:inline-flex p-1.5 rounded-md text-[#8E8E93] hover:text-[#E3E3E3] hover:bg-[#28282C] transition-colors"
            title="Attach Image or Screenshot"
          >
            <ImageIcon className="w-3.5 h-3.5" />
          </button>

          {isGenerating && (
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onStop?.();
              }}
              className="w-8 h-8 rounded-full bg-[#DC2626] hover:bg-[#EF4444] active:bg-[#B91C1C] text-white flex items-center justify-center transition-colors shadow-md cursor-pointer select-none animate-pulse"
              title="Stop Generation Immediately"
              aria-label="Stop Generation"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          )}
          {(!isGenerating || hasContent) && (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!hasContent}
              className={`w-8 h-8 rounded-full flex items-center justify-center transition-all shrink-0 ${
                hasContent
                  ? 'bg-white hover:bg-[#F1F3F4] text-[#101114] cursor-pointer shadow-md'
                  : 'bg-[#282A2E] text-[#5F6368] cursor-not-allowed border border-[#3C4044]'
              }`}
              title={isGenerating ? 'Queue Follow-Up Prompt' : 'Send Prompt (Enter)'}
            >
              <ArrowUp className="w-4 h-4 stroke-[2.25]" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
