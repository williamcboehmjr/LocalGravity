import { spawn, ChildProcessWithoutNullStreams, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

export interface TerminalOutputListener {
  (chunk: string, stream: 'stdout' | 'stderr'): void;
}

export function resolveDefaultShell(): { bin: string; isPwsh: boolean } {
  if (os.platform() !== 'win32') {
    const envShell = process.env.SHELL?.trim();
    if (envShell && fs.existsSync(envShell)) {
      return { bin: envShell, isPwsh: false };
    }
    const candidates =
      os.platform() === 'darwin'
        ? ['/bin/zsh', '/bin/bash', '/bin/sh']
        : ['/bin/bash', '/usr/bin/bash', '/bin/zsh', '/bin/sh'];
    for (const c of candidates) {
      if (fs.existsSync(c)) return { bin: c, isPwsh: false };
    }
    return { bin: '/bin/sh', isPwsh: false };
  }
  const candidates = [
    'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    `${process.env.LOCALAPPDATA || ''}\\Microsoft\\PowerShell\\pwsh.exe`,
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return { bin: c, isPwsh: true };
  }
  try {
    execSync('where pwsh', { stdio: 'ignore', windowsHide: true });
    return { bin: 'pwsh.exe', isPwsh: true };
  } catch {}
  return { bin: 'powershell.exe', isPwsh: false };
}

/**
 * Unwraps redundant `powershell.exe -NoProfile -Command "..."` wrappers on Windows so inner PowerShell
 * expressions (including `$_`, `$env:...`, and quotes) are executed intact via `-EncodedCommand`.
 */
export function unwrapWindowsPowerShellCommand(command: string): string {
  const trimmed = String(command || '').trim();
  const m = /^(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\s+(?:-[a-zA-Z]+\s+)*-(?:Command|c)\s+([\s\S]+)$/i.exec(trimmed);
  if (!m) return command;
  const inner = m[1].trim();
  if (inner.length >= 2) {
    const first = inner[0];
    const last = inner[inner.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      const unwrapped = inner.slice(1, -1);
      return first === '"' ? unwrapped.replace(/\\"/g, '"') : unwrapped.replace(/''/g, "'");
    }
  }
  return inner;
}

export class SharedTerminalManager {
  private shellProc: ChildProcessWithoutNullStreams | null = null;
  private cwd: string;
  private listeners = new Set<TerminalOutputListener>();
  private ringBuffer: string[] = [];
  private maxBufferLines = 300;

  constructor(initialCwd: string) {
    this.cwd = initialCwd;
    this.ensureShellProcess();
  }

  public ensureShellProcess(): void {
    if (this.shellProc && !this.shellProc.killed) {
      return;
    }

    const isWin = os.platform() === 'win32';
    const resolved = resolveDefaultShell();
    const shellBin = resolved.bin;
    const shellArgs = isWin ? ['-NoLogo', '-NoExit', '-WindowStyle', 'Hidden'] : ['-i'];

    this.shellProc = spawn(shellBin, shellArgs, {
      cwd: this.cwd,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const welcomeBanner = `\x1b[38;2;138;180;248m⚡ LocalGravity Shared Interactive Shell (${shellBin})\x1b[0m\r\n\x1b[90mWorking directory: ${this.cwd}\x1b[0m\r\n`;
    this.pushHistory(welcomeBanner);

    this.shellProc.stdout.on('data', (data: Buffer) => {
      const text = data.toString('utf-8');
      this.pushHistory(text);
      for (const listener of this.listeners) {
        listener(text, 'stdout');
      }
    });

    this.shellProc.stderr.on('data', (data: Buffer) => {
      const text = data.toString('utf-8');
      const colored = `\x1b[38;2;242;139;130m${text}\x1b[0m`;
      this.pushHistory(colored);
      for (const listener of this.listeners) {
        listener(colored, 'stderr');
      }
    });

    this.shellProc.on('exit', () => {
      this.shellProc = null;
    });
  }

  private pushHistory(text: string): void {
    this.ringBuffer.push(text);
    if (this.ringBuffer.length > this.maxBufferLines) {
      this.ringBuffer.shift();
    }
  }

  public getHistory(): string {
    return this.ringBuffer.join('');
  }

  public writeInput(input: string): void {
    this.ensureShellProcess();
    if (this.shellProc && !this.shellProc.killed) {
      this.shellProc.stdin.write(input);
    }
  }

  public setCwd(newCwd: string): void {
    this.cwd = newCwd;
    if (this.shellProc && !this.shellProc.killed) {
      const escaped = newCwd.replace(/"/g, '\\"');
      if (os.platform() === 'win32') {
        this.shellProc.stdin.write(`Set-Location "${escaped}"\r\n`);
      } else {
        this.shellProc.stdin.write(`cd "${escaped}"\n`);
      }
    }
  }

  public onOutput(listener: TerminalOutputListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Executes a command for the agent (`run_terminal`), echoing live output to the shared xterm.js terminal
   * while capturing structured stdout, stderr, exitCode, and durationMs for `tool_executions`.
   */
  public async executeCommand(
    command: string,
    cwd?: string,
    timeoutMs = 30000,
    onLiveChunk?: (chunk: string, stream: 'stdout' | 'stderr') => void,
    abortSignal?: AbortSignal
  ): Promise<{
    stdout: string;
    stderr: string;
    exitCode: number;
    durationMs: number;
  }> {
    const startMs = performance.now();
    const targetCwd = cwd || this.cwd;
    const isWin = os.platform() === 'win32';
    const resolved = resolveDefaultShell();
    const shellBin = resolved.bin;

    let shellArgs: string[];
    const effectiveCommand = isWin ? unwrapWindowsPowerShellCommand(command) : command;
    if (isWin) {
      // CRITICAL FIX: Use -EncodedCommand (Base64 UTF-16LE) on Windows (pwsh & powershell).
      // Passing raw strings via `-Command` causes PowerShell to prematurely expand `$vars` as empty strings
      // (e.g. `$t0 = Get-Date` became `= Get-Date`). `-EncodedCommand` preserves all variables and quotes byte-for-byte!
      const b64 = Buffer.from(effectiveCommand, 'utf16le').toString('base64');
      shellArgs = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', b64];
    } else {
      shellArgs = ['-c', effectiveCommand];
    }

    // Echo command banner into shared interactive terminal
    const echoBanner = `\r\n\x1b[38;2;138;180;248m❯ [Agent] ${effectiveCommand}\x1b[0m\r\n`;
    this.pushHistory(echoBanner);
    for (const listener of this.listeners) {
      listener(echoBanner, 'stdout');
    }

    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let finished = false;

      const child = spawn(shellBin, shellArgs, {
        cwd: targetCwd,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const onAbort = () => {
        if (!finished) {
          finished = true;
          clearTimeout(timer);
          try {
            if (isWin && child.pid) {
              spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { windowsHide: true });
            } else {
              child.kill('SIGTERM');
            }
          } catch {}
          resolve({
            stdout,
            stderr: (stderr ? stderr + '\n' : '') + '[Command aborted by user]',
            exitCode: 130,
            durationMs: Math.round(performance.now() - startMs),
          });
        }
      };

      if (abortSignal?.aborted) {
        onAbort();
        return;
      }
      abortSignal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        if (!finished) {
          finished = true;
          try {
            if (isWin && child.pid) {
              spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { windowsHide: true });
            } else {
              child.kill('SIGTERM');
            }
          } catch {}
          resolve({
            stdout,
            stderr:
              stderr +
              `\n[Command timed out after ${timeoutMs}ms. For long builds/batchmode runs, pass timeout_ms (up to 600000) to run_terminal or inspect background process status instead of repeating the same call.]`,
            exitCode: 124,
            durationMs: Math.round(performance.now() - startMs),
          });
        }
      }, timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf-8');
        stdout += text;
        this.pushHistory(text);
        onLiveChunk?.(text, 'stdout');
        for (const listener of this.listeners) {
          listener(text, 'stdout');
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf-8');
        stderr += text;
        const colored = `\x1b[38;2;242;139;130m${text}\x1b[0m`;
        this.pushHistory(colored);
        onLiveChunk?.(text, 'stderr');
        for (const listener of this.listeners) {
          listener(colored, 'stderr');
        }
      });

      child.on('close', (code) => {
        abortSignal?.removeEventListener('abort', onAbort);
        if (!finished) {
          finished = true;
          clearTimeout(timer);
          resolve({
            stdout,
            stderr,
            exitCode: code ?? 0,
            durationMs: Math.round(performance.now() - startMs),
          });
        }
      });

      child.on('error', (err) => {
        if (!finished) {
          finished = true;
          clearTimeout(timer);
          resolve({
            stdout,
            stderr: stderr + `\n${err.message}`,
            exitCode: 1,
            durationMs: Math.round(performance.now() - startMs),
          });
        }
      });
    });
  }

  public dispose(): void {
    if (this.shellProc && !this.shellProc.killed) {
      try {
        this.shellProc.kill();
      } catch {}
    }
  }
}
