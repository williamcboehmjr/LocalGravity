import fs from 'node:fs';
import path from 'node:path';
import type { BuiltinToolHandler } from './types.js';

export const name = 'present_deliverable';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Validates and declares one or more final files delivered to the user during a turn.
 */
export const execute: BuiltinToolHandler = async (args, ctx, exec) => {
  const startMs = performance.now();
  const rawPaths: unknown[] = Array.isArray(args?.paths)
    ? args.paths
    : args?.path
      ? [args.path]
      : args?.file_path
        ? [args.file_path]
        : [];

  if (rawPaths.length === 0) {
    return {
      stdout: '',
      stderr: 'present_deliverable requires "path" or non-empty "paths" array.',
      exitCode: 1,
      durationMs: Math.round(performance.now() - startMs),
    };
  }

  const labelMap = args?.labels && typeof args.labels === 'object' ? (args.labels as Record<string, string>) : {};
  const presented: Array<{ path: string; name: string; label?: string; sizeBytes: number; sizeHuman: string }> = [];
  const missing: string[] = [];

  for (const item of rawPaths) {
    const raw = String(item || '').trim();
    if (!raw) continue;
    const abs = exec.resolveSafePath(ctx.workspaceRoot, raw);
    if (!fs.existsSync(abs)) {
      missing.push(abs);
      continue;
    }
    const stat = fs.statSync(abs);
    const norm = abs.replace(/\\/g, '/');
    const base = path.basename(abs);
    presented.push({
      path: norm,
      name: base,
      ...(labelMap[raw] || labelMap[base] ? { label: String(labelMap[raw] || labelMap[base]) } : {}),
      sizeBytes: stat.size,
      sizeHuman: formatBytes(stat.size),
    });
  }

  if (presented.length === 0) {
    return {
      stdout: '',
      stderr: `No deliverable files exist on disk: ${missing.join(', ')}`,
      exitCode: 1,
      durationMs: Math.round(performance.now() - startMs),
    };
  }

  const lines = presented.map(
    (p) => `- [${p.label || p.name}](file:///${p.path.replace(/^\/+/, '')}) (${p.sizeHuman})`
  );
  if (missing.length > 0) {
    lines.push(`\nMissing paths skipped: ${missing.join(', ')}`);
  }

  return {
    stdout: `Delivered ${presented.length} file(s):\n${lines.join('\n')}`,
    stderr: '',
    exitCode: 0,
    durationMs: Math.round(performance.now() - startMs),
  };
};
