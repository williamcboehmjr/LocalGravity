import type { BuiltinToolHandler } from './types.js';

export const name = 'search_sessions';

/**
 * Full-text search across previous LocalGravity conversation threads stored in SQLite FTS5.
 */
export const execute: BuiltinToolHandler = async (args, ctx, exec) => {
  const startMs = performance.now();
  const query = String(args?.query ?? args?.q ?? '').trim();
  if (!query) {
    return {
      stdout: '',
      stderr: 'search_sessions requires a non-empty "query" string.',
      exitCode: 1,
      durationMs: Math.round(performance.now() - startMs),
    };
  }

  const limit = Math.max(1, Math.min(25, Number(args?.limit ?? 8) || 8));
  const includeCurrent = Boolean(args?.include_current);
  const hits = exec.db.searchSessionHistory(
    query,
    limit,
    includeCurrent ? undefined : ctx.threadId
  );

  if (hits.length === 0) {
    return {
      stdout: `No matching prior session messages found for "${query}".`,
      stderr: '',
      exitCode: 0,
      durationMs: Math.round(performance.now() - startMs),
    };
  }

  const formatted = hits.map(
    (h, idx) =>
      `${idx + 1}. [${h.thread_title}] (${h.thread_id}) [${h.role} · ${h.created_at}]\n   ${h.snippet}`
  );

  return {
    stdout: `Found ${hits.length} session history match(es) for "${query}":\n\n${formatted.join('\n\n')}`,
    stderr: '',
    exitCode: 0,
    durationMs: Math.round(performance.now() - startMs),
  };
};
