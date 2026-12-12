import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalVoiceWorker } from './localVoiceWorker.js';

export interface LocalLiveRamStatus {
  state: 'cold' | 'warming' | 'warm';
  model: string;
  bytesWarmed: number;
  totalBytes: number;
  lastWarmedAt: string | null;
}

export class LocalLiveRamWarmer {
  private static instance: LocalLiveRamWarmer | null = null;
  private status: LocalLiveRamStatus = {
    state: 'cold',
    model: 'qwen2.5:14b',
    bytesWarmed: 0,
    totalBytes: 0,
    lastWarmedAt: null,
  };
  private inFlight: Promise<{
    warmed: boolean;
    bytesRead: number;
    durationMs: number;
    blobPath?: string;
  }> | null = null;
  private backgroundScheduled = false;

  private constructor() {}

  public static getInstance(): LocalLiveRamWarmer {
    if (!LocalLiveRamWarmer.instance) {
      LocalLiveRamWarmer.instance = new LocalLiveRamWarmer();
    }
    return LocalLiveRamWarmer.instance;
  }

  public getStatus(): LocalLiveRamStatus {
    return { ...this.status };
  }

  private resolveOllamaModelsDir(): string {
    const envDir = (process.env.OLLAMA_MODELS || '').trim();
    if (envDir && fs.existsSync(envDir)) return envDir;
    return path.join(os.homedir(), '.ollama', 'models');
  }

  public resolveModelBlobPath(modelName = 'qwen2.5:14b'): string | null {
    const modelsRoot = this.resolveOllamaModelsDir();
    const cleaned = modelName.trim();
    const [repoPart, tagPart = 'latest'] = cleaned.includes(':')
      ? cleaned.split(':', 2)
      : [cleaned, 'latest'];

    const manifestPath = repoPart.includes('/')
      ? path.join(modelsRoot, 'manifests', 'registry.ollama.ai', ...repoPart.split('/'), tagPart)
      : path.join(modelsRoot, 'manifests', 'registry.ollama.ai', 'library', repoPart, tagPart);

    if (!fs.existsSync(manifestPath)) return null;

    try {
      const manifestRaw = fs.readFileSync(manifestPath, 'utf-8');
      const manifest = JSON.parse(manifestRaw);
      const layers = Array.isArray(manifest?.layers) ? manifest.layers : [];
      const modelLayer = layers.find(
        (l: any) => l?.mediaType === 'application/vnd.ollama.image.model' && typeof l?.digest === 'string'
      );
      if (!modelLayer?.digest) return null;
      const blobFile = modelLayer.digest.replace(':', '-');
      const blobPath = path.join(modelsRoot, 'blobs', blobFile);
      return fs.existsSync(blobPath) ? blobPath : null;
    } catch {
      return null;
    }
  }

  public async warmInSysRam(modelName = 'qwen2.5:14b'): Promise<{
    warmed: boolean;
    bytesRead: number;
    durationMs: number;
    blobPath?: string;
  }> {
    if (this.inFlight) return this.inFlight;

    this.inFlight = (async () => {
      const startMs = performance.now();
      const blobPath = this.resolveModelBlobPath(modelName);
      if (!blobPath) {
        return { warmed: false, bytesRead: 0, durationMs: 0 };
      }

      const stat = fs.statSync(blobPath);
      this.status = {
        state: 'warming',
        model: modelName,
        bytesWarmed: 0,
        totalBytes: stat.size,
        lastWarmedAt: this.status.lastWarmedAt,
      };

      const CHUNK_SIZE = 4 * 1024 * 1024;
      const buf = Buffer.allocUnsafe(CHUNK_SIZE);
      let bytesReadTotal = 0;

      const fd = fs.openSync(blobPath, 'r');
      try {
        while (bytesReadTotal < stat.size) {
          const toRead = Math.min(CHUNK_SIZE, stat.size - bytesReadTotal);
          const n = fs.readSync(fd, buf, 0, toRead, bytesReadTotal);
          if (n <= 0) break;
          bytesReadTotal += n;
          this.status.bytesWarmed = bytesReadTotal;
          await new Promise<void>((r) => setTimeout(r, 2));
        }
      } finally {
        fs.closeSync(fd);
      }

      const durationMs = Math.round(performance.now() - startMs);
      this.status = {
        state: 'warm',
        model: modelName,
        bytesWarmed: bytesReadTotal,
        totalBytes: stat.size,
        lastWarmedAt: new Date().toISOString(),
      };
      console.log(
        `[LocalLiveRamWarmer] Warmed ${modelName} (${(bytesReadTotal / 1024 ** 3).toFixed(2)} GB) into OS System RAM page cache in ${(durationMs / 1000).toFixed(1)}s`
      );
      return { warmed: true, bytesRead: bytesReadTotal, durationMs, blobPath };
    })().finally(() => {
      this.inFlight = null;
    });

    return this.inFlight;
  }

  public scheduleBackgroundWarmup(repoRoot: string): void {
    if (this.backgroundScheduled) return;
    this.backgroundScheduled = true;

    const timer = setTimeout(() => {
      void (async () => {
        try {
          await LocalVoiceWorker.getInstance(repoRoot).warmup();
          console.log('[LocalLiveRamWarmer] Local CPU VoiceWorker (Whisper + Kokoro) pre-warmed in RAM (0 MB VRAM).');
        } catch (err: any) {
          console.warn('[LocalLiveRamWarmer] VoiceWorker pre-warm skipped:', err?.message || err);
        }
        try {
          await this.warmInSysRam('qwen2.5:14b');
        } catch (err: any) {
          console.warn('[LocalLiveRamWarmer] SysRAM GGUF pre-warm skipped:', err?.message || err);
        }
      })();
    }, 4000);
    timer.unref?.();
  }
}
