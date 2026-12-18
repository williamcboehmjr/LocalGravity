import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface QueuedAudioSlot {
  pcmBuffer: Buffer;
  sampleRate: number;
  resolve: (res: any) => void;
  reject: (err: Error) => void;
}

export interface MiniCpmStreamHandlers {
  onAudio?: (pcm16Base64: string, sampleRate: number, text?: string) => void;
  onText?: (text: string) => void;
  onTurnComplete?: () => void;
}

export class MiniCpmLiveWorker {
  private static instance: MiniCpmLiveWorker | null = null;
  private proc: ChildProcess | null = null;
  private rl: readline.Interface | null = null;
  private pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private queue: Promise<void> = Promise.resolve();
  private loaded = false;
  private handlers: MiniCpmStreamHandlers = {};
  private idleUnloadTimer: NodeJS.Timeout | null = null;
  private audioInFlight = false;
  private pendingAudioSlot: QueuedAudioSlot | null = null;
  private readonly repoRoot: string;

  private constructor(repoRoot: string) {
    this.repoRoot = repoRoot;
  }

  public static getInstance(repoRoot?: string): MiniCpmLiveWorker {
    if (!MiniCpmLiveWorker.instance) {
      MiniCpmLiveWorker.instance = new MiniCpmLiveWorker(repoRoot || process.cwd());
    }
    return MiniCpmLiveWorker.instance;
  }

  public static async unloadIfActive(): Promise<void> {
    const inst = MiniCpmLiveWorker.instance;
    if (!inst) return;
    inst.cancelIdleUnload();
    if (inst.isLoaded() || inst.hasLiveProcess()) {
      await inst.unload();
    }
  }

  public hasLiveProcess(): boolean {
    return Boolean(this.proc && this.proc.exitCode === null && !this.proc.killed);
  }

  public setStreamHandlers(handlers: MiniCpmStreamHandlers): void {
    this.handlers = handlers;
  }

  public isLoaded(): boolean {
    return this.loaded && this.hasLiveProcess();
  }

  public cancelIdleUnload(): void {
    if (this.idleUnloadTimer) {
      clearTimeout(this.idleUnloadTimer);
      this.idleUnloadTimer = null;
    }
  }

  public scheduleIdleUnload(delayMs = 30_000): void {
    this.cancelIdleUnload();
    if (!this.isLoaded() && !this.hasLiveProcess()) return;
    this.idleUnloadTimer = setTimeout(() => {
      this.idleUnloadTimer = null;
      void this.unload();
    }, delayMs);
    this.idleUnloadTimer.unref?.();
  }

  private resolvePythonExe(): string {
    const candidates = [
      path.join(this.repoRoot, '.runtime', 'minicpm-venv', 'Scripts', 'python.exe'),
      path.join(this.repoRoot, '.runtime', 'minicpm-venv', 'bin', 'python'),
      'python',
    ];
    for (const c of candidates) {
      if (c === 'python' || fs.existsSync(c)) return c;
    }
    return 'python';
  }

  private resolveWorkerScript(): string {
    const candidates = [
      path.join(this.repoRoot, 'server', 'python', 'minicpm_live_worker.py'),
      path.join(this.repoRoot, 'python', 'minicpm_live_worker.py'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return candidates[0];
  }

  private ensureStarted(): void {
    if (this.hasLiveProcess()) {
      return;
    }

    const pythonExe = this.resolvePythonExe();
    const scriptPath = this.resolveWorkerScript();
    if (!fs.existsSync(scriptPath)) {
      throw new Error(`MiniCPM live worker script missing: ${scriptPath}`);
    }

    const child = spawn(pythonExe, ['-u', scriptPath], {
      cwd: this.repoRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
      },
    });

    this.proc = child;
    this.rl = readline.createInterface({ input: child.stdout! });

    this.rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed: any;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return;
      }

      if (parsed?.event === 'audio') {
        this.handlers.onAudio?.(
          String(parsed.pcm16_b64 || ''),
          Number(parsed.sample_rate || 24000),
          typeof parsed.text === 'string' ? parsed.text : undefined
        );
        return;
      }
      if (parsed?.event === 'text') {
        this.handlers.onText?.(String(parsed.text || ''));
        return;
      }
      if (parsed?.event === 'turn_complete') {
        this.handlers.onTurnComplete?.();
        return;
      }

      const reqId = Number(parsed?.id);
      const entry = this.pending.get(reqId);
      if (!entry) return;
      this.pending.delete(reqId);
      clearTimeout(entry.timer);
      if (parsed?.ok === false) {
        entry.reject(new Error(String(parsed.error || 'MiniCPM live worker error')));
      } else {
        entry.resolve(parsed);
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const msg = chunk.toString('utf-8').trim();
      if (msg && !msg.includes('UserWarning') && !msg.includes('FutureWarning')) {
        console.warn(`[MiniCpmLiveWorker] ${msg.slice(0, 400)}`);
      }
    });

    child.on('exit', (code) => {
      this.loaded = false;
      this.audioInFlight = false;
      if (this.pendingAudioSlot) {
        this.pendingAudioSlot.resolve({ ok: true, spoke: false });
        this.pendingAudioSlot = null;
      }
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`MiniCPM live worker exited (code ${code ?? 'unknown'})`));
        this.pending.delete(id);
      }
      if (this.proc === child) {
        this.proc = null;
        this.rl = null;
      }
    });
  }

  private writeRequest(payload: Record<string, any>, timeoutMs: number): Promise<any> {
    return new Promise<any>((resolve, reject) => {
      try {
        this.ensureStarted();
      } catch (err: any) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      if (!this.proc || !this.proc.stdin || !this.proc.stdin.writable) {
        reject(new Error('MiniCPM live worker stdin unavailable'));
        return;
      }

      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MiniCPM live worker command "${payload.cmd}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ ...payload, id }) + '\n');
    });
  }

  private sendImmediateCommand(payload: Record<string, any>, timeoutMs = 5000): Promise<any> {
    if (!this.proc || !this.proc.stdin || !this.proc.stdin.writable) {
      return Promise.resolve({ ok: true });
    }
    return this.writeRequest(payload, timeoutMs);
  }

  private sendCommand(payload: Record<string, any>, timeoutMs = 120000): Promise<any> {
    const task = this.queue.then(() => this.writeRequest(payload, timeoutMs));
    this.queue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  }

  public async ping(timeoutMs = 3000): Promise<boolean> {
    if (!this.hasLiveProcess()) return false;
    try {
      const res = await this.sendImmediateCommand({ cmd: 'ping' }, timeoutMs);
      return Boolean(res?.ok);
    } catch {
      return false;
    }
  }

  public async warmup(): Promise<void> {
    this.cancelIdleUnload();
    if (this.isLoaded()) return;
    await this.sendCommand({ cmd: 'warmup' }, 180_000);
    this.loaded = true;
  }

  public async prepare(systemPrompt: string, gender: 'male' | 'female'): Promise<void> {
    this.cancelIdleUnload();
    await this.sendCommand({ cmd: 'prepare', system_prompt: systemPrompt, gender }, 90_000);
  }

  public sendAudioChunk(pcmBuffer: Buffer, sampleRate = 16000, isLastChunk = false): Promise<any> {
    if (!pcmBuffer || pcmBuffer.length < 1600) {
      if (isLastChunk) {
        return this.endTurn();
      }
      return Promise.resolve({ ok: true, spoke: false });
    }

    if (isLastChunk) {
      if (this.pendingAudioSlot) {
        const queued = this.pendingAudioSlot;
        this.pendingAudioSlot = null;
        this.sendCommand(
          {
            cmd: 'audio_chunk',
            pcm16_b64: queued.pcmBuffer.toString('base64'),
            sample_rate: queued.sampleRate,
            is_last_chunk: false,
          },
          60_000
        ).then(queued.resolve, queued.reject);
      }
      return this.sendCommand(
        {
          cmd: 'audio_chunk',
          pcm16_b64: pcmBuffer.toString('base64'),
          sample_rate: sampleRate,
          is_last_chunk: true,
        },
        60_000
      );
    }

    if (this.audioInFlight) {
      if (this.pendingAudioSlot) {
        this.pendingAudioSlot.resolve({ ok: true, spoke: false, dropped: true });
      }
      return new Promise((resolve, reject) => {
        this.pendingAudioSlot = { pcmBuffer, sampleRate, resolve, reject };
      });
    }

    return this.dispatchAudioChunk(pcmBuffer, sampleRate);
  }

  public pushAudioChunk(pcmBuffer: Buffer, sampleRate = 16000, isLastChunk = false): Promise<any> {
    return this.sendAudioChunk(pcmBuffer, sampleRate, isLastChunk);
  }

  public endTurn(): Promise<any> {
    this.cancelIdleUnload();
    if (this.pendingAudioSlot) {
      const queued = this.pendingAudioSlot;
      this.pendingAudioSlot = null;
      this.sendCommand(
        {
          cmd: 'audio_chunk',
          pcm16_b64: queued.pcmBuffer.toString('base64'),
          sample_rate: queued.sampleRate,
          is_last_chunk: true,
        },
        60_000
      ).then(queued.resolve, queued.reject);
      return Promise.resolve({ ok: true });
    }
    return this.sendCommand({ cmd: 'end_turn' }, 60_000);
  }

  private async dispatchAudioChunk(pcmBuffer: Buffer, sampleRate: number): Promise<any> {
    this.audioInFlight = true;
    try {
      return await this.sendCommand(
        {
          cmd: 'audio_chunk',
          pcm16_b64: pcmBuffer.toString('base64'),
          sample_rate: sampleRate,
          is_last_chunk: false,
        },
        60_000
      );
    } finally {
      this.audioInFlight = false;
      const next = this.pendingAudioSlot;
      if (next) {
        this.pendingAudioSlot = null;
        void this.dispatchAudioChunk(next.pcmBuffer, next.sampleRate).then(next.resolve, next.reject);
      }
    }
  }

  public async sendTextTurn(text: string): Promise<void> {
    const clean = text.trim();
    if (!clean) return;
    this.cancelIdleUnload();
    await this.sendCommand({ cmd: 'text_turn', text: clean }, 60_000);
  }

  public interrupt(): void {
    if (this.pendingAudioSlot) {
      this.pendingAudioSlot.resolve({ ok: true, spoke: false, dropped: true });
      this.pendingAudioSlot = null;
    }
    void this.sendImmediateCommand({ cmd: 'interrupt' }, 3000).catch(() => {});
  }

  public async unload(): Promise<void> {
    this.cancelIdleUnload();
    this.loaded = false;
    if (this.pendingAudioSlot) {
      this.pendingAudioSlot.resolve({ ok: true, spoke: false, dropped: true });
      this.pendingAudioSlot = null;
    }
    if (!this.hasLiveProcess()) {
      this.shutdown();
      return;
    }
    try {
      await this.sendImmediateCommand({ cmd: 'interrupt' }, 1500).catch(() => {});
      await this.sendCommand({ cmd: 'unload' }, 2500);
    } catch {}
    // Always terminate python worker on unload so Windows/CUDA releases 100% of VRAM (0 MB)
    this.shutdown();
  }

  public shutdown(): void {
    this.cancelIdleUnload();
    this.loaded = false;
    this.audioInFlight = false;
    if (this.pendingAudioSlot) {
      this.pendingAudioSlot.resolve({ ok: true, spoke: false, dropped: true });
      this.pendingAudioSlot = null;
    }
    try {
      this.rl?.close();
    } catch {}
    this.rl = null;
    if (this.hasLiveProcess()) {
      try {
        this.proc!.kill();
      } catch {}
    }
    this.proc = null;
  }
}
