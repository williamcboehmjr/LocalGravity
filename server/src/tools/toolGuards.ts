export interface ToolDeadlineResult<T> {
  timedOut: boolean;
  value?: T;
  errorMessage?: string;
}

const LONG_RUNNING_TOOLS = new Set([
  'run_terminal',
  'run_code_batch',
  'comfyui',
  'publish_release',
  'invoke_subagent',
  'call_mcp_tool',
  'browser_inspect',
  'download_file',
  'swarm',
]);

/**
 * Determines an appropriate default deadline (ms) for a tool invocation.
 */
export function resolveToolDeadlineMs(toolName: string, args?: Record<string, any>): number {
  const explicitMs = Number(args?.timeout_ms ?? args?.timeoutMs);
  if (Number.isFinite(explicitMs) && explicitMs > 0) {
    return Math.max(5000, Math.min(600000, explicitMs + 15000));
  }
  if (toolName.startsWith('mcp_') || LONG_RUNNING_TOOLS.has(toolName)) {
    return 180000;
  }
  return 45000;
}

/**
 * Races an async tool execution against a uniform deadline and optional AbortSignal,
 * clearing its timer cleanly when the work finishes.
 */
export async function withToolDeadline<T>(
  fn: () => Promise<T>,
  timeoutMs: number,
  label: string,
  abortSignal?: AbortSignal
): Promise<ToolDeadlineResult<T>> {
  if (abortSignal?.aborted) {
    return {
      timedOut: false,
      errorMessage: `Tool "${label}" aborted before start.`,
    };
  }

  const effectiveTimeout = Math.max(10, Number.isFinite(timeoutMs) ? timeoutMs : 45000);
  let timer: NodeJS.Timeout | null = null;
  let onAbort: (() => void) | null = null;

  try {
    const race = new Promise<ToolDeadlineResult<T>>((resolve) => {
      timer = setTimeout(() => {
        resolve({
          timedOut: true,
          errorMessage: `Tool "${label}" timed out after ${effectiveTimeout}ms. Inspect state, narrow the scope/timeout, or try a different approach.`,
        });
      }, effectiveTimeout);

      if (abortSignal) {
        onAbort = () => {
          resolve({
            timedOut: false,
            errorMessage: `Tool "${label}" aborted by user.`,
          });
        };
        abortSignal.addEventListener('abort', onAbort, { once: true });
      }
    });

    const work = fn().then((value): ToolDeadlineResult<T> => ({ timedOut: false, value }));
    return await Promise.race([work, race]);
  } finally {
    if (timer) clearTimeout(timer);
    if (abortSignal && onAbort) {
      abortSignal.removeEventListener('abort', onAbort);
    }
  }
}

function stableStringify(val: any): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map((v) => stableStringify(v)).join(',')}]`;
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(val[k])}`).join(',')}}`;
}

/**
 * Tracks repeated identical `(toolName, args)` invocations within a turn so the
 * loop can inject an immediate non-blocking advisory reminder on the 2nd repeat
 * rather than letting the model burn multiple turns before a hard pause.
 */
export class RepeatCallTracker {
  private counts = new Map<string, number>();

  public recordAndCheck(toolName: string, args: Record<string, any> | string | undefined): {
    repeatCount: number;
    advisory: string | null;
  } {
    const serialized =
      typeof args === 'string' ? args.trim() : stableStringify(args && typeof args === 'object' ? args : {});
    const signature = `${toolName}::${serialized}`;
    const nextCount = (this.counts.get(signature) ?? 0) + 1;
    this.counts.set(signature, nextCount);

    if (nextCount < 2) {
      return { repeatCount: nextCount, advisory: null };
    }

    return {
      repeatCount: nextCount,
      advisory:
        `[Loop Guard Advisory] You already called \`${toolName}\` with identical arguments (${nextCount}x in this turn). ` +
        `Do not repeat the exact same call again — change arguments, use another tool (e.g. \`search_web\` / \`read_file\`), or summarize your progress and finish.`,
    };
  }

  public reset(): void {
    this.counts.clear();
  }
}
