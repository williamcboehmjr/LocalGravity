import fs from 'node:fs';
import path from 'node:path';

export interface SpillResult {
  spilled: boolean;
  filePath?: string;
  totalChars: number;
  totalLines: number;
  previewText: string;
}

const DEFAULT_MAX_INLINE_CHARS = 12000;
const PREVIEW_HEAD_CHARS = 2400;
const PREVIEW_TAIL_CHARS = 1200;

function sanitizeSegment(input: string, fallback = 'default'): string {
  const cleaned = String(input || '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

/**
 * Manages spilling oversized tool outputs to session-scoped disk files under
 * `<repoRoot>/.runtime/spills/<threadId>/` so local models keep KV cache lean
 * while still being able to read exact line ranges via `read_file`.
 */
export class SpillStore {
  private readonly spillsBaseDir: string;

  constructor(repoRoot: string) {
    this.spillsBaseDir = path.join(repoRoot, '.runtime', 'spills');
  }

  public getSpillsDirForThread(threadId: string): string {
    return path.join(this.spillsBaseDir, sanitizeSegment(threadId, 'default'));
  }

  /**
   * Unconditionally saves text to a spill file and returns its normalized path + line count.
   */
  public saveTextSpill(
    threadId: string,
    toolName: string,
    text: string
  ): { filePath: string; totalChars: number; totalLines: number } {
    const dir = this.getSpillsDirForThread(threadId);
    fs.mkdirSync(dir, { recursive: true });
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const safeTool = sanitizeSegment(toolName, 'tool');
    const filePath = path.join(dir, `${stamp}-${safeTool}.txt`);
    fs.writeFileSync(filePath, text, 'utf-8');
    const totalLines = text ? text.split(/\r?\n/).length : 0;
    return {
      filePath: filePath.replace(/\\/g, '/'),
      totalChars: text.length,
      totalLines,
    };
  }

  /**
   * Spills `text` to disk if it exceeds `maxInlineChars` and hasn't already been spilled.
   * Falls back cleanly to original `text` if disk persistence fails.
   */
  public maybeSpillToolOutput(
    threadId: string,
    toolName: string,
    text: string,
    maxInlineChars = DEFAULT_MAX_INLINE_CHARS
  ): SpillResult {
    const safeText = typeof text === 'string' ? text : String(text ?? '');
    const totalLines = safeText ? safeText.split(/\r?\n/).length : 0;

    if (
      !safeText ||
      safeText.length <= maxInlineChars ||
      safeText.includes('[TOOL OUTPUT SPILLED TO DISK]')
    ) {
      return {
        spilled: false,
        totalChars: safeText.length,
        totalLines,
        previewText: safeText,
      };
    }

    try {
      const saved = this.saveTextSpill(threadId, toolName, safeText);
      const head = safeText.slice(0, PREVIEW_HEAD_CHARS).trimEnd();
      const tail = safeText.slice(-PREVIEW_TAIL_CHARS).trimStart();
      const omittedChars = Math.max(0, saved.totalChars - (head.length + tail.length));
      const previewText =
        `${head}\n\n` +
        `--- [TOOL OUTPUT SPILLED TO DISK] ---\n` +
        `Saved full ${toolName} output (${saved.totalChars.toLocaleString()} chars, ${saved.totalLines.toLocaleString()} lines; omitted ${omittedChars.toLocaleString()} inline chars) to:\n` +
        `  ${saved.filePath}\n` +
        `Use read_file(path="${saved.filePath}", start_line=1, end_line=120) to inspect omitted sections without re-running ${toolName}.\n` +
        `--- [TAIL PREVIEW] ---\n\n` +
        `${tail}`;

      return {
        spilled: true,
        filePath: saved.filePath,
        totalChars: saved.totalChars,
        totalLines: saved.totalLines,
        previewText,
      };
    } catch {
      return {
        spilled: false,
        totalChars: safeText.length,
        totalLines,
        previewText: safeText,
      };
    }
  }

  /**
   * Deletes spilled files for a deleted or cleared thread.
   */
  public cleanupThreadSpills(threadId: string): boolean {
    try {
      const dir = this.getSpillsDirForThread(threadId);
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
        return true;
      }
    } catch {}
    return false;
  }
}
