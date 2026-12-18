import React, { useEffect, useRef } from 'react';
import {
  ConstellationThreeScene,
  type AvatarGender,
  type LiveAvatarRigCommand,
} from './ConstellationThreeScene';

export type LiveVisualStyle = 'aura' | 'persona';
export type { AvatarGender, LiveAvatarRigCommand };

interface LiveVisualCanvasProps {
  visualStyle: LiveVisualStyle;
  status: 'connecting' | 'listening' | 'speaking' | 'thinking' | 'error' | 'closed';
  mode: 'grill_me' | 'general';
  isMuted: boolean;
  isLocalMode?: boolean;
  splitActive?: boolean;
  avatarGender?: AvatarGender;
  avatarRigCommand?: LiveAvatarRigCommand | null;
  inputAnalyserRef: React.MutableRefObject<AnalyserNode | null>;
  outputAnalyserRef: React.MutableRefObject<AnalyserNode | null>;
}

interface Particle {
  angle: number;
  distFactor: number;
  speed: number;
  size: number;
  alpha: number;
  phase: number;
}

interface Palette {
  primary: [number, number, number];
  secondary: [number, number, number];
  accent: [number, number, number];
  glow: [number, number, number];
}

function getPalette(
  status: LiveVisualCanvasProps['status'],
  mode: LiveVisualCanvasProps['mode'],
  isMuted: boolean
): Palette {
  if (status === 'error') {
    return {
      primary: [244, 63, 94],
      secondary: [190, 18, 60],
      accent: [253, 164, 175],
      glow: [244, 63, 94],
    };
  }
  if (status === 'speaking') {
    return {
      primary: [52, 211, 153],
      secondary: [56, 189, 248],
      accent: [167, 139, 250],
      glow: [45, 212, 191],
    };
  }
  if (status === 'thinking') {
    return {
      primary: [167, 139, 250],
      secondary: [251, 191, 36],
      accent: [196, 181, 253],
      glow: [139, 92, 246],
    };
  }
  if (isMuted) {
    return {
      primary: [113, 113, 122],
      secondary: [82, 82, 91],
      accent: [161, 161, 170],
      glow: [113, 113, 122],
    };
  }
  if (mode === 'grill_me') {
    return {
      primary: [251, 191, 36],
      secondary: [249, 115, 22],
      accent: [254, 240, 138],
      glow: [245, 158, 11],
    };
  }
  return {
    primary: [96, 165, 250],
    secondary: [129, 140, 248],
    accent: [191, 219, 254],
    glow: [59, 130, 246],
  };
}

function rgba(rgb: [number, number, number], a: number): string {
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${a.toFixed(3)})`;
}

function lerpColor(
  cur: [number, number, number],
  target: [number, number, number],
  alpha: number
): [number, number, number] {
  return [
    cur[0] + (target[0] - cur[0]) * alpha,
    cur[1] + (target[1] - cur[1]) * alpha,
    cur[2] + (target[2] - cur[2]) * alpha,
  ];
}

function sampleAnalyser(
  analyser: AnalyserNode | null,
  freqBuf: Uint8Array<ArrayBuffer>,
  timeBuf: Uint8Array<ArrayBuffer>
): { bass: number; mid: number; treble: number; energy: number } {
  if (!analyser) return { bass: 0, mid: 0, treble: 0, energy: 0 };
  analyser.getByteFrequencyData(freqBuf);
  analyser.getByteTimeDomainData(timeBuf);

  const len = freqBuf.length;
  const bassEnd = Math.max(2, Math.floor(len * 0.14));
  const midEnd = Math.max(bassEnd + 2, Math.floor(len * 0.48));

  let bassSum = 0;
  let midSum = 0;
  let trebleSum = 0;

  for (let i = 0; i < len; i++) {
    const v = freqBuf[i] / 255;
    if (i < bassEnd) bassSum += v;
    else if (i < midEnd) midSum += v;
    else trebleSum += v;
  }

  const bass = bassSum / bassEnd;
  const mid = midSum / Math.max(1, midEnd - bassEnd);
  const treble = trebleSum / Math.max(1, len - midEnd);

  let rmsSq = 0;
  for (let i = 0; i < timeBuf.length; i++) {
    const centered = (timeBuf[i] - 128) / 128;
    rmsSq += centered * centered;
  }
  const rms = Math.min(1, Math.sqrt(rmsSq / timeBuf.length) * 3.2);
  const energy = Math.min(1, Math.max(rms, bass * 0.5 + mid * 0.55 + treble * 0.25));
  return { bass, mid, treble, energy };
}

/** Crisp Astrolabe Reticle + Bilateral Real-Time FFT Spectrogram Overlay matching reference artwork */
function drawPersonaHudOverlay(params: {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  dpr: number;
  cx: number;
  cy: number;
  minDim: number;
  splitLerp: number;
  t: number;
  freqIn: Uint8Array;
  freqOut: Uint8Array;
  inEnergy: number;
  outEnergy: number;
  isMuted: boolean;
  status: LiveVisualCanvasProps['status'];
}): void {
  const { ctx, w, h, dpr, cx, cy, minDim, splitLerp, t, freqIn, freqOut, inEnergy, outEnergy, isMuted, status } = params;
  ctx.clearRect(0, 0, w, h);

  const activeEnergy = Math.max(outEnergy, isMuted ? 0 : inEnergy);
  const activeFreq =
    status === 'speaking' || outEnergy > inEnergy ? freqOut : isMuted ? freqOut : freqIn;

  // 1. Subtle Concentric Astrolabe Reticle & Astronomical Glyphs
  ctx.save();
  const baseRadius = minDim * 0.31;
  const ringMultipliers = [0.76, 1.0, 1.24, 1.48];
  for (let i = 0; i < ringMultipliers.length; i++) {
    const r = baseRadius * ringMultipliers[i] * (1 + activeEnergy * 0.015);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.lineWidth = (i === 1 ? 1.15 : 0.85) * dpr;
    ctx.strokeStyle = `rgba(203, 213, 225, ${(0.075 + (i % 2 === 0 ? 0.045 : 0.025) + activeEnergy * 0.04).toFixed(3)})`;
    ctx.stroke();
  }

  // Faint radial meridian crosshairs & degree spokes
  const spokes = 12;
  ctx.lineWidth = 0.75 * dpr;
  ctx.strokeStyle = 'rgba(147, 197, 253, 0.07)';
  for (let i = 0; i < spokes; i++) {
    const ang = (i / spokes) * Math.PI * 2 + Math.sin(t * 0.08) * 0.04;
    const innerR = baseRadius * 0.76;
    const outerR = baseRadius * 1.48;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * innerR, cy + Math.sin(ang) * innerR);
    ctx.lineTo(cx + Math.cos(ang) * outerR, cy + Math.sin(ang) * outerR);
    ctx.stroke();
  }

  // Full horizontal horizon axis passing softly through eye plane
  const horizonGrad = ctx.createLinearGradient(0, cy, w, cy);
  horizonGrad.addColorStop(0, 'rgba(125, 211, 252, 0)');
  horizonGrad.addColorStop(0.25, 'rgba(125, 211, 252, 0.14)');
  horizonGrad.addColorStop(0.5, 'rgba(186, 230, 253, 0.2)');
  horizonGrad.addColorStop(0.75, 'rgba(125, 211, 252, 0.14)');
  horizonGrad.addColorStop(1, 'rgba(125, 211, 252, 0)');
  ctx.strokeStyle = horizonGrad;
  ctx.lineWidth = 0.9 * dpr;
  ctx.beginPath();
  ctx.moveTo(w * 0.03, cy);
  ctx.lineTo(w * (0.97 - splitLerp * 0.45), cy);
  ctx.stroke();

  // Faint orbiting astronomical glyphs along mid astrolabe band
  const glyphs = ['☉', '☽', '△', '☿', '♃', '♄', '☊', '☋'];
  ctx.font = `${Math.round(13 * dpr)}px ui-serif, Georgia, serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < glyphs.length; i++) {
    const theta = (i / glyphs.length) * Math.PI * 2 + t * 0.025;
    const gr = baseRadius * 1.13;
    const gx = cx + Math.cos(theta) * gr;
    const gy = cy + Math.sin(theta) * gr;
    ctx.fillStyle = `rgba(186, 230, 253, ${(0.18 + activeEnergy * 0.12).toFixed(3)})`;
    ctx.fillText(glyphs[i], gx, gy);
  }
  ctx.restore();

  // 2. Subtle Edge Telemetry Framing Brackets
  ctx.save();
  const pad = 18 * dpr;
  const tickLen = 6 * dpr;
  ctx.strokeStyle = 'rgba(147, 197, 253, 0.22)';
  ctx.lineWidth = 1.0 * dpr;

  // Left vertical measurement ruler
  const rulerTop = h * 0.34;
  const rulerBot = h * 0.66;
  ctx.beginPath();
  ctx.moveTo(pad + 12 * dpr, rulerTop);
  ctx.lineTo(pad, rulerTop);
  ctx.lineTo(pad, rulerBot);
  ctx.lineTo(pad + 12 * dpr, rulerBot);
  for (let s = 1; s < 10; s++) {
    const ry = rulerTop + ((rulerBot - rulerTop) * s) / 10;
    ctx.moveTo(pad, ry);
    ctx.lineTo(pad + (s === 5 ? tickLen * 1.4 : tickLen * 0.7), ry);
  }
  ctx.stroke();

  // Right vertical measurement ruler (visible when full-screen)
  if (splitLerp < 0.35) {
    const rightX = w - pad;
    ctx.globalAlpha = 1 - splitLerp * 2.8;
    ctx.beginPath();
    ctx.moveTo(rightX - 12 * dpr, rulerTop);
    ctx.lineTo(rightX, rulerTop);
    ctx.lineTo(rightX, rulerBot);
    ctx.lineTo(rightX - 12 * dpr, rulerBot);
    for (let s = 1; s < 10; s++) {
      const ry = rulerTop + ((rulerBot - rulerTop) * s) / 10;
      ctx.moveTo(rightX, ry);
      ctx.lineTo(rightX - (s === 5 ? tickLen * 1.4 : tickLen * 0.7), ry);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.restore();

  // Subtle corner framing border & delicate crosshair reticle ticks
  ctx.save();
  const framePad = 14 * dpr;
  const cornerLen = 28 * dpr;
  ctx.strokeStyle = 'rgba(125, 211, 252, 0.14)';
  ctx.lineWidth = 0.9 * dpr;
  ctx.beginPath();
  // Bottom-left bracket
  ctx.moveTo(framePad, h - framePad - cornerLen);
  ctx.lineTo(framePad, h - framePad);
  ctx.lineTo(framePad + cornerLen, h - framePad);
  // Bottom-right bracket
  ctx.moveTo(w - framePad - cornerLen, h - framePad);
  ctx.lineTo(w - framePad, h - framePad);
  ctx.lineTo(w - framePad, h - framePad - cornerLen);
  ctx.stroke();
  ctx.restore();

  // 3. Real-Time Bilateral FFT Spectrogram Harmonics Meter across Dissolving Chest Zone
  ctx.save();
  const specY = cy + minDim * 0.285;
  const specHalfW = Math.min(w * (0.28 - splitLerp * 0.09), minDim * 0.41);
  const maxAmp = minDim * (0.048 + activeEnergy * 0.072);

  // Horizontal glowing center baseline
  const axisGrad = ctx.createLinearGradient(cx - specHalfW * 1.12, specY, cx + specHalfW * 1.12, specY);
  axisGrad.addColorStop(0, 'rgba(148, 163, 184, 0)');
  axisGrad.addColorStop(0.22, 'rgba(186, 230, 253, 0.52)');
  axisGrad.addColorStop(0.5, 'rgba(248, 250, 252, 0.96)');
  axisGrad.addColorStop(0.78, 'rgba(186, 230, 253, 0.52)');
  axisGrad.addColorStop(1, 'rgba(148, 163, 184, 0)');
  ctx.strokeStyle = axisGrad;
  ctx.lineWidth = 1.2 * dpr;
  ctx.beginPath();
  ctx.moveTo(cx - specHalfW * 1.12, specY);
  ctx.lineTo(cx + specHalfW * 1.12, specY);
  ctx.stroke();

  // Central glow bloom behind spectrogram core
  const specHalo = ctx.createRadialGradient(cx, specY, 2 * dpr, cx, specY, specHalfW * 0.68);
  specHalo.addColorStop(0, `rgba(125, 211, 252, ${(0.22 + activeEnergy * 0.3).toFixed(3)})`);
  specHalo.addColorStop(0.55, `rgba(59, 130, 246, ${(0.08 + activeEnergy * 0.14).toFixed(3)})`);
  specHalo.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = specHalo;
  ctx.fillRect(cx - specHalfW, specY - maxAmp * 1.6, specHalfW * 2, maxAmp * 3.2);

  // Layered smooth harmonic sine waves (real audio modulation + luminous celestial breathing wave)
  const waveLayers = 3;
  for (let layer = 0; layer < waveLayers; layer++) {
    ctx.beginPath();
    const steps = 96;
    const freqScale = 3.5 + layer * 2.4;
    const speed = 2.9 + layer * 1.3;
    for (let i = 0; i <= steps; i++) {
      const u = (i / steps) * 2 - 1; // -1..1
      const env = Math.pow(Math.max(0, 1 - Math.abs(u)), 1.45);
      const bin = Math.min(
        activeFreq.length - 1,
        Math.floor(Math.abs(u) * (activeFreq.length * 0.55))
      );
      const fftVal = (activeFreq[bin] || 0) / 255;
      const shimmer = 0.22 + 0.12 * Math.sin(u * 10 + t * speed + layer * 1.7);
      const amp = (shimmer + fftVal * (0.55 + activeEnergy * 0.95)) * env * maxAmp;
      const yOff = Math.sin(u * Math.PI * freqScale + t * speed * (layer % 2 === 0 ? 1 : -1)) * amp;
      const px = cx + u * specHalfW;
      const py = specY + yOff;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle =
      layer === 0
        ? `rgba(224, 242, 254, ${(0.62 + activeEnergy * 0.34).toFixed(3)})`
        : `rgba(96, 165, 250, ${(0.34 + activeEnergy * 0.26).toFixed(3)})`;
    ctx.lineWidth = (layer === 0 ? 1.45 : 0.95) * dpr;
    ctx.stroke();
  }

  // Bilateral symmetric vertical FFT harmonic needles
  const barPairs = 46;
  ctx.lineCap = 'round';
  for (let i = 0; i < barPairs; i++) {
    const frac = i / barPairs; // 0 at center, 1 at outer wing
    const edgeFade = Math.pow(1 - frac, 0.92);
    const binIdx = Math.min(activeFreq.length - 1, Math.floor(frac * (activeFreq.length * 0.62)));
    const binMag = (activeFreq[binIdx] || 0) / 255;
    const carrier = 0.14 + 0.11 * Math.abs(Math.sin(t * 2.3 + i * 0.42));
    const barH = (carrier + binMag * (0.62 + activeEnergy * 0.88)) * edgeFade * maxAmp * 1.18;

    const dx = frac * specHalfW * 0.96;
    const alpha = (0.34 + binMag * 0.64) * edgeFade;
    ctx.strokeStyle =
      binMag > 0.42
        ? `rgba(240, 249, 255, ${alpha.toFixed(3)})`
        : `rgba(125, 211, 252, ${alpha.toFixed(3)})`;
    ctx.lineWidth = (frac < 0.25 ? 1.55 : 1.15) * dpr;

    ctx.beginPath();
    ctx.moveTo(cx + dx, specY - barH);
    ctx.lineTo(cx + dx, specY + barH);
    if (i > 0) {
      ctx.moveTo(cx - dx, specY - barH);
      ctx.lineTo(cx - dx, specY + barH);
    }
    ctx.stroke();
  }
  ctx.restore();
}

export const LiveVisualCanvas: React.FC<LiveVisualCanvasProps> = ({
  visualStyle,
  status,
  mode,
  isMuted,
  isLocalMode = false,
  splitActive = false,
  avatarGender = 'female',
  avatarRigCommand = null,
  inputAnalyserRef,
  outputAnalyserRef,
}) => {
  const webglCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hudCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const threeSceneRef = useRef<ConstellationThreeScene | null>(null);

  const propsRef = useRef({
    visualStyle,
    status,
    mode,
    isMuted,
    isLocalMode,
    splitActive,
    avatarGender,
    avatarRigCommand,
  });
  propsRef.current = {
    visualStyle,
    status,
    mode,
    isMuted,
    isLocalMode,
    splitActive,
    avatarGender,
    avatarRigCommand,
  };

  useEffect(() => {
    const hudCanvas = hudCanvasRef.current;
    const webglCanvas = webglCanvasRef.current;
    if (!hudCanvas) return;
    const ctx = hudCanvas.getContext('2d');
    if (!ctx) return;

    let lastRigCmdId: string | null = null;
    let lastRenderedMs = performance.now();

    const particles: Particle[] = Array.from({ length: 40 }, (_, idx) => ({
      angle: (idx / 40) * Math.PI * 2 + Math.random() * 0.3,
      distFactor: 1.08 + Math.random() * 0.72,
      speed: (Math.random() > 0.5 ? 1 : -1) * (0.08 + Math.random() * 0.22),
      size: 1.2 + Math.random() * 2.4,
      alpha: 0.2 + Math.random() * 0.55,
      phase: Math.random() * Math.PI * 2,
    }));

    const freqIn = new Uint8Array(new ArrayBuffer(128));
    const timeIn = new Uint8Array(new ArrayBuffer(256));
    const freqOut = new Uint8Array(new ArrayBuffer(128));
    const timeOut = new Uint8Array(new ArrayBuffer(256));

    let smoothInEnergy = 0;
    let smoothOutEnergy = 0;
    let paletteState: Palette = getPalette(
      propsRef.current.status,
      propsRef.current.mode,
      propsRef.current.isMuted
    );
    let splitLerp = 0;
    let rafId = 0;

    const ensureThreeScene = () => {
      if (!threeSceneRef.current && webglCanvas) {
        threeSceneRef.current = new ConstellationThreeScene(webglCanvas);
      }
      return threeSceneRef.current;
    };

    const resize = (localMode: boolean) => {
      const dpr = localMode ? 1 : Math.min(window.devicePixelRatio || 1, 2);
      const rect = hudCanvas.getBoundingClientRect();
      const w = Math.max(1, Math.floor(rect.width * dpr));
      const h = Math.max(1, Math.floor(rect.height * dpr));
      if (hudCanvas.width !== w || hudCanvas.height !== h) {
        hudCanvas.width = w;
        hudCanvas.height = h;
      }
      return dpr;
    };

    const drawLiquidBlob = (
      cx: number,
      cy: number,
      baseR: number,
      t: number,
      freqBins: Uint8Array,
      energy: number,
      wobbleAmp: number,
      phaseOffset: number
    ) => {
      const points = 72;
      const coords: Array<{ x: number; y: number }> = [];
      for (let i = 0; i < points; i++) {
        const theta = (i / points) * Math.PI * 2;
        const binIdx = Math.floor(((i % 24) / 24) * 44);
        const freqVal = (freqBins[binIdx] || 0) / 255;
        const harmonic =
          Math.sin(theta * 3 + t * 1.9 + phaseOffset) * (0.045 + energy * 0.08) +
          Math.cos(theta * 5 - t * 2.4 + phaseOffset * 1.4) * (0.028 + freqVal * wobbleAmp) +
          Math.sin(theta * 8 + t * 3.1) * (freqVal * wobbleAmp * 0.55);
        const r = baseR * (1 + harmonic);
        coords.push({
          x: cx + Math.cos(theta) * r,
          y: cy + Math.sin(theta) * r,
        });
      }

      ctx.beginPath();
      for (let i = 0; i < points; i++) {
        const cur = coords[i];
        const next = coords[(i + 1) % points];
        const mx = (cur.x + next.x) * 0.5;
        const my = (cur.y + next.y) * 0.5;
        if (i === 0) {
          const prev = coords[points - 1];
          ctx.moveTo((prev.x + cur.x) * 0.5, (prev.y + cur.y) * 0.5);
        }
        ctx.quadraticCurveTo(cur.x, cur.y, mx, my);
      }
      ctx.closePath();
    };

    const renderFrame = (nowMs: number) => {
      const {
        visualStyle: style,
        status: st,
        mode: liveMode,
        isMuted: muted,
        isLocalMode: localMode,
        splitActive: isSplit,
        avatarGender: gender,
        avatarRigCommand: rigCmd,
      } = propsRef.current;

      if (localMode && nowMs - lastRenderedMs < 32) {
        rafId = requestAnimationFrame(renderFrame);
        return;
      }

      const dpr = resize(localMode);
      const dt = (nowMs - lastRenderedMs) * 0.001;
      lastRenderedMs = nowMs;
      const w = hudCanvas.width;
      const h = hudCanvas.height;
      const targetSplit = isSplit && w >= 768 * dpr ? 1 : 0;
      splitLerp += (targetSplit - splitLerp) * 0.085;
      const stageScale = 1 - splitLerp * 0.22;

      const cx = w * (0.5 - splitLerp * 0.285);
      const cy = h * 0.46;
      const minDim = Math.min(w, h) * stageScale;
      const t = nowMs * 0.001;

      const inSample = muted
        ? { bass: 0, mid: 0, treble: 0, energy: 0 }
        : sampleAnalyser(inputAnalyserRef.current, freqIn, timeIn);
      const outSample = sampleAnalyser(outputAnalyserRef.current, freqOut, timeOut);

      smoothInEnergy += (inSample.energy - smoothInEnergy) * 0.24;
      smoothOutEnergy += (outSample.energy - smoothOutEnergy) * 0.28;

      if (style === 'persona') {
        const threeScene = ensureThreeScene();
        if (threeScene) {
          if (rigCmd && rigCmd.id !== lastRigCmdId) {
            lastRigCmdId = rigCmd.id;
            threeScene.applyRigCommand(rigCmd, t);
          }
          threeScene.render({
            width: w,
            height: h,
            dpr,
            splitLerp,
            t,
            dt,
            status: st,
            mode: liveMode,
            isMuted: muted,
            gender,
            inSample,
            outSample,
          });
        }
        drawPersonaHudOverlay({
          ctx,
          w,
          h,
          dpr,
          cx,
          cy,
          minDim,
          splitLerp,
          t,
          freqIn,
          freqOut,
          inEnergy: smoothInEnergy,
          outEnergy: smoothOutEnergy,
          isMuted: muted,
          status: st,
        });
        rafId = requestAnimationFrame(renderFrame);
        return;
      }

      const targetPal = getPalette(st, liveMode, muted);
      paletteState = {
        primary: lerpColor(paletteState.primary, targetPal.primary, 0.06),
        secondary: lerpColor(paletteState.secondary, targetPal.secondary, 0.06),
        accent: lerpColor(paletteState.accent, targetPal.accent, 0.06),
        glow: lerpColor(paletteState.glow, targetPal.glow, 0.06),
      };

      const activeEnergy =
        st === 'speaking'
          ? Math.max(smoothOutEnergy, smoothInEnergy * 0.4)
          : Math.max(smoothInEnergy, smoothOutEnergy * 0.7);
      const activeFreq = st === 'speaking' || smoothOutEnergy > smoothInEnergy ? freqOut : freqIn;
      const activeTime = st === 'speaking' || smoothOutEnergy > smoothInEnergy ? timeOut : timeIn;

      // Clear & deep atmospheric backdrop
      ctx.clearRect(0, 0, w, h);
      const bgGrad = ctx.createRadialGradient(cx, cy, minDim * 0.04, cx, cy, minDim * 0.78);
      bgGrad.addColorStop(0, rgba(paletteState.glow, 0.14 + activeEnergy * 0.16));
      bgGrad.addColorStop(0.45, rgba(paletteState.secondary, 0.06 + activeEnergy * 0.06));
      bgGrad.addColorStop(1, 'rgba(6, 7, 11, 1)');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // Ambient floating particles
      for (const p of particles) {
        p.angle += p.speed * (0.008 + activeEnergy * 0.025);
        const orbitR =
          minDim * 0.24 * p.distFactor +
          Math.sin(t * 1.4 + p.phase) * 14 * dpr +
          activeEnergy * 24 * dpr;
        const px = cx + Math.cos(p.angle) * orbitR;
        const py = cy + Math.sin(p.angle) * orbitR * 0.92;
        const alpha = p.alpha * (0.45 + activeEnergy * 0.65);
        ctx.beginPath();
        ctx.arc(px, py, p.size * dpr * (1 + activeEnergy * 0.4), 0, Math.PI * 2);
        ctx.fillStyle = rgba(paletteState.accent, Math.min(0.9, alpha));
        ctx.fill();
      }

      const baseR = minDim * (0.215 + activeEnergy * 0.065) + Math.sin(t * 1.7) * 5 * dpr;

      // Outer ambient bloom
      const outerHalo = ctx.createRadialGradient(cx, cy, baseR * 0.5, cx, cy, baseR * 2.1);
      outerHalo.addColorStop(0, rgba(paletteState.glow, 0.34 + activeEnergy * 0.28));
      outerHalo.addColorStop(0.55, rgba(paletteState.secondary, 0.12 + activeEnergy * 0.12));
      outerHalo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = outerHalo;
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * 2.1, 0, Math.PI * 2);
      ctx.fill();

      // Layer 1: Secondary plasma veil
      drawLiquidBlob(cx, cy, baseR * 1.12, t * 0.9, activeFreq, activeEnergy, 0.11, 0);
      const veilGrad = ctx.createLinearGradient(cx - baseR, cy - baseR, cx + baseR, cy + baseR);
      veilGrad.addColorStop(0, rgba(paletteState.secondary, 0.36 + activeEnergy * 0.25));
      veilGrad.addColorStop(1, rgba(paletteState.primary, 0.28 + activeEnergy * 0.25));
      ctx.fillStyle = veilGrad;
      ctx.fill();

      // Layer 2: Primary organic liquid orb
      drawLiquidBlob(cx, cy, baseR, t * 1.15, activeFreq, activeEnergy, 0.15, 2.1);
      const orbGrad = ctx.createRadialGradient(
        cx - baseR * 0.28,
        cy - baseR * 0.3,
        baseR * 0.08,
        cx,
        cy,
        baseR * 1.18
      );
      orbGrad.addColorStop(0, rgba(paletteState.accent, 0.88));
      orbGrad.addColorStop(0.42, rgba(paletteState.primary, 0.72));
      orbGrad.addColorStop(0.85, rgba(paletteState.secondary, 0.58));
      orbGrad.addColorStop(1, rgba(paletteState.glow, 0.2));
      ctx.fillStyle = orbGrad;
      ctx.fill();

      // Specular glass highlight + inner border glow
      ctx.lineWidth = 1.6 * dpr;
      ctx.strokeStyle = rgba(paletteState.accent, 0.45 + activeEnergy * 0.35);
      ctx.stroke();

      // Oscilloscope outer waveform ring
      ctx.beginPath();
      const ringSamples = 96;
      for (let i = 0; i <= ringSamples; i++) {
        const theta = (i / ringSamples) * Math.PI * 2;
        const idx = Math.floor((i / ringSamples) * (activeTime.length - 1));
        const wave = ((activeTime[idx] || 128) - 128) / 128;
        const ringR = baseR * 1.24 + wave * (12 + activeEnergy * 46) * dpr;
        const rx = cx + Math.cos(theta) * ringR;
        const ry = cy + Math.sin(theta) * ringR;
        if (i === 0) ctx.moveTo(rx, ry);
        else ctx.lineTo(rx, ry);
      }
      ctx.closePath();
      ctx.lineWidth = 1.5 * dpr;
      ctx.strokeStyle = rgba(paletteState.accent, 0.24 + activeEnergy * 0.5);
      ctx.stroke();

      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => {
      cancelAnimationFrame(rafId);
      if (threeSceneRef.current) {
        threeSceneRef.current.dispose();
        threeSceneRef.current = null;
      }
    };
  }, [inputAnalyserRef, outputAnalyserRef]);

  return (
    <div className="absolute inset-0 w-full h-full pointer-events-none" aria-hidden="true">
      <canvas
        ref={webglCanvasRef}
        className={visualStyle === 'persona' ? 'absolute inset-0 w-full h-full block' : 'hidden'}
      />
      <canvas ref={hudCanvasRef} className="absolute inset-0 w-full h-full block" />
    </div>
  );
};
