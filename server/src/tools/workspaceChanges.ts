import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

export interface WorkspaceFileStat {
  path: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed';
  added: number;
  removed: number;
}

export interface WorkspaceSnapshot {
  isGitRepo: boolean;
  stats: Map<string, WorkspaceFileStat>;
}

export interface WorkspaceTurnSummary {
  isGitRepo: boolean;
  files: WorkspaceFileStat[];
  totalAdded: number;
  totalRemoved: number;
}

function parsePorcelainStatus(code: string): WorkspaceFileStat['status'] {
  if (code.includes('D')) return 'deleted';
  if (code.includes('?') || code.includes('A')) return 'added';
  if (code.includes('R')) return 'renamed';
  return 'modified';
}

function countFileLinesSafe(absPath: string): number {
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size > 1_000_000) return 0;
    const raw = fs.readFileSync(absPath, 'utf-8');
    if (!raw) return 0;
    return raw.split(/\r?\n/).length;
  } catch {
    return 0;
  }
}

/**
 * Captures a lightweight snapshot of git working-tree changes (porcelain + numstat)
 * so per-turn file deltas can be attributed accurately even when modified via shell/scripts.
 */
export function captureWorkspaceSnapshot(workspaceRoot: string): WorkspaceSnapshot {
  const stats = new Map<string, WorkspaceFileStat>();
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) {
    return { isGitRepo: false, stats };
  }

  try {
    const porcelain = execSync('git status --porcelain', {
      cwd: workspaceRoot,
      encoding: 'utf-8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });

    const numstat = execSync('git diff --numstat HEAD', {
      cwd: workspaceRoot,
      encoding: 'utf-8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });

    const lineDeltas = new Map<string, { added: number; removed: number }>();
    for (const line of numstat.split(/\r?\n/)) {
      const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
      if (!m) continue;
      lineDeltas.set(m[3].trim().replace(/\\/g, '/'), {
        added: m[1] === '-' ? 0 : Number(m[1]),
        removed: m[2] === '-' ? 0 : Number(m[2]),
      });
    }

    for (const rawLine of porcelain.split(/\r?\n/)) {
      if (!rawLine || rawLine.length < 4) continue;
      const xy = rawLine.slice(0, 2);
      let filePath = rawLine.slice(3).trim();
      if (filePath.includes(' -> ')) {
        filePath = filePath.split(' -> ').pop()!.trim();
      }
      filePath = filePath.replace(/^"|"$/g, '').replace(/\\/g, '/');
      if (!filePath || filePath.startsWith('.runtime/')) continue;

      const status = parsePorcelainStatus(xy);
      const delta = lineDeltas.get(filePath);
      const added =
        delta?.added ?? (status === 'added' ? countFileLinesSafe(path.join(workspaceRoot, filePath)) : 0);
      const removed = delta?.removed ?? 0;
      stats.set(filePath, { path: filePath, status, added, removed });
    }

    return { isGitRepo: true, stats };
  } catch {
    return { isGitRepo: false, stats };
  }
}

/**
 * Computes per-turn file deltas between `before` and `after` workspace snapshots.
 */
export function computeWorkspaceTurnDiff(
  before: WorkspaceSnapshot,
  after: WorkspaceSnapshot
): WorkspaceTurnSummary {
  if (!after.isGitRepo) {
    return { isGitRepo: false, files: [], totalAdded: 0, totalRemoved: 0 };
  }

  const changed: WorkspaceFileStat[] = [];
  let totalAdded = 0;
  let totalRemoved = 0;

  for (const [filePath, afterStat] of after.stats.entries()) {
    const prev = before.stats.get(filePath);
    if (!prev) {
      changed.push(afterStat);
      totalAdded += afterStat.added;
      totalRemoved += afterStat.removed;
    } else if (
      prev.added !== afterStat.added ||
      prev.removed !== afterStat.removed ||
      prev.status !== afterStat.status
    ) {
      const dAdded = Math.max(0, afterStat.added - prev.added);
      const dRemoved = Math.max(0, afterStat.removed - prev.removed);
      changed.push({
        path: filePath,
        status: afterStat.status,
        added: dAdded || afterStat.added,
        removed: dRemoved || afterStat.removed,
      });
      totalAdded += dAdded || afterStat.added;
      totalRemoved += dRemoved || afterStat.removed;
    }
  }

  return {
    isGitRepo: true,
    files: changed,
    totalAdded,
    totalRemoved,
  };
}
