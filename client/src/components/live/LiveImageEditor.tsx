import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Paintbrush,
  SquareDashed,
  Crop,
  SlidersHorizontal,
  Layers,
  Undo2,
  Redo2,
  Download,
  Eye,
  EyeOff,
  Scissors,
  Sparkles,
  FileCode2,
  Maximize2,
  RotateCw,
  FlipHorizontal2,
  FlipVertical2,
  Trash2,
  ArrowUp,
  ArrowDown,
  Loader2,
  Eraser,
  Wand2,
  Check,
  Palette,
} from 'lucide-react';

export interface LiveImageLayer {
  id: string;
  index: number;
  name: string;
  apiUrl: string;
  visible: boolean;
  opacity: number;
  x: number;
  y: number;
  scale: number;
}

export interface LiveLayerCommand {
  id: string;
  action:
    | 'toggle_visibility'
    | 'set_opacity'
    | 'move'
    | 'reorder'
    | 'solo'
    | 'delete'
    | 'flatten';
  layerIndex?: number;
  visible?: boolean;
  opacity?: number;
  dx?: number;
  dy?: number;
  scale?: number;
  targetIndex?: number;
}

interface EditorHistoryEntry {
  url: string;
  interactionId?: string;
  layers?: LiveImageLayer[];
}

interface LiveImageEditorProps {
  artifactId: string;
  title: string;
  imageUrl: string;
  interactionId?: string;
  initialLayers?: LiveImageLayer[];
  apiBaseUrl: string;
  threadId?: string;
  lastLayerCommand?: LiveLayerCommand | null;
  onResult: (patch: {
    kind?: 'image' | 'svg';
    url?: string;
    content?: string;
    svgContent?: string;
    interactionId?: string;
    layers?: LiveImageLayer[];
    title?: string;
  }) => void;
}

type ActiveTool = 'view' | 'brush' | 'box' | 'crop' | 'adjust';

function resolveUrl(url: string, apiBaseUrl: string): string {
  if (!url) return '';
  if (url.startsWith('/')) return `${apiBaseUrl.replace(/\/+$/, '')}${url}`;
  return url;
}

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, rgba(255,255,255,0.06) 25%, transparent 25%), linear-gradient(-45deg, rgba(255,255,255,0.06) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(255,255,255,0.06) 75%), linear-gradient(-45deg, transparent 75%, rgba(255,255,255,0.06) 75%)',
  backgroundSize: '18px 18px',
  backgroundPosition: '0 0, 0 9px, 9px -9px, -9px 0px',
  backgroundColor: '#0B0D12',
};

export const LiveImageEditor: React.FC<LiveImageEditorProps> = ({
  artifactId,
  imageUrl,
  interactionId,
  initialLayers,
  apiBaseUrl,
  threadId,
  lastLayerCommand,
  onResult,
}) => {
  const [tool, setTool] = useState<ActiveTool>('view');
  const [showLayers, setShowLayers] = useState<boolean>(
    () => Boolean(initialLayers && initialLayers.length > 0)
  );

  const [history, setHistory] = useState<EditorHistoryEntry[]>([
    { url: imageUrl, interactionId, layers: initialLayers },
  ]);
  const [histIdx, setHistIdx] = useState(0);

  const currentEntry = history[histIdx] || { url: imageUrl, interactionId, layers: initialLayers };
  const [layers, setLayers] = useState<LiveImageLayer[]>(initialLayers || []);
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(
    initialLayers?.[1]?.id || initialLayers?.[0]?.id || null
  );

  const [prompt, setPrompt] = useState('');
  const [useHex, setUseHex] = useState(false);
  const [hexColor, setHexColor] = useState('#38BDF8');
  const [brushSize, setBrushSize] = useState(28);
  const [hasMask, setHasMask] = useState(false);
  const [comparingOriginal, setComparingOriginal] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Instant non-destructive CSS preview adjustments (committed to PNG on Apply)
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [saturation, setSaturation] = useState(100);
  const [warmth, setWarmth] = useState(0);
  const [rotationDeg, setRotationDeg] = useState(0);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);

  // Crop / box selection rectangle in normalized 0..1 coordinates relative to displayed image
  const [cropRect, setCropRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [cropAspect, setCropAspect] = useState<'free' | '1:1' | '16:9' | '9:16' | '4:3'>('free');

  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const baseImgRef = useRef<HTMLImageElement | null>(null);
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastProcessedCmdRef = useRef<string | null>(null);

  // Sync when switching to a different artifact
  useEffect(() => {
    setHistory([{ url: imageUrl, interactionId, layers: initialLayers }]);
    setHistIdx(0);
    setLayers(initialLayers || []);
    if (initialLayers && initialLayers.length > 0) {
      setShowLayers(true);
      setSelectedLayerId(initialLayers[Math.min(1, initialLayers.length - 1)]?.id || initialLayers[0].id);
    } else {
      setShowLayers(false);
      setSelectedLayerId(null);
    }
    setHasMask(false);
    setCropRect(null);
    setErrorBanner(null);
    setBrightness(100);
    setContrast(100);
    setSaturation(100);
    setWarmth(0);
    setRotationDeg(0);
    setFlipH(false);
    setFlipV(false);
  }, [artifactId]);

  // Keep in sync when external voice edit updates current artifact URL / layers
  useEffect(() => {
    setHistory((prev) => {
      const top = prev[histIdx];
      if (top && top.url === imageUrl && (initialLayers?.length || 0) === (top.layers?.length || 0)) {
        return prev;
      }
      const sliced = prev.slice(0, histIdx + 1);
      const next = [...sliced, { url: imageUrl, interactionId, layers: initialLayers }];
      setHistIdx(next.length - 1);
      return next;
    });
    if (initialLayers) {
      setLayers(initialLayers);
      if (initialLayers.length > 0) {
        setShowLayers(true);
        setSelectedLayerId((cur) => cur || initialLayers[0].id);
      }
    }
  }, [imageUrl, interactionId, initialLayers]);

  const pushHistory = useCallback(
    (entry: EditorHistoryEntry) => {
      setHistory((prev) => {
        const sliced = prev.slice(0, histIdx + 1);
        const next = [...sliced, entry];
        setHistIdx(next.length - 1);
        return next;
      });
      if (entry.layers !== undefined) {
        setLayers(entry.layers);
      }
    },
    [histIdx]
  );

  const clearMaskCanvas = useCallback(() => {
    const canvas = maskCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
    setHasMask(false);
    setCropRect(null);
  }, []);

  const syncMaskCanvasSize = useCallback(() => {
    const canvas = maskCanvasRef.current;
    const img = baseImgRef.current;
    if (!canvas || !img) return;
    const rect = img.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }, []);

  useEffect(() => {
    syncMaskCanvasSize();
    window.addEventListener('resize', syncMaskCanvasSize);
    return () => window.removeEventListener('resize', syncMaskCanvasSize);
  }, [syncMaskCanvasSize, currentEntry.url, layers.length, showLayers]);

  const exportBinaryMaskBase64 = useCallback((): string | undefined => {
    if (!hasMask && !cropRect) return undefined;
    const img = baseImgRef.current;
    const natW = img?.naturalWidth || 1024;
    const natH = img?.naturalHeight || 1024;

    const out = document.createElement('canvas');
    out.width = natW;
    out.height = natH;
    const octx = out.getContext('2d');
    if (!octx) return undefined;

    // Black = frozen pixels, White = editable pixels
    octx.fillStyle = '#000000';
    octx.fillRect(0, 0, natW, natH);
    octx.fillStyle = '#FFFFFF';

    if (hasMask && maskCanvasRef.current) {
      const mCanvas = maskCanvasRef.current;
      const mCtx = mCanvas.getContext('2d');
      if (mCtx) {
        const tmp = document.createElement('canvas');
        tmp.width = natW;
        tmp.height = natH;
        const tCtx = tmp.getContext('2d');
        if (tCtx) {
          tCtx.drawImage(mCanvas, 0, 0, natW, natH);
          const pixels = tCtx.getImageData(0, 0, natW, natH);
          const outImg = octx.getImageData(0, 0, natW, natH);
          for (let i = 0; i < pixels.data.length; i += 4) {
            if (pixels.data[i + 3] > 20) {
              outImg.data[i] = 255;
              outImg.data[i + 1] = 255;
              outImg.data[i + 2] = 255;
              outImg.data[i + 3] = 255;
            }
          }
          octx.putImageData(outImg, 0, 0);
        }
      }
    }

    if (cropRect && tool === 'box') {
      octx.fillStyle = '#FFFFFF';
      octx.fillRect(
        Math.round(cropRect.x * natW),
        Math.round(cropRect.y * natH),
        Math.round(cropRect.w * natW),
        Math.round(cropRect.h * natH)
      );
    }

    return out.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
  }, [cropRect, hasMask, tool]);

  const getRelPoint = (e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const canvas = maskCanvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(canvas.width, e.clientX - rect.left)),
      y: Math.max(0, Math.min(canvas.height, e.clientY - rect.top)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (tool !== 'brush' && tool !== 'box' && tool !== 'crop') return;
    syncMaskCanvasSize();
    const pt = getRelPoint(e);
    isDrawingRef.current = true;
    dragStartRef.current = pt;
    e.currentTarget.setPointerCapture(e.pointerId);

    if (tool === 'brush') {
      const ctx = maskCanvasRef.current?.getContext('2d');
      if (ctx) {
        ctx.fillStyle = 'rgba(139, 92, 246, 0.52)';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, brushSize * 0.5, 0, Math.PI * 2);
        ctx.fill();
        setHasMask(true);
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    const canvas = maskCanvasRef.current;
    if (!canvas) return;
    const pt = getRelPoint(e);

    if (tool === 'brush') {
      const ctx = canvas.getContext('2d');
      const prev = dragStartRef.current || pt;
      if (ctx) {
        ctx.strokeStyle = 'rgba(139, 92, 246, 0.52)';
        ctx.lineWidth = brushSize;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(pt.x, pt.y);
        ctx.stroke();
        setHasMask(true);
      }
      dragStartRef.current = pt;
    } else if (tool === 'box' || tool === 'crop') {
      const start = dragStartRef.current || pt;
      let rx = Math.min(start.x, pt.x);
      let ry = Math.min(start.y, pt.y);
      let rw = Math.abs(pt.x - start.x);
      let rh = Math.abs(pt.y - start.y);

      if (tool === 'crop' && cropAspect !== 'free' && rw > 8) {
        const [aw, ah] = cropAspect.split(':').map(Number);
        const ratio = aw / ah;
        rh = rw / ratio;
        if (ry + rh > canvas.height) {
          rh = canvas.height - ry;
          rw = rh * ratio;
        }
      }

      setCropRect({
        x: rx / Math.max(1, canvas.width),
        y: ry / Math.max(1, canvas.height),
        w: rw / Math.max(1, canvas.width),
        h: rh / Math.max(1, canvas.height),
      });
    }
  };

  const handlePointerUp = () => {
    isDrawingRef.current = false;
    dragStartRef.current = null;
  };

  const saveCompositeToServer = useCallback(
    async (dataUrl: string, keepLayers?: LiveImageLayer[]) => {
      setBusyLabel('Saving canvas...');
      try {
        const res = await fetch(`${apiBaseUrl}/api/live/image-edit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'save_canvas',
            imageBase64: dataUrl,
            threadId,
            interactionId: currentEntry.interactionId,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data?.ok || !data.apiUrl) {
          throw new Error(data?.error || 'Failed to save canvas');
        }
        pushHistory({
          url: data.apiUrl,
          interactionId: currentEntry.interactionId,
          layers: keepLayers,
        });
        onResult({ url: data.apiUrl, layers: keepLayers });
      } catch (err: any) {
        setErrorBanner(err?.message || 'Failed to save canvas');
      } finally {
        setBusyLabel(null);
      }
    },
    [apiBaseUrl, currentEntry.interactionId, onResult, pushHistory, threadId]
  );

  const flattenCurrentLayers = useCallback(async () => {
    if (layers.length === 0) return;
    setErrorBanner(null);
    const loadImg = (u: string) =>
      new Promise<HTMLImageElement>((resolve, reject) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => resolve(im);
        im.onerror = reject;
        im.src = resolveUrl(u, apiBaseUrl);
      });

    try {
      setBusyLabel('Flattening layers...');
      const vis = layers.filter((l) => l.visible);
      if (vis.length === 0) throw new Error('No visible layers to flatten');
      const imgs = await Promise.all(vis.map((l) => loadImg(l.apiUrl)));
      const w = imgs[0].naturalWidth || 1024;
      const h = imgs[0].naturalHeight || 1024;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d')!;
      vis.forEach((l, i) => {
        const im = imgs[i];
        ctx.save();
        ctx.globalAlpha = l.opacity;
        ctx.translate(w * 0.5 + l.x, h * 0.5 + l.y);
        ctx.scale(l.scale, l.scale);
        ctx.drawImage(im, -w * 0.5, -h * 0.5, w, h);
        ctx.restore();
      });
      await saveCompositeToServer(c.toDataURL('image/png'), []);
      setShowLayers(false);
    } catch (err: any) {
      setErrorBanner(err?.message || 'Flatten failed');
      setBusyLabel(null);
    }
  }, [apiBaseUrl, layers, saveCompositeToServer]);

  const applyCropOrAdjust = async (kind: 'crop' | 'adjust') => {
    const img = baseImgRef.current;
    if (!img) return;
    setErrorBanner(null);
    try {
      const natW = img.naturalWidth || 1024;
      const natH = img.naturalHeight || 1024;
      let sx = 0;
      let sy = 0;
      let sw = natW;
      let sh = natH;
      if (kind === 'crop' && cropRect && cropRect.w > 0.02 && cropRect.h > 0.02) {
        sx = Math.round(cropRect.x * natW);
        sy = Math.round(cropRect.y * natH);
        sw = Math.max(16, Math.round(cropRect.w * natW));
        sh = Math.max(16, Math.round(cropRect.h * natH));
      }

      const rotatedQuarter = ((rotationDeg % 360) + 360) % 360;
      const swapDims = kind === 'adjust' && (rotatedQuarter === 90 || rotatedQuarter === 270);
      const outW = swapDims ? sh : sw;
      const outH = swapDims ? sw : sh;

      const c = document.createElement('canvas');
      c.width = outW;
      c.height = outH;
      const ctx = c.getContext('2d')!;
      if (kind === 'adjust') {
        ctx.filter = `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%) sepia(${Math.max(0, warmth)}%)`;
      }
      ctx.translate(outW / 2, outH / 2);
      if (kind === 'adjust') {
        ctx.rotate((rotatedQuarter * Math.PI) / 180);
        ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
      }
      ctx.drawImage(img, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh);

      const dataUrl = c.toDataURL('image/png');
      clearMaskCanvas();
      setBrightness(100);
      setContrast(100);
      setSaturation(100);
      setWarmth(0);
      setRotationDeg(0);
      setFlipH(false);
      setFlipV(false);
      setTool('view');
      await saveCompositeToServer(dataUrl);
    } catch (err: any) {
      setErrorBanner(err?.message || 'Canvas transform failed');
    }
  };

  const runNanoBananaAction = async (
    action: 'edit' | 'remove_bg' | 'split_layers' | 'vector_svg' | 'upscale',
    customPrompt?: string,
    targetLayerUrl?: string
  ) => {
    setErrorBanner(null);
    const labelMap: Record<typeof action, string> = {
      edit: 'Editing with Nano Banana 3...',
      remove_bg: 'Removing background (RGBA PNG)...',
      split_layers: 'Splitting into transparent layers...',
      vector_svg: 'Vectorizing to layered SVG...',
      upscale: 'Upscaling to 4K...',
    };
    setBusyLabel(labelMap[action]);

    try {
      const maskB64 = action === 'edit' ? exportBinaryMaskBase64() : undefined;
      const res = await fetch(`${apiBaseUrl}/api/live/image-edit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          prompt: (customPrompt ?? prompt).trim(),
          imageUrl: targetLayerUrl || currentEntry.url,
          maskBase64: maskB64,
          interactionId: targetLayerUrl ? undefined : currentEntry.interactionId,
          threadId,
          ...(useHex && action === 'edit' ? { hexColor } : {}),
          ...(action === 'upscale' ? { imageSize: '4K' } : {}),
          ...(action === 'split_layers' ? { layerCount: 4 } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Nano Banana 3 action failed');
      }

      if (action === 'vector_svg' && data.svgContent) {
        onResult({
          kind: 'svg',
          content: data.svgContent,
          svgContent: data.svgContent,
          url: data.apiUrl,
          interactionId: data.interactionId,
          title: 'Vectorized SVG',
        });
        return;
      }

      const nextLayers: LiveImageLayer[] | undefined = Array.isArray(data.layers)
        ? data.layers.map((l: any, idx: number) => ({
            id: String(l.id || `layer-${idx}`),
            index: Number(l.index ?? idx),
            name: String(l.name || `Layer ${idx}`),
            apiUrl: String(l.apiUrl),
            visible: true,
            opacity: 1,
            x: 0,
            y: 0,
            scale: 1,
          }))
        : targetLayerUrl
          ? layers.map((l) =>
              l.apiUrl === targetLayerUrl && data.apiUrl ? { ...l, apiUrl: data.apiUrl } : l
            )
          : undefined;

      const nextUrl = targetLayerUrl ? currentEntry.url : data.apiUrl || currentEntry.url;
      pushHistory({
        url: nextUrl,
        interactionId: data.interactionId || currentEntry.interactionId,
        layers: nextLayers,
      });

      if (nextLayers && nextLayers.length > 0) {
        setShowLayers(true);
        setSelectedLayerId(nextLayers[Math.min(1, nextLayers.length - 1)].id);
      }
      clearMaskCanvas();
      if (!customPrompt && action === 'edit') setPrompt('');
      onResult({
        kind: 'image',
        url: nextUrl,
        interactionId: data.interactionId,
        layers: nextLayers,
      });
    } catch (err: any) {
      setErrorBanner(err?.message || 'Nano Banana 3 edit failed');
    } finally {
      setBusyLabel(null);
    }
  };

  // Apply voice layer manipulation commands from Gemini Live
  useEffect(() => {
    if (!lastLayerCommand || lastLayerCommand.id === lastProcessedCmdRef.current) return;
    lastProcessedCmdRef.current = lastLayerCommand.id;

    if (lastLayerCommand.action === 'flatten') {
      void flattenCurrentLayers();
      return;
    }

    setLayers((prev) => {
      if (prev.length === 0) return prev;
      const idx =
        lastLayerCommand.layerIndex !== undefined
          ? Math.max(0, Math.min(prev.length - 1, lastLayerCommand.layerIndex))
          : Math.max(0, prev.findIndex((l) => l.id === selectedLayerId));
      const next = [...prev];

      if (lastLayerCommand.action === 'toggle_visibility') {
        const val =
          lastLayerCommand.visible !== undefined
            ? lastLayerCommand.visible
            : !next[idx].visible;
        next[idx] = { ...next[idx], visible: val };
      } else if (lastLayerCommand.action === 'set_opacity') {
        const op = Math.max(0, Math.min(1, Number(lastLayerCommand.opacity ?? 1)));
        next[idx] = { ...next[idx], opacity: op };
      } else if (lastLayerCommand.action === 'move') {
        next[idx] = {
          ...next[idx],
          x: next[idx].x + Number(lastLayerCommand.dx || 0),
          y: next[idx].y + Number(lastLayerCommand.dy || 0),
          ...(lastLayerCommand.scale ? { scale: Number(lastLayerCommand.scale) } : {}),
        };
      } else if (lastLayerCommand.action === 'solo') {
        return next.map((l, i) => ({ ...l, visible: i === idx }));
      } else if (lastLayerCommand.action === 'delete') {
        return next.filter((_, i) => i !== idx);
      } else if (lastLayerCommand.action === 'reorder' && lastLayerCommand.targetIndex !== undefined) {
        const target = Math.max(0, Math.min(next.length - 1, lastLayerCommand.targetIndex));
        const [moved] = next.splice(idx, 1);
        next.splice(target, 0, moved);
      }
      return next;
    });
  }, [flattenCurrentLayers, lastLayerCommand, selectedLayerId]);

  const activeLayer = layers.find((l) => l.id === selectedLayerId) || null;
  const displayUrl = comparingOriginal ? history[0]?.url || imageUrl : currentEntry.url;
  const cssFilter = `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%) sepia(${Math.max(0, warmth)}%)`;

  return (
    <div className="flex flex-col h-full min-h-0 gap-2.5 select-none">
      {/* Compact Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-xl bg-black/35 border border-white/10 shrink-0">
        <div className="flex items-center gap-1 flex-wrap">
          {(
            [
              { id: 'view', label: 'View', icon: Eye },
              { id: 'brush', label: 'Mask', icon: Paintbrush },
              { id: 'box', label: 'Select', icon: SquareDashed },
              { id: 'crop', label: 'Crop', icon: Crop },
              { id: 'adjust', label: 'Adjust', icon: SlidersHorizontal },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTool(item.id)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                  tool === item.id
                    ? 'bg-[#8AB4F8]/20 text-[#C5DCFF] border border-[#8AB4F8]/40'
                    : 'text-zinc-400 hover:text-white hover:bg-white/8 border border-transparent'
                }`}
              >
                <Icon className="w-3 h-3" />
                <span>{item.label}</span>
              </button>
            );
          })}

          {layers.length > 0 && (
            <button
              type="button"
              onClick={() => setShowLayers((v) => !v)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                showLayers
                  ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/35'
                  : 'text-zinc-400 hover:text-white hover:bg-white/8 border border-transparent'
              }`}
            >
              <Layers className="w-3 h-3" />
              <span>Layers ({layers.length})</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1">
          {(hasMask || cropRect) && (
            <button
              type="button"
              onClick={clearMaskCanvas}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/5 hover:bg-white/12 text-[11px] text-zinc-300 cursor-pointer"
              title="Clear painted mask / selection"
            >
              <Eraser className="w-3 h-3" />
              <span>Clear</span>
            </button>
          )}

          <button
            type="button"
            disabled={histIdx <= 0}
            onClick={() => setHistIdx((i) => Math.max(0, i - 1))}
            className="p-1.5 rounded-lg text-zinc-300 hover:bg-white/10 disabled:opacity-30 cursor-pointer"
            title="Undo"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={histIdx >= history.length - 1}
            onClick={() => setHistIdx((i) => Math.min(history.length - 1, i + 1))}
            className="p-1.5 rounded-lg text-zinc-300 hover:bg-white/10 disabled:opacity-30 cursor-pointer"
            title="Redo"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>

          {history.length > 1 && (
            <button
              type="button"
              onPointerDown={() => setComparingOriginal(true)}
              onPointerUp={() => setComparingOriginal(false)}
              onPointerLeave={() => setComparingOriginal(false)}
              className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/12 text-[10.5px] text-zinc-300 cursor-pointer"
              title="Hold to view original image"
            >
              Compare
            </button>
          )}

          <a
            href={resolveUrl(displayUrl, apiBaseUrl)}
            download={`localgravity-image-${Date.now()}.png`}
            className="p-1.5 rounded-lg text-zinc-300 hover:bg-white/10 hover:text-white"
            title="Download PNG"
          >
            <Download className="w-3.5 h-3.5" />
          </a>
        </div>
      </div>

      {/* Contextual Tool Options Strip */}
      {tool === 'brush' && (
        <div className="flex items-center gap-3 px-3 py-1.5 rounded-xl bg-violet-500/10 border border-violet-400/25 text-[11px] text-violet-200 shrink-0">
          <span>Paint area to edit</span>
          <input
            type="range"
            min={8}
            max={80}
            value={brushSize}
            onChange={(e) => setBrushSize(Number(e.target.value))}
            className="w-28 accent-violet-400"
          />
          <span className="font-mono">{brushSize}px</span>
        </div>
      )}

      {tool === 'crop' && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-black/35 border border-white/10 text-[11px] shrink-0">
          <div className="flex items-center gap-1">
            {(['free', '1:1', '16:9', '9:16', '4:3'] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setCropAspect(r)}
                className={`px-2 py-0.5 rounded text-[10.5px] cursor-pointer ${
                  cropAspect === r ? 'bg-[#8AB4F8]/25 text-white' : 'text-zinc-400 hover:text-white'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={!cropRect}
            onClick={() => void applyCropOrAdjust('crop')}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/35 text-emerald-200 disabled:opacity-35 cursor-pointer"
          >
            <Check className="w-3 h-3" />
            <span>Apply Crop</span>
          </button>
        </div>
      )}

      {tool === 'adjust' && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-black/35 border border-white/10 text-[11px] shrink-0">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 text-zinc-300">
              <span>Bright</span>
              <input
                type="range"
                min={50}
                max={160}
                value={brightness}
                onChange={(e) => setBrightness(Number(e.target.value))}
                className="w-16 accent-[#8AB4F8]"
              />
            </label>
            <label className="flex items-center gap-1.5 text-zinc-300">
              <span>Contrast</span>
              <input
                type="range"
                min={50}
                max={170}
                value={contrast}
                onChange={(e) => setContrast(Number(e.target.value))}
                className="w-16 accent-[#8AB4F8]"
              />
            </label>
            <label className="flex items-center gap-1.5 text-zinc-300">
              <span>Sat</span>
              <input
                type="range"
                min={0}
                max={200}
                value={saturation}
                onChange={(e) => setSaturation(Number(e.target.value))}
                className="w-16 accent-[#8AB4F8]"
              />
            </label>
            <label className="flex items-center gap-1.5 text-zinc-300">
              <span>Warm</span>
              <input
                type="range"
                min={0}
                max={75}
                value={warmth}
                onChange={(e) => setWarmth(Number(e.target.value))}
                className="w-14 accent-amber-400"
              />
            </label>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setRotationDeg((d) => (d + 90) % 360)}
              className="p-1.5 rounded bg-white/5 hover:bg-white/12 text-zinc-300 cursor-pointer"
              title="Rotate 90°"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setFlipH((v) => !v)}
              className="p-1.5 rounded bg-white/5 hover:bg-white/12 text-zinc-300 cursor-pointer"
              title="Flip Horizontal"
            >
              <FlipHorizontal2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setFlipV((v) => !v)}
              className="p-1.5 rounded bg-white/5 hover:bg-white/12 text-zinc-300 cursor-pointer"
              title="Flip Vertical"
            >
              <FlipVertical2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void applyCropOrAdjust('adjust')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/35 text-emerald-200 cursor-pointer"
            >
              <Check className="w-3 h-3" />
              <span>Save</span>
            </button>
          </div>
        </div>
      )}

      {/* Stage + Optional Layers Drawer */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-2.5 overflow-hidden">
        <div
          ref={stageWrapRef}
          style={CHECKERBOARD_STYLE}
          className="relative flex-1 min-h-[220px] rounded-xl border border-white/10 overflow-hidden flex items-center justify-center p-2"
        >
          <div className="relative inline-flex max-h-full max-w-full items-center justify-center">
            {layers.length > 0 && !comparingOriginal ? (
              <div className="relative inline-block max-h-full max-w-full">
                {/* Invisible sizer image from Layer 0 so container matches exact aspect ratio */}
                <img
                  ref={baseImgRef}
                  src={resolveUrl(layers[0].apiUrl, apiBaseUrl)}
                  alt="Base reference"
                  onLoad={syncMaskCanvasSize}
                  className="max-h-[52vh] max-w-full object-contain opacity-0 pointer-events-none block"
                />
                {layers.map((layer) =>
                  layer.visible ? (
                    <img
                      key={layer.id}
                      src={resolveUrl(layer.apiUrl, apiBaseUrl)}
                      alt={layer.name}
                      style={{
                        opacity: layer.opacity,
                        transform: `translate(${layer.x}px, ${layer.y}px) scale(${layer.scale})`,
                      }}
                      className="absolute inset-0 w-full h-full object-contain pointer-events-none transition-transform duration-150"
                    />
                  ) : null
                )}
              </div>
            ) : (
              <img
                ref={baseImgRef}
                src={resolveUrl(displayUrl, apiBaseUrl)}
                alt="Artifact canvas"
                onLoad={syncMaskCanvasSize}
                style={{
                  filter: cssFilter,
                  transform: `rotate(${rotationDeg}deg) scale(${flipH ? -1 : 1}, ${flipV ? -1 : 1})`,
                }}
                className="max-h-[54vh] max-w-full object-contain rounded-lg transition-transform duration-150 block"
              />
            )}

            {/* Brush Mask / Box Select Overlay Canvas */}
            <canvas
              ref={maskCanvasRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              className={`absolute inset-0 m-auto ${
                tool === 'brush' || tool === 'box' || tool === 'crop'
                  ? 'cursor-crosshair pointer-events-auto'
                  : 'pointer-events-none'
              }`}
            />

            {/* Box / Crop Selection Visual */}
            {cropRect && (tool === 'box' || tool === 'crop') && (
              <div
                style={{
                  left: `${cropRect.x * 100}%`,
                  top: `${cropRect.y * 100}%`,
                  width: `${cropRect.w * 100}%`,
                  height: `${cropRect.h * 100}%`,
                }}
                className="absolute border-2 border-dashed border-[#8AB4F8] bg-[#8AB4F8]/15 pointer-events-none rounded"
              />
            )}
          </div>

          {busyLabel && (
            <div className="absolute inset-0 bg-black/60 backdrop-blur-sm flex flex-col items-center justify-center gap-2 z-20">
              <Loader2 className="w-6 h-6 animate-spin text-[#8AB4F8]" />
              <span className="text-xs font-medium text-white">{busyLabel}</span>
            </div>
          )}
        </div>

        {/* Layer Stack Inspector */}
        {showLayers && layers.length > 0 && (
          <div className="w-full lg:w-60 shrink-0 rounded-xl bg-black/40 border border-white/10 p-2.5 flex flex-col gap-2 overflow-y-auto max-h-52 lg:max-h-none">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-zinc-200">RGBA Layers</span>
              <button
                type="button"
                onClick={() => void flattenCurrentLayers()}
                className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-[10.5px] text-emerald-200 cursor-pointer"
              >
                Flatten & Save
              </button>
            </div>

            <div className="space-y-1.5">
              {layers.map((layer, idx) => (
                <div
                  key={layer.id}
                  onClick={() => setSelectedLayerId(layer.id)}
                  className={`p-1.5 rounded-lg border text-[11px] cursor-pointer transition-colors ${
                    layer.id === selectedLayerId
                      ? 'bg-white/10 border-[#8AB4F8]/50 text-white'
                      : 'bg-white/3 border-white/8 text-zinc-300 hover:bg-white/6'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <img
                      src={resolveUrl(layer.apiUrl, apiBaseUrl)}
                      alt=""
                      className="w-7 h-7 rounded bg-black/40 object-contain shrink-0 border border-white/10"
                    />
                    <span className="truncate flex-1 font-medium">{layer.name}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setLayers((prev) =>
                          prev.map((l) => (l.id === layer.id ? { ...l, visible: !l.visible } : l))
                        );
                      }}
                      className="p-1 text-zinc-300 hover:text-white"
                      title="Toggle visibility"
                    >
                      {layer.visible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3 text-zinc-500" />}
                    </button>
                    <a
                      href={resolveUrl(layer.apiUrl, apiBaseUrl)}
                      download={`${layer.name.toLowerCase().replace(/\s+/g, '-')}.png`}
                      onClick={(e) => e.stopPropagation()}
                      className="p-1 text-zinc-400 hover:text-white"
                      title="Download transparent PNG layer"
                    >
                      <Download className="w-3 h-3" />
                    </a>
                  </div>

                  {layer.id === selectedLayerId && (
                    <div className="mt-1.5 pt-1.5 border-t border-white/10 space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] text-zinc-400">Opacity</span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={Math.round(layer.opacity * 100)}
                          onChange={(e) => {
                            const op = Number(e.target.value) / 100;
                            setLayers((prev) =>
                              prev.map((l) => (l.id === layer.id ? { ...l, opacity: op } : l))
                            );
                          }}
                          className="flex-1 accent-[#8AB4F8]"
                        />
                      </div>
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={(e) => {
                              e.stopPropagation();
                              setLayers((prev) => {
                                const arr = [...prev];
                                [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
                                return arr;
                              });
                            }}
                            className="p-1 rounded bg-white/5 hover:bg-white/12 disabled:opacity-30"
                            title="Move Down"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx >= layers.length - 1}
                            onClick={(e) => {
                              e.stopPropagation();
                              setLayers((prev) => {
                                const arr = [...prev];
                                [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
                                return arr;
                              });
                            }}
                            className="p-1 rounded bg-white/5 hover:bg-white/12 disabled:opacity-30"
                            title="Move Up"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setLayers((prev) => prev.filter((l) => l.id !== layer.id));
                            }}
                            className="p-1 rounded bg-white/5 hover:bg-rose-500/25 text-zinc-300 hover:text-rose-200"
                            title="Delete Layer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (prompt.trim()) {
                              void runNanoBananaAction('edit', prompt.trim(), layer.apiUrl);
                            } else {
                              setErrorBanner('Type what to change on this layer below first');
                            }
                          }}
                          className="px-2 py-0.5 rounded bg-[#8AB4F8]/20 hover:bg-[#8AB4F8]/30 text-[10px] text-[#C5DCFF]"
                        >
                          Edit Layer
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {errorBanner && (
        <div className="px-3 py-1 rounded-lg bg-rose-500/15 border border-rose-500/30 text-[11px] text-rose-200 shrink-0">
          {errorBanner}
        </div>
      )}

      {/* Nano Banana 3 Action Pills & Precision In-Place Edit Bar */}
      <div className="space-y-2 shrink-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={Boolean(busyLabel)}
            onClick={() => void runNanoBananaAction('remove_bg', '')}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/6 hover:bg-white/14 border border-white/10 text-[11px] text-zinc-200 cursor-pointer disabled:opacity-40"
          >
            <Scissors className="w-3 h-3 text-emerald-400" />
            <span>Remove BG (PNG)</span>
          </button>

          <button
            type="button"
            disabled={Boolean(busyLabel)}
            onClick={() => void runNanoBananaAction('split_layers', prompt.trim())}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/6 hover:bg-white/14 border border-white/10 text-[11px] text-zinc-200 cursor-pointer disabled:opacity-40"
          >
            <Layers className="w-3 h-3 text-[#8AB4F8]" />
            <span>Split Layers</span>
          </button>

          <button
            type="button"
            disabled={Boolean(busyLabel)}
            onClick={() => void runNanoBananaAction('vector_svg', prompt.trim())}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/6 hover:bg-white/14 border border-white/10 text-[11px] text-zinc-200 cursor-pointer disabled:opacity-40"
          >
            <FileCode2 className="w-3 h-3 text-amber-400" />
            <span>Vector SVG</span>
          </button>

          <button
            type="button"
            disabled={Boolean(busyLabel)}
            onClick={() => void runNanoBananaAction('upscale', prompt.trim())}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/6 hover:bg-white/14 border border-white/10 text-[11px] text-zinc-200 cursor-pointer disabled:opacity-40"
          >
            <Maximize2 className="w-3 h-3 text-violet-300" />
            <span>Upscale 4K</span>
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!prompt.trim() || busyLabel) return;
            void runNanoBananaAction(
              'edit',
              prompt.trim(),
              activeLayer && showLayers ? activeLayer.apiUrl : undefined
            );
          }}
          className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-black/45 border border-white/12"
        >
          <Wand2 className="w-3.5 h-3.5 text-[#8AB4F8] shrink-0" />
          <input
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={
              hasMask || (cropRect && tool === 'box')
                ? 'Describe edit for selected area only (preserves rest of image)...'
                : 'Change ONLY this (e.g. "make jacket matte red", "remove background sign")...'
            }
            className="flex-1 bg-transparent text-xs text-white placeholder:text-zinc-500 outline-none"
          />

          <button
            type="button"
            onClick={() => setUseHex((v) => !v)}
            className={`p-1 rounded-md border text-[10px] transition-colors cursor-pointer ${
              useHex
                ? 'border-[#8AB4F8]/50 bg-[#8AB4F8]/15 text-white'
                : 'border-transparent text-zinc-400 hover:text-white'
            }`}
            title="Attach exact HEX color hint"
          >
            <Palette className="w-3.5 h-3.5" />
          </button>
          {useHex && (
            <input
              type="color"
              value={hexColor}
              onChange={(e) => setHexColor(e.target.value)}
              className="w-6 h-6 rounded bg-transparent border-0 cursor-pointer"
              title={`Target HEX ${hexColor}`}
            />
          )}

          <button
            type="submit"
            disabled={!prompt.trim() || Boolean(busyLabel)}
            className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-[#8AB4F8] hover:bg-[#A6C8FF] disabled:bg-white/10 text-[#0A0C10] disabled:text-zinc-500 text-[11px] font-semibold transition-colors cursor-pointer shrink-0"
          >
            <Sparkles className="w-3 h-3" />
            <span>Apply Edit</span>
          </button>
        </form>
      </div>
    </div>
  );
};
