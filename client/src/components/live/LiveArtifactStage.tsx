import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import {
  FileCode2,
  FileText,
  Image as ImageIcon,
  Film,
  FileType2,
  Globe,
  X,
  Copy,
  Check,
  ExternalLink,
  Wand2,
  Shapes,
  Download,
} from 'lucide-react';
import {
  LiveImageEditor,
  type LiveImageLayer,
  type LiveLayerCommand,
} from './LiveImageEditor';

export type { LiveImageLayer, LiveLayerCommand };

export interface LiveArtifactItem {
  id: string;
  title: string;
  kind: 'code' | 'markdown' | 'image' | 'video' | 'pdf' | 'html' | 'svg';
  content?: string;
  svgContent?: string;
  url?: string;
  filePath?: string;
  startLine?: number;
  endLine?: number;
  language?: string;
  interactionId?: string;
  layers?: LiveImageLayer[];
  updatedAt: number;
}

interface LiveArtifactStageProps {
  artifacts: LiveArtifactItem[];
  activeId: string | null;
  isVisible: boolean;
  apiBaseUrl: string;
  threadId?: string;
  lastLayerCommand?: LiveLayerCommand | null;
  onSelect: (id: string) => void;
  onClose: () => void;
  onUpdateArtifact?: (id: string, patch: Partial<LiveArtifactItem>) => void;
}

function resolveArtifactUrl(url: string | undefined, apiBaseUrl: string): string {
  if (!url) return '';
  if (url.startsWith('/')) {
    return `${apiBaseUrl.replace(/\/+$/, '')}${url}`;
  }
  return url;
}

function kindIcon(kind: LiveArtifactItem['kind']) {
  switch (kind) {
    case 'code':
      return <FileCode2 className="w-3.5 h-3.5 text-[#8AB4F8] shrink-0" />;
    case 'image':
      return <ImageIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
    case 'video':
      return <Film className="w-3.5 h-3.5 text-cyan-400 shrink-0" />;
    case 'pdf':
      return <FileType2 className="w-3.5 h-3.5 text-rose-400 shrink-0" />;
    case 'html':
      return <Globe className="w-3.5 h-3.5 text-amber-400 shrink-0" />;
    case 'svg':
      return <Shapes className="w-3.5 h-3.5 text-fuchsia-400 shrink-0" />;
    default:
      return <FileText className="w-3.5 h-3.5 text-violet-300 shrink-0" />;
  }
}

export const LiveArtifactStage: React.FC<LiveArtifactStageProps> = ({
  artifacts,
  activeId,
  isVisible,
  apiBaseUrl,
  threadId,
  lastLayerCommand,
  onSelect,
  onClose,
  onUpdateArtifact,
}) => {
  const [copied, setCopied] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const active =
    artifacts.find((a) => a.id === activeId) || artifacts[0] || null;
  const resolvedUrl = resolveArtifactUrl(active?.url, apiBaseUrl);
  const prevLayersCountRef = useRef<{ id: string | null; count: number }>({
    id: null,
    count: 0,
  });

  useEffect(() => {
    const id = active?.id || null;
    const count = active?.layers?.length || 0;
    const prev = prevLayersCountRef.current;
    if (id !== prev.id) {
      prevLayersCountRef.current = { id, count };
      if (count > 0) setIsEditing(true);
    } else if (prev.count === 0 && count > 0) {
      prevLayersCountRef.current = { id, count };
      setIsEditing(true);
    } else {
      prevLayersCountRef.current = { id, count };
    }
  }, [active?.id, active?.layers?.length]);

  const showImageEditor = active?.kind === 'image' && Boolean(resolvedUrl) && isEditing;

  const handleCopy = async () => {
    const payload = active?.content || active?.svgContent || resolvedUrl || '';
    if (!payload) return;
    try {
      await navigator.clipboard.writeText(payload);
      setCopied(true);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null;
        setCopied(false);
      }, 1800);
    } catch {}
  };

  const triggerDownloadLink = (href: string, filename: string) => {
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleDownload = async () => {
    if (!active) return;

    const rawBase = active.filePath
      ? active.filePath.split(/[\\/]/).pop() || active.title
      : active.title;
    const cleanBase = (rawBase || 'artifact')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .trim() || 'artifact';

    const inferExt = (): string => {
      if (resolvedUrl) {
        const cleanUrl = resolvedUrl.split('?')[0].split('#')[0];
        const m = cleanUrl.match(/\.([a-z0-9]{2,5})$/i);
        if (m) return `.${m[1].toLowerCase()}`;
      }
      if (/\.[a-z0-9]{1,5}$/i.test(cleanBase)) return '';
      switch (active.kind) {
        case 'image':
          return '.png';
        case 'video':
          return '.mp4';
        case 'pdf':
          return '.pdf';
        case 'svg':
          return '.svg';
        case 'html':
          return '.html';
        case 'markdown':
          return '.md';
        case 'code': {
          const langExt: Record<string, string> = {
            typescript: '.ts',
            tsx: '.tsx',
            javascript: '.js',
            jsx: '.jsx',
            python: '.py',
            json: '.json',
            css: '.css',
            html: '.html',
            markdown: '.md',
            rust: '.rs',
            go: '.go',
          };
          const ext = active.language ? langExt[active.language.toLowerCase()] : undefined;
          return ext || '.txt';
        }
        default:
          return '.txt';
      }
    };

    const filename = cleanBase.endsWith(inferExt()) ? cleanBase : `${cleanBase}${inferExt()}`;

    if (resolvedUrl) {
      try {
        const res = await fetch(resolvedUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const objUrl = URL.createObjectURL(blob);
        triggerDownloadLink(objUrl, filename);
        setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
      } catch {
        triggerDownloadLink(resolvedUrl, filename);
      }
      return;
    }

    const textPayload = active.svgContent || active.content;
    if (textPayload) {
      const mimeMap: Record<LiveArtifactItem['kind'], string> = {
        svg: 'image/svg+xml;charset=utf-8',
        html: 'text/html;charset=utf-8',
        markdown: 'text/markdown;charset=utf-8',
        code: 'text/plain;charset=utf-8',
        image: 'application/octet-stream',
        video: 'application/octet-stream',
        pdf: 'application/pdf',
      };
      const blob = new Blob([textPayload], { type: mimeMap[active.kind] || 'text/plain;charset=utf-8' });
      const objUrl = URL.createObjectURL(blob);
      triggerDownloadLink(objUrl, filename);
      setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
    }
  };

  return (
    <aside
      className={`fixed inset-x-3 top-16 bottom-28 md:inset-x-auto md:right-5 md:top-16 md:bottom-5 md:w-[54%] lg:w-[56%] z-20 flex flex-col rounded-2xl bg-[#0C101A]/90 backdrop-blur-2xl border border-white/12 shadow-[0_24px_80px_rgba(0,0,0,0.65)] overflow-hidden transition-all duration-500 ease-out ${
        isVisible && active
          ? 'translate-x-0 opacity-100 pointer-events-auto'
          : 'translate-x-10 opacity-0 pointer-events-none'
      }`}
      aria-hidden={!isVisible || !active}
    >
      {active && (
        <>
          {/* Header Bar */}
          <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-white/10 bg-black/25 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              {kindIcon(active.kind)}
              <span className="text-xs font-semibold text-white truncate">
                {active.title}
              </span>
              {active.filePath && (
                <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-md bg-white/5 border border-white/8 text-[10.5px] font-mono text-zinc-300 truncate max-w-[240px]">
                  {active.filePath}
                  {active.startLine
                    ? `:${active.startLine}${active.endLine ? `-${active.endLine}` : ''}`
                    : ''}
                </span>
              )}
              {active.language && active.kind === 'code' && (
                <span className="px-1.5 py-0.5 rounded bg-[#8AB4F8]/15 text-[10px] font-mono text-[#8AB4F8]">
                  {active.language}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {active.kind === 'image' && resolvedUrl && (
                <button
                  type="button"
                  onClick={() => setIsEditing((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
                    showImageEditor
                      ? 'bg-[#8AB4F8]/20 border-[#8AB4F8]/45 text-[#C5DCFF]'
                      : 'bg-white/6 hover:bg-white/14 border-white/10 text-zinc-200'
                  }`}
                  title="Open Nano Banana 3 Image & Layer Studio"
                >
                  <Wand2 className="w-3 h-3" />
                  <span>{showImageEditor ? 'Done Editing' : 'Edit'}</span>
                </button>
              )}

              {(active.content || active.svgContent || resolvedUrl) && (
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/5 hover:bg-white/12 text-[11px] text-zinc-300 hover:text-white transition-colors cursor-pointer"
                  title="Copy artifact contents"
                >
                  {copied ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span className="hidden sm:inline">Copy</span>
                    </>
                  )}
                </button>
              )}

              {(active.content || active.svgContent || resolvedUrl) && (
                <button
                  type="button"
                  onClick={() => void handleDownload()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/5 hover:bg-white/12 text-[11px] text-zinc-300 hover:text-white transition-colors cursor-pointer"
                  title="Download artifact"
                >
                  <Download className="w-3 h-3" />
                  <span className="hidden sm:inline">Download</span>
                </button>
              )}

              {resolvedUrl && (
                <a
                  href={resolvedUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/5 hover:bg-white/12 text-[11px] text-zinc-300 hover:text-white transition-colors"
                  title="Open raw file in new tab"
                >
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}

              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                title="Hide Artifact Stage"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Multi-Artifact Tab Strip */}
          {artifacts.length > 1 && (
            <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-white/8 bg-black/20 overflow-x-auto shrink-0">
              {artifacts.map((art) => (
                <button
                  key={art.id}
                  type="button"
                  onClick={() => onSelect(art.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] transition-colors shrink-0 cursor-pointer ${
                    art.id === active.id
                      ? 'bg-white/15 text-white border border-white/15'
                      : 'text-zinc-400 hover:text-white hover:bg-white/8 border border-transparent'
                  }`}
                >
                  {kindIcon(art.kind)}
                  <span className="truncate max-w-[150px]">{art.title}</span>
                </button>
              ))}
            </div>
          )}

          {/* Main Artifact Content Area */}
          <div className="flex-1 min-h-0 overflow-auto p-4 select-text">
            {active.kind === 'markdown' && (
              <div className="prose prose-invert prose-sm max-w-none prose-pre:bg-[#090B0F] prose-pre:border prose-pre:border-white/10 prose-code:text-[#A8C7FA]">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  rehypePlugins={[rehypeHighlight]}
                >
                  {active.content || ''}
                </ReactMarkdown>
              </div>
            )}

            {active.kind === 'code' && (
              <div className="rounded-xl bg-[#090B0F] border border-white/10 overflow-x-auto font-mono text-[12px] leading-relaxed">
                <table className="w-full border-collapse">
                  <tbody>
                    {(active.content || '').split(/\r?\n/).map((line, i) => {
                      const lineNum = (active.startLine || 1) + i;
                      return (
                        <tr
                          key={i}
                          className="hover:bg-white/4 transition-colors"
                        >
                          <td className="select-none text-right pr-3 pl-3 py-0.5 text-zinc-600 border-r border-white/6 w-12 align-top">
                            {lineNum}
                          </td>
                          <td className="pl-3 pr-4 py-0.5 text-zinc-200 whitespace-pre">
                            {line || ' '}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {active.kind === 'image' && resolvedUrl && showImageEditor && (
              <LiveImageEditor
                artifactId={active.id}
                title={active.title}
                imageUrl={active.url || resolvedUrl}
                interactionId={active.interactionId}
                initialLayers={active.layers}
                apiBaseUrl={apiBaseUrl}
                threadId={threadId}
                lastLayerCommand={lastLayerCommand}
                onResult={(patch) => {
                  onUpdateArtifact?.(active.id, patch);
                }}
              />
            )}

            {active.kind === 'image' && resolvedUrl && !showImageEditor && (
              <div className="w-full h-full flex items-center justify-center relative group">
                <img
                  src={resolvedUrl}
                  alt={active.title}
                  className="max-h-full max-w-full object-contain rounded-xl border border-white/10 shadow-2xl"
                />
              </div>
            )}

            {active.kind === 'svg' && (
              <div
                style={{
                  backgroundImage:
                    'linear-gradient(45deg, rgba(255,255,255,0.06) 25%, transparent 25%), linear-gradient(-45deg, rgba(255,255,255,0.06) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(255,255,255,0.06) 75%), linear-gradient(-45deg, transparent 75%, rgba(255,255,255,0.06) 75%)',
                  backgroundSize: '18px 18px',
                  backgroundPosition: '0 0, 0 9px, 9px -9px, -9px 0px',
                  backgroundColor: '#0B0D12',
                }}
                className="w-full h-full min-h-[320px] flex items-center justify-center rounded-xl border border-white/10 p-4 overflow-auto"
              >
                <img
                  src={
                    resolvedUrl ||
                    `data:image/svg+xml;utf8,${encodeURIComponent(active.svgContent || active.content || '')}`
                  }
                  alt={active.title}
                  className="max-h-full max-w-full object-contain"
                />
              </div>
            )}

            {active.kind === 'video' && resolvedUrl && (
              <div className="w-full h-full flex items-center justify-center">
                <video
                  src={resolvedUrl}
                  controls
                  autoPlay
                  loop
                  playsInline
                  className="max-h-full max-w-full rounded-xl border border-white/10 shadow-2xl"
                />
              </div>
            )}

            {active.kind === 'pdf' && resolvedUrl && (
              <iframe
                src={resolvedUrl}
                title={active.title}
                className="w-full h-full min-h-[360px] rounded-xl border border-white/10 bg-white"
              />
            )}

            {active.kind === 'html' && (
              <iframe
                srcDoc={active.content || ''}
                sandbox="allow-scripts"
                title={active.title}
                className="w-full h-full min-h-[360px] rounded-xl border border-white/10 bg-[#0D0F14]"
              />
            )}
          </div>
        </>
      )}
    </aside>
  );
};
