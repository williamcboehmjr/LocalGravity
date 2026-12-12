import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class LocalVoiceWorker {
  private static instance: LocalVoiceWorker | null = null;
  private proc: ChildProcess | null = null;
  private rl: readline.Interface | null = null;
  private pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private queue: Promise<void> = Promise.resolve();
  private idleTimer: NodeJS.Timeout | null = null;
  private warmed = false;
  private readonly repoRoot: string;

  private constructor(repoRoot: string) {
    this.repoRoot = repoRoot;
  }

  public static getInstance(repoRoot?: string): LocalVoiceWorker {
    if (!LocalVoiceWorker.instance) {
      LocalVoiceWorker.instance = new LocalVoiceWorker(repoRoot || process.cwd());
    }
    return LocalVoiceWorker.instance;
  }

  private resolvePythonExe(): string {
    const candidates = [
      path.join(this.repoRoot, '.runtime', 'voice-venv', 'Scripts', 'python.exe'),
      path.join(this.repoRoot, '.runtime', 'voice-venv', 'bin', 'python'),
      'python',
    ];
    for (const c of candidates) {
      if (c === 'python' || fs.existsSync(c)) return c;
    }
    return 'python';
  }

  private resolveWorkerScript(): string {
    const candidates = [
      path.join(this.repoRoot, 'server', 'python', 'local_voice_worker.py'),
      path.join(this.repoRoot, 'python', 'local_voice_worker.py'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return candidates[0];
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }
    this.idleTimer = setTimeout(() => {
      this.shutdown();
    }, 30 * 60 * 1000);
    this.idleTimer.unref?.();
  }

  public isWarmed(): boolean {
    return this.warmed && Boolean(this.proc && this.proc.exitCode === null && !this.proc.killed);
  }

  private ensureStarted(): void {
    if (this.proc && this.proc.exitCode === null && !this.proc.killed) {
      this.resetIdleTimer();
      return;
    }

    const pythonExe = this.resolvePythonExe();
    const scriptPath = this.resolveWorkerScript();
    if (!fs.existsSync(scriptPath)) {
      throw new Error(`Local voice worker script missing: ${scriptPath}`);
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
      const reqId = Number(parsed?.id);
      const entry = this.pending.get(reqId);
      if (!entry) return;
      this.pending.delete(reqId);
      clearTimeout(entry.timer);
      if (parsed?.ok === false) {
        entry.reject(new Error(String(parsed.error || 'Local voice worker error')));
      } else {
        entry.resolve(parsed);
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const msg = chunk.toString('utf-8').trim();
      if (msg && !msg.includes('UserWarning')) {
        console.warn(`[LocalVoiceWorker] ${msg.slice(0, 300)}`);
      }
    });

    child.on('exit', (code) => {
      this.warmed = false;
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`Local voice worker exited (code ${code ?? 'unknown'})`));
        this.pending.delete(id);
      }
      if (this.proc === child) {
        this.proc = null;
        this.rl = null;
      }
    });

    this.resetIdleTimer();
  }

  private sendCommand(payload: Record<string, any>, timeoutMs = 45000): Promise<any> {
    const task = this.queue.then(
      () =>
        new Promise<any>((resolve, reject) => {
          try {
            this.ensureStarted();
          } catch (err: any) {
            reject(err instanceof Error ? err : new Error(String(err)));
            return;
          }
          if (!this.proc || !this.proc.stdin || !this.proc.stdin.writable) {
            reject(new Error('Local voice worker stdin unavailable'));
            return;
          }

          const id = this.nextId++;
          const timer = setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(`Local voice worker command "${payload.cmd}" timed out after ${timeoutMs}ms`));
          }, timeoutMs);

          this.pending.set(id, { resolve, reject, timer });
          this.proc.stdin.write(JSON.stringify({ ...payload, id }) + '\n');
          this.resetIdleTimer();
        })
    );

    this.queue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  }

  public async warmup(): Promise<void> {
    if (this.isWarmed()) return;
    await this.sendCommand({ cmd: 'warmup' }, 90000);
    this.warmed = true;
  }

  public async transcribePcm16(pcmBuffer: Buffer, sampleRate = 16000): Promise<string> {
    if (!pcmBuffer || pcmBuffer.length < 1600) return '';
    const res = await this.sendCommand(
      {
        cmd: 'stt',
        pcm16_b64: pcmBuffer.toString('base64'),
        sample_rate: sampleRate,
      },
      45000
    );
    return String(res?.text || '').trim();
  }

  public async transcribeAudioFileBase64(audioBase64: string, mimeType = 'audio/webm'): Promise<string> {
    if (!audioBase64) return '';
    let ext = '.webm';
    if (/wav/i.test(mimeType)) ext = '.wav';
    else if (/ogg|opus/i.test(mimeType)) ext = '.ogg';
    else if (/mp3|mpeg/i.test(mimeType)) ext = '.mp3';
    else if (/mp4|m4a/i.test(mimeType)) ext = '.m4a';
    const res = await this.sendCommand(
      {
        cmd: 'stt_file_b64',
        audio_b64: audioBase64,
        ext,
      },
      60000
    );
    return String(res?.text || '').trim();
  }

  public async synthesizePcm16(
    text: string,
    voice = 'af_bella',
    speed = 1.05
  ): Promise<{ pcm16Base64: string; sampleRate: number }> {
    const clean = text.trim();
    if (!clean) return { pcm16Base64: '', sampleRate: 24000 };
    const res = await this.sendCommand(
      {
        cmd: 'tts',
        text: clean,
        voice,
        speed,
      },
      45000
    );
    return {
      pcm16Base64: String(res?.pcm16_b64 || ''),
      sampleRate: Number(res?.sample_rate || 24000),
    };
  }

  public shutdown(): void {
    this.warmed = false;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    try {
      this.rl?.close();
    } catch {}
    this.rl = null;
    if (this.proc && this.proc.exitCode === null && !this.proc.killed) {
      try {
        this.proc.kill();
      } catch {}
    }
    this.proc = null;
  }
}
