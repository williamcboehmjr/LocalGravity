// Migrated handler: read_system_logs (Strangler-Fig extraction from BuiltinToolExecutor).
import fs from 'fs';
import path from 'path';

import type { BuiltinToolHandler } from './types.js';

export const name = 'read_system_logs';

export const execute: BuiltinToolHandler = async (args, ctx, exec) => {
  const startMs = performance.now();
  const target = String(args.target || 'strata').toLowerCase();
  const maxLines = Math.min(200, Math.max(1, Number(args.lines) || 50));

  let logPath = '';
  if (target === 'strata') {
    const localAppData = process.env.LOCALAPPDATA || 'C:\\Users\\Sue\\AppData\\Local';
    const installDir = path.join(localAppData, 'Strata', 'install');
    const launchDir = path.join(localAppData, 'Strata', 'launch');

    const pickNewestLog = (dir: string, pattern: RegExp): string => {
      if (!fs.existsSync(dir)) return '';
      const candidates = fs
        .readdirSync(dir)
        .filter((f) => pattern.test(f))
        .map((f) => {
          const full = path.join(dir, f);
          try {
            return { full, mtime: fs.statSync(full).mtimeMs };
          } catch {
            return null;
          }
        })
        .filter((x): x is { full: string; mtime: number } => Boolean(x))
        .sort((a, b) => b.mtime - a.mtime);
      return candidates.length > 0 ? candidates[0].full : '';
    };

    const defaultCfgPath = path.join(installDir, 'strata-qwen4-35b-a3b.json');
    if (fs.existsSync(defaultCfgPath)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(defaultCfgPath, 'utf-8'));
        if (typeof cfg?.log === 'string' && fs.existsSync(cfg.log)) {
          logPath = cfg.log;
        }
      } catch {}
    }
    if (!logPath) logPath = pickNewestLog(installDir, /\.log$/i);
    if (!logPath) logPath = pickNewestLog(launchDir, /\.(engine\.log|log)$/i);
    if (!logPath) {
      const runtimeStrata = path.resolve(ctx.workspaceRoot, '.runtime', 'strata.log');
      logPath = fs.existsSync(runtimeStrata)
        ? runtimeStrata
        : path.resolve(ctx.workspaceRoot, '.runtime', 'tray.log');
    }
  } else if (target === 'tray') {
    logPath = path.resolve(ctx.workspaceRoot, '.runtime', 'tray.log');
  } else {
    logPath = path.resolve(ctx.workspaceRoot, '.runtime', 'tray.log');
  }

  if (!fs.existsSync(logPath)) {
    return {
      stdout: '',
      stderr: `Log file not found at ${logPath}`,
      exitCode: 1,
      durationMs: Math.round(performance.now() - startMs),
    };
  }

  const content = fs.readFileSync(logPath, 'utf-8');
  const lines = content.split('\n');
  const tail = lines.slice(-maxLines).join('\n');

  return {
    stdout: tail,
    stderr: '',
    exitCode: 0,
    durationMs: Math.round(performance.now() - startMs),
  };
};
