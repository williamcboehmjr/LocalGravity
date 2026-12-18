import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { StreamBufferManager, type InFlightStreamBuffer } from './streamBuffer.js';

export type { InFlightStreamBuffer };

export type ModelTier = 'low' | 'medium' | 'high' | 'inkling' | 'inkling_orch' | 'senior_dev';
export type ThinkingBudget = 'off' | 'fast' | 'deep' | 'low' | 'medium' | 'high' | 'xhigh';
export type ThreadStatus = 'idle' | 'thinking' | 'executing_tool' | 'awaiting_approval' | 'error';
export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ProjectRecord {
  id: string;
  name: string;
  root_path: string;
  host_name?: string;
  git_branch: string;
  default_model_tier: ModelTier;
  default_thinking_budget: ThinkingBudget;
  custom_instructions: string;
  enabled_mcp_servers: string; // JSON array
  pinned_files: string; // JSON array
  last_opened_at: string;
  created_at: string;
}

export interface ThreadRecord {
  id: string;
  project_id: string;
  title: string;
  status: ThreadStatus;
  active_model_tier: ModelTier;
  active_thinking_budget: ThinkingBudget;
  kv_prefix_hash: string;
  parent_thread_id?: string;
  branched_from_message_id?: string;
  updated_at: string;
  created_at: string;
}

export interface MessageRecord {
  id: string;
  thread_id: string;
  role: MessageRole;
  content: string;
  thinking_content: string;
  thinking_duration_ms: number;
  thinking_tokens: number;
  output_tokens: number;
  model_name?: string;
  tokens_per_sec?: number;
  attachments: string; // JSON array
  created_at: string;
}

export interface ToolExecutionRecord {
  id: string;
  message_id: string;
  thread_id: string;
  tool_name: string;
  mcp_server: string | null;
  arguments_json: string;
  stdout_stream: string;
  stderr_stream: string;
  exit_code: number | null;
  status: 'running' | 'success' | 'error';
  duration_ms: number;
}

export interface FileCheckpointRecord {
  id: string;
  thread_id: string;
  message_id: string;
  file_path: string;
  previous_content_blob: string | null;
  new_content_blob: string;
  created_at: string;
}

export type SwarmMemberState = 'waiting' | 'working' | 'stopped' | 'killed';
export type SwarmWorkspaceMode = 'inherit' | 'share' | 'branch';

export interface SwarmSessionRecord {
  id: string;
  parent_thread_id: string;
  title: string;
  status: string;
  created_at: number;
}

export interface SwarmMemberRecord {
  id: string;
  swarm_id: string;
  name: string;
  added_by: string;
  thread_id: string;
  model: string;
  state: SwarmMemberState;
  workspace_mode: SwarmWorkspaceMode;
  workspace_path: string;
  channels_json: string;
  wait_since: number;
  mentions_only: number;
  last_read_seq: number;
  last_post_seq: number;
  brief: string;
}

export interface SwarmMessageRecord {
  seq: number;
  swarm_id: string;
  channel: string;
  agent: string;
  text: string;
  kind: string;
  mentions_json: string;
  created_at: number;
}

export class LocalGravityDB {
  public db: Database.Database;
  public readonly dbPath: string;
  private streamManager: StreamBufferManager;
  private hasFts5 = false;

  constructor(dbPath?: string) {
    const resolvedPath =
      dbPath ||
      path.join(process.cwd(), '..', '.runtime', 'localgravity.sqlite');
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
    this.dbPath = resolvedPath;

    this.db = new Database(resolvedPath);

    // Enforce exact SQLite WAL + Foreign Key pragmas from Phase 4
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.pragma('foreign_keys = ON');

    this.initSchema();
    this.streamManager = new StreamBufferManager(this.db);
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL,
        host_name TEXT NOT NULL DEFAULT '',
        git_branch TEXT NOT NULL DEFAULT 'main',
        default_model_tier TEXT NOT NULL DEFAULT 'high',
        default_thinking_budget TEXT NOT NULL DEFAULT 'fast',
        custom_instructions TEXT NOT NULL DEFAULT '',
        enabled_mcp_servers TEXT NOT NULL DEFAULT '[]',
        pinned_files TEXT NOT NULL DEFAULT '[]',
        last_opened_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'idle',
        active_model_tier TEXT NOT NULL DEFAULT 'high',
        active_thinking_budget TEXT NOT NULL DEFAULT 'fast',
        kv_prefix_hash TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        thinking_content TEXT NOT NULL DEFAULT '',
        thinking_duration_ms INTEGER NOT NULL DEFAULT 0,
        thinking_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        model_name TEXT NOT NULL DEFAULT '',
        tokens_per_sec REAL NOT NULL DEFAULT 0,
        attachments TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS tool_executions (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        mcp_server TEXT,
        arguments_json TEXT NOT NULL DEFAULT '{}',
        stdout_stream TEXT NOT NULL DEFAULT '',
        stderr_stream TEXT NOT NULL DEFAULT '',
        exit_code INTEGER,
        status TEXT NOT NULL DEFAULT 'running',
        duration_ms INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
        FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS file_checkpoints (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        file_path TEXT NOT NULL,
        previous_content_blob TEXT,
        new_content_blob TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE,
        FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS swarm_sessions (
        id TEXT PRIMARY KEY,
        parent_thread_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS swarm_members (
        id TEXT PRIMARY KEY,
        swarm_id TEXT NOT NULL,
        name TEXT NOT NULL,
        added_by TEXT NOT NULL DEFAULT 'coordinator',
        thread_id TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT 'waiting',
        workspace_mode TEXT NOT NULL DEFAULT 'inherit',
        workspace_path TEXT NOT NULL DEFAULT '',
        channels_json TEXT NOT NULL DEFAULT '["main"]',
        wait_since INTEGER NOT NULL DEFAULT 0,
        mentions_only INTEGER NOT NULL DEFAULT 1,
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        last_post_seq INTEGER NOT NULL DEFAULT 0,
        brief TEXT NOT NULL DEFAULT '',
        UNIQUE(swarm_id, name)
      );

      CREATE TABLE IF NOT EXISTS swarm_messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        swarm_id TEXT NOT NULL,
        channel TEXT NOT NULL DEFAULT 'main',
        agent TEXT NOT NULL,
        text TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'message',
        mentions_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_threads_project_id ON threads(project_id);
      CREATE INDEX IF NOT EXISTS idx_messages_thread_id ON messages(thread_id);
      CREATE INDEX IF NOT EXISTS idx_tool_executions_message_id ON tool_executions(message_id);
      CREATE INDEX IF NOT EXISTS idx_tool_executions_thread_id ON tool_executions(thread_id);
      CREATE INDEX IF NOT EXISTS idx_file_checkpoints_thread_id ON file_checkpoints(thread_id);
      CREATE INDEX IF NOT EXISTS idx_swarm_sessions_thread ON swarm_sessions(parent_thread_id);
      CREATE INDEX IF NOT EXISTS idx_swarm_members_swarm ON swarm_members(swarm_id);
      CREATE INDEX IF NOT EXISTS idx_swarm_messages_swarm_seq ON swarm_messages(swarm_id, seq);
    `);

    try {
      this.db.exec(`ALTER TABLE projects ADD COLUMN host_name TEXT NOT NULL DEFAULT ''`);
    } catch {}
    try {
      this.db.prepare(`UPDATE projects SET host_name = ? WHERE host_name = '' OR host_name IS NULL`).run(os.hostname());
    } catch {}
    try {
      this.db.exec(`ALTER TABLE threads ADD COLUMN parent_thread_id TEXT NOT NULL DEFAULT ''`);
    } catch {}
    try {
      this.db.exec(`ALTER TABLE threads ADD COLUMN branched_from_message_id TEXT NOT NULL DEFAULT ''`);
    } catch {}
    try {
      this.db.exec(`ALTER TABLE messages ADD COLUMN model_name TEXT NOT NULL DEFAULT ''`);
    } catch {}
    try {
      this.db.exec(`ALTER TABLE messages ADD COLUMN tokens_per_sec REAL NOT NULL DEFAULT 0`);
    } catch {}

    try {
      this.db.exec(
        `CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(message_id UNINDEXED, thread_id UNINDEXED, role UNINDEXED, content)`
      );
      this.hasFts5 = true;
      this.backfillFtsIndex();
    } catch {
      this.hasFts5 = false;
    }
  }

  private backfillFtsIndex(): void {
    if (!this.hasFts5) return;
    try {
      const ftsCount = (this.db.prepare('SELECT COUNT(*) AS c FROM messages_fts').get() as { c: number })?.c ?? 0;
      const msgCount = (this.db.prepare("SELECT COUNT(*) AS c FROM messages WHERE content <> ''").get() as { c: number })?.c ?? 0;
      if (ftsCount === 0 && msgCount > 0) {
        this.db.exec(
          `INSERT INTO messages_fts (message_id, thread_id, role, content)
           SELECT id, thread_id, role, content FROM messages WHERE length(trim(content)) > 0`
        );
      }
    } catch {}
  }

  private syncMessageFts(messageId: string): void {
    if (!this.hasFts5 || !messageId) return;
    try {
      const row = this.db
        .prepare('SELECT id, thread_id, role, content FROM messages WHERE id = ?')
        .get(messageId) as { id: string; thread_id: string; role: string; content: string } | undefined;
      this.db.prepare('DELETE FROM messages_fts WHERE message_id = ?').run(messageId);
      if (row && row.content && row.content.trim().length > 0) {
        this.db
          .prepare('INSERT INTO messages_fts (message_id, thread_id, role, content) VALUES (?, ?, ?, ?)')
          .run(row.id, row.thread_id, row.role, row.content);
      }
    } catch {}
  }

  public searchSessionHistory(
    query: string,
    limit = 10,
    excludeThreadId?: string
  ): Array<{
    message_id: string;
    thread_id: string;
    thread_title: string;
    role: string;
    snippet: string;
    created_at: string;
  }> {
    const clean = String(query || '').trim();
    if (!clean) return [];
    const safeLimit = Math.max(1, Math.min(30, limit));
    const excludeClause = excludeThreadId ? ' AND m.thread_id <> ?' : '';
    const excludeArgs = excludeThreadId ? [excludeThreadId] : [];

    if (this.hasFts5) {
      try {
        const terms = clean
          .split(/\s+/)
          .map((t) => t.replace(/["'()*]/g, '').trim())
          .filter(Boolean)
          .slice(0, 6);
        if (terms.length > 0) {
          const ftsQuery = terms.map((t) => `"${t}"`).join(' AND ');
          const rows = this.db
            .prepare(
              `SELECT f.message_id, f.thread_id, COALESCE(t.title, 'Thread') AS thread_title,
                      f.role, snippet(messages_fts, 3, '[', ']', '...', 18) AS snippet, m.created_at
               FROM messages_fts f
               JOIN messages m ON m.id = f.message_id
               LEFT JOIN threads t ON t.id = f.thread_id
               WHERE messages_fts MATCH ?${excludeClause}
               ORDER BY m.created_at DESC
               LIMIT ?`
            )
            .all(ftsQuery, ...excludeArgs, safeLimit) as any[];
          return rows;
        }
      } catch {}
    }

    const likePattern = `%${clean}%`;
    const fallbackRows = this.db
      .prepare(
        `SELECT m.id AS message_id, m.thread_id, COALESCE(t.title, 'Thread') AS thread_title,
                m.role, substr(m.content, 1, 220) AS snippet, m.created_at
         FROM messages m
         LEFT JOIN threads t ON t.id = m.thread_id
         WHERE m.content LIKE ?${excludeClause}
         ORDER BY m.created_at DESC
         LIMIT ?`
      )
      .all(likePattern, ...excludeArgs, safeLimit) as any[];
    return fallbackRows;
  }

  public getPragmas(): { journal_mode: string; synchronous: number; foreign_keys: number } {
    const journal_mode = this.db.pragma('journal_mode', { simple: true }) as string;
    const synchronous = this.db.pragma('synchronous', { simple: true }) as number;
    const foreign_keys = this.db.pragma('foreign_keys', { simple: true }) as number;
    return { journal_mode, synchronous, foreign_keys };
  }

  public detectGitBranch(rootPath: string): string {
    try {
      if (fs.existsSync(rootPath)) {
        const out = execSync('git rev-parse --abbrev-ref HEAD', {
          cwd: rootPath,
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 1500,
          windowsHide: true,
        })
          .toString()
          .trim();
        if (out) return out;
      }
    } catch {
      // Fallback
    }
    return 'main';
  }

  // ==================== PROJECTS ====================
  public ensureDefaultProject(defaultWorkspacePath: string): ProjectRecord {
    const existing = this.listProjects();
    if (existing.length > 0) {
      return existing[0];
    }
    return this.createProject({
      name: path.basename(defaultWorkspacePath) || 'LocalGravity',
      root_path: defaultWorkspacePath.replace(/\\/g, '/'),
      default_model_tier: 'high',
      default_thinking_budget: 'fast',
      enabled_mcp_servers: ['local-fetch', 'filesystem'],
      pinned_files: ['README.md', 'launch.py', 'mcp_config.json'],
    });
  }

  public listProjects(): ProjectRecord[] {
    return this.db
      .prepare('SELECT * FROM projects ORDER BY last_opened_at DESC')
      .all() as ProjectRecord[];
  }

  public getProject(id: string): ProjectRecord | undefined {
    return this.db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(id) as ProjectRecord | undefined;
  }

  public createProject(input: {
    id?: string;
    name: string;
    root_path: string;
    host_name?: string;
    git_branch?: string;
    default_model_tier?: ModelTier;
    default_thinking_budget?: ThinkingBudget;
    custom_instructions?: string;
    enabled_mcp_servers?: string[];
    pinned_files?: string[];
  }): ProjectRecord {
    const id = input.id || crypto.randomUUID();
    const now = new Date().toISOString();
    const normalizedPath = input.root_path.replace(/\\/g, '/');
    const hostName = (input.host_name || '').trim() || os.hostname();
    const gitBranch = input.git_branch || this.detectGitBranch(normalizedPath);

    const record: ProjectRecord = {
      id,
      name: input.name,
      root_path: normalizedPath,
      host_name: hostName,
      git_branch: gitBranch,
      default_model_tier: input.default_model_tier || 'high',
      default_thinking_budget: input.default_thinking_budget || 'fast',
      custom_instructions: input.custom_instructions || '',
      enabled_mcp_servers: JSON.stringify(input.enabled_mcp_servers || ['local-fetch', 'filesystem']),
      pinned_files: JSON.stringify(input.pinned_files || []),
      last_opened_at: now,
      created_at: now,
    };

    this.db
      .prepare(
        `INSERT INTO projects (
          id, name, root_path, host_name, git_branch, default_model_tier, default_thinking_budget,
          custom_instructions, enabled_mcp_servers, pinned_files, last_opened_at, created_at
        ) VALUES (
          @id, @name, @root_path, @host_name, @git_branch, @default_model_tier, @default_thinking_budget,
          @custom_instructions, @enabled_mcp_servers, @pinned_files, @last_opened_at, @created_at
        )`
      )
      .run(record);

    return record;
  }

  public updateProject(
    id: string,
    updates: Partial<{
      name: string;
      root_path: string;
      host_name: string;
      git_branch: string;
      default_model_tier: ModelTier;
      default_thinking_budget: ThinkingBudget;
      custom_instructions: string;
      enabled_mcp_servers: string[];
      pinned_files: string[];
    }>
  ): ProjectRecord | undefined {
    const existing = this.getProject(id);
    if (!existing) return undefined;

    const now = new Date().toISOString();
    const nextRoot = updates.root_path ? updates.root_path.replace(/\\/g, '/') : existing.root_path;
    const nextBranch =
      updates.git_branch ||
      (updates.root_path ? this.detectGitBranch(nextRoot) : existing.git_branch);

    const updated: ProjectRecord = {
      ...existing,
      name: updates.name ?? existing.name,
      root_path: nextRoot,
      host_name: updates.host_name !== undefined ? updates.host_name : existing.host_name,
      git_branch: nextBranch,
      default_model_tier: updates.default_model_tier ?? existing.default_model_tier,
      default_thinking_budget: updates.default_thinking_budget ?? existing.default_thinking_budget,
      custom_instructions: updates.custom_instructions ?? existing.custom_instructions,
      enabled_mcp_servers: updates.enabled_mcp_servers
        ? JSON.stringify(updates.enabled_mcp_servers)
        : existing.enabled_mcp_servers,
      pinned_files: updates.pinned_files
        ? JSON.stringify(updates.pinned_files)
        : existing.pinned_files,
      last_opened_at: now,
    };

    this.db
      .prepare(
        `UPDATE projects SET
          name = @name,
          root_path = @root_path,
          host_name = @host_name,
          git_branch = @git_branch,
          default_model_tier = @default_model_tier,
          default_thinking_budget = @default_thinking_budget,
          custom_instructions = @custom_instructions,
          enabled_mcp_servers = @enabled_mcp_servers,
          pinned_files = @pinned_files,
          last_opened_at = @last_opened_at
        WHERE id = @id`
      )
      .run(updated);

    return updated;
  }

  public deleteProject(id: string): void {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  // ==================== THREADS ====================
  public listThreads(projectId?: string): ThreadRecord[] {
    if (projectId) {
      return this.db
        .prepare('SELECT * FROM threads WHERE project_id = ? ORDER BY updated_at DESC')
        .all(projectId) as ThreadRecord[];
    }
    return this.db
      .prepare('SELECT * FROM threads ORDER BY updated_at DESC')
      .all() as ThreadRecord[];
  }

  public getThread(id: string): ThreadRecord | undefined {
    return this.db
      .prepare('SELECT * FROM threads WHERE id = ?')
      .get(id) as ThreadRecord | undefined;
  }

  public createThread(input: {
    id?: string;
    project_id: string;
    title?: string;
    status?: ThreadStatus;
    active_model_tier?: ModelTier;
    active_thinking_budget?: ThinkingBudget;
    kv_prefix_hash?: string;
    parent_thread_id?: string;
    branched_from_message_id?: string;
  }): ThreadRecord {
    const id = input.id || crypto.randomUUID();
    const now = new Date().toISOString();
    const record: ThreadRecord = {
      id,
      project_id: input.project_id,
      title: input.title || 'New Thread',
      status: input.status || 'idle',
      active_model_tier: input.active_model_tier || 'high',
      active_thinking_budget: input.active_thinking_budget || 'fast',
      kv_prefix_hash: input.kv_prefix_hash || crypto.createHash('sha256').update(id).digest('hex').slice(0, 16),
      parent_thread_id: input.parent_thread_id || '',
      branched_from_message_id: input.branched_from_message_id || '',
      updated_at: now,
      created_at: now,
    };

    this.db
      .prepare(
        `INSERT INTO threads (
          id, project_id, title, status, active_model_tier, active_thinking_budget,
          kv_prefix_hash, parent_thread_id, branched_from_message_id, updated_at, created_at
        ) VALUES (
          @id, @project_id, @title, @status, @active_model_tier, @active_thinking_budget,
          @kv_prefix_hash, @parent_thread_id, @branched_from_message_id, @updated_at, @created_at
        )`
      )
      .run(record);

    return record;
  }

  public updateThread(
    id: string,
    updates: Partial<{
      title: string;
      status: ThreadStatus;
      active_model_tier: ModelTier;
      active_thinking_budget: ThinkingBudget;
      kv_prefix_hash: string;
    }>
  ): ThreadRecord | undefined {
    const existing = this.getThread(id);
    if (!existing) return undefined;

    const updated: ThreadRecord = {
      ...existing,
      title: updates.title ?? existing.title,
      status: updates.status ?? existing.status,
      active_model_tier: updates.active_model_tier ?? existing.active_model_tier,
      active_thinking_budget: updates.active_thinking_budget ?? existing.active_thinking_budget,
      kv_prefix_hash: updates.kv_prefix_hash ?? existing.kv_prefix_hash,
      updated_at: new Date().toISOString(),
    };

    this.db
      .prepare(
        `UPDATE threads SET
          title = @title,
          status = @status,
          active_model_tier = @active_model_tier,
          active_thinking_budget = @active_thinking_budget,
          kv_prefix_hash = @kv_prefix_hash,
          updated_at = @updated_at
        WHERE id = @id`
      )
      .run(updated);

    return updated;
  }

  public deleteThread(id: string): void {
    this.streamManager.discardForThread(id);
    if (this.hasFts5) {
      try {
        this.db.prepare('DELETE FROM messages_fts WHERE thread_id = ?').run(id);
      } catch {}
    }
    this.db.prepare('DELETE FROM threads WHERE id = ?').run(id);
  }

  public clearThreadMessages(threadId: string): void {
    this.streamManager.discardForThread(threadId);
    if (this.hasFts5) {
      try {
        this.db.prepare('DELETE FROM messages_fts WHERE thread_id = ?').run(threadId);
      } catch {}
    }
    this.db.prepare('DELETE FROM messages WHERE thread_id = ?').run(threadId);
    this.updateThread(threadId, { status: 'idle' });
  }

  public compactThreadMessages(threadId: string, keepRecentCount = 4, summaryContent = ''): number {
    const msgs = this.db
      .prepare('SELECT id, role, content, created_at FROM messages WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(threadId) as Array<{ id: string; role: string; content: string; created_at: string }>;

    if (msgs.length <= keepRecentCount) {
      return 0;
    }

    const toPrune = msgs.slice(0, msgs.length - keepRecentCount);
    const kept = msgs.slice(msgs.length - keepRecentCount);
    const pruneIds = toPrune.map((m) => m.id);

    const tx = this.db.transaction(() => {
      const delMsg = this.db.prepare('DELETE FROM messages WHERE id = ?');
      const delTools = this.db.prepare('DELETE FROM tool_executions WHERE message_id = ?');
      for (const id of pruneIds) {
        delTools.run(id);
        delMsg.run(id);
      }
      if (summaryContent) {
        const summaryCreatedAt =
          kept.length > 0
            ? new Date(Math.max(0, Date.parse(kept[0].created_at) - 1)).toISOString()
            : new Date().toISOString();
        this.db
          .prepare(
            `INSERT INTO messages (
              id, thread_id, role, content, thinking_content, thinking_duration_ms,
              thinking_tokens, output_tokens, attachments, created_at
            ) VALUES (?, ?, 'system', ?, '', 0, 0, 0, '[]', ?)`
          )
          .run(crypto.randomUUID(), threadId, summaryContent, summaryCreatedAt);
      }
    });
    tx();
    return pruneIds.length;
  }

  public branchThreadFromMessage(
    threadId: string,
    upToMessageId?: string,
    customTitle?: string
  ): {
    thread: ThreadRecord;
    messages: Array<MessageRecord & { tool_executions: ToolExecutionRecord[] }>;
  } {
    const sourceThread = this.getThread(threadId);
    if (!sourceThread) {
      throw new Error(`Thread ${threadId} not found`);
    }

    const allMsgs = this.listMessages(threadId);
    let sliced = allMsgs;
    let branchedFromId = allMsgs[allMsgs.length - 1]?.id || '';

    if (upToMessageId) {
      const idx = allMsgs.findIndex((m) => m.id === upToMessageId);
      if (idx === -1) {
        throw new Error(`Message ${upToMessageId} not found in thread ${threadId}`);
      }
      sliced = allMsgs.slice(0, idx + 1);
      branchedFromId = upToMessageId;
    }

    const baseTitle = sourceThread.title.replace(/\s+\(Branch(?:\s+\d+)?\)$/i, '');
    const newThread = this.createThread({
      project_id: sourceThread.project_id,
      title: customTitle || `${baseTitle} (Branch)`,
      status: 'idle',
      active_model_tier: sourceThread.active_model_tier,
      active_thinking_budget: sourceThread.active_thinking_budget,
      parent_thread_id: threadId,
      branched_from_message_id: branchedFromId,
    });

    const insertMsg = this.db.prepare(
      `INSERT INTO messages (
        id, thread_id, role, content, thinking_content, thinking_duration_ms,
        thinking_tokens, output_tokens, attachments, created_at
      ) VALUES (
        @id, @thread_id, @role, @content, @thinking_content, @thinking_duration_ms,
        @thinking_tokens, @output_tokens, @attachments, @created_at
      )`
    );
    const insertTool = this.db.prepare(
      `INSERT INTO tool_executions (
        id, message_id, thread_id, tool_name, mcp_server, arguments_json,
        stdout_stream, stderr_stream, exit_code, status, duration_ms
      ) VALUES (
        @id, @message_id, @thread_id, @tool_name, @mcp_server, @arguments_json,
        @stdout_stream, @stderr_stream, @exit_code, @status, @duration_ms
      )`
    );

    const tx = this.db.transaction(() => {
      for (const m of sliced) {
        const newMsgId = crypto.randomUUID();
        insertMsg.run({
          id: newMsgId,
          thread_id: newThread.id,
          role: m.role,
          content: m.content,
          thinking_content: m.thinking_content,
          thinking_duration_ms: m.thinking_duration_ms,
          thinking_tokens: m.thinking_tokens,
          output_tokens: m.output_tokens,
          attachments: m.attachments,
          created_at: m.created_at,
        });
        for (const t of m.tool_executions || []) {
          insertTool.run({
            id: crypto.randomUUID(),
            message_id: newMsgId,
            thread_id: newThread.id,
            tool_name: t.tool_name,
            mcp_server: t.mcp_server,
            arguments_json: t.arguments_json,
            stdout_stream: t.stdout_stream,
            stderr_stream: t.stderr_stream,
            exit_code: t.exit_code,
            status: t.status,
            duration_ms: t.duration_ms,
          });
        }
      }
    });
    tx();

    return {
      thread: this.getThread(newThread.id) || newThread,
      messages: this.listMessages(newThread.id),
    };
  }

  public rewindThreadToMessage(
    threadId: string,
    messageId: string,
    revertFiles = true
  ): {
    rewound: boolean;
    threadId: string;
    targetMessageId: string;
    prunedMessageCount: number;
    revertedFiles: string[];
    messages: Array<MessageRecord & { tool_executions: ToolExecutionRecord[] }>;
    checkpoints: FileCheckpointRecord[];
  } {
    const thread = this.getThread(threadId);
    if (!thread) {
      throw new Error(`Thread ${threadId} not found`);
    }

    const orderedMsgs = this.db
      .prepare('SELECT id, created_at FROM messages WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(threadId) as Array<{ id: string; created_at: string }>;

    const targetIdx = orderedMsgs.findIndex((m) => m.id === messageId);
    if (targetIdx === -1) {
      throw new Error(`Message ${messageId} not found in thread ${threadId}`);
    }

    const pruneMsgs = orderedMsgs.slice(targetIdx + 1);
    const pruneIds = pruneMsgs.map((m) => m.id);
    const pruneIdSet = new Set(pruneIds);

    const revertedFiles: string[] = [];
    const cpsToDelete: string[] = [];

    if (pruneIds.length > 0) {
      const allCps = this.db
        .prepare('SELECT * FROM file_checkpoints WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC')
        .all(threadId) as FileCheckpointRecord[];

      for (const cp of allCps) {
        if (pruneIdSet.has(cp.message_id)) {
          if (revertFiles) {
            try {
              const res = this.revertFileCheckpoint(cp.id);
              if (res.reverted) {
                revertedFiles.push(res.filePath);
                cpsToDelete.push(cp.id);
              }
            } catch (err) {
              console.warn(`[DB] Failed to revert checkpoint ${cp.id}:`, err);
            }
          }
        }
      }
    }

    const tx = this.db.transaction(() => {
      const delTool = this.db.prepare('DELETE FROM tool_executions WHERE message_id = ?');
      const delMsg = this.db.prepare('DELETE FROM messages WHERE id = ?');
      for (const id of pruneIds) {
        delTool.run(id);
        delMsg.run(id);
      }
      const delCp = this.db.prepare('DELETE FROM file_checkpoints WHERE id = ?');
      for (const cpId of cpsToDelete) {
        delCp.run(cpId);
      }
    });
    tx();

    this.updateThread(threadId, { status: 'idle' });

    return {
      rewound: true,
      threadId,
      targetMessageId: messageId,
      prunedMessageCount: pruneIds.length,
      revertedFiles,
      messages: this.listMessages(threadId),
      checkpoints: this.listFileCheckpoints(threadId),
    };
  }

  // ==================== MESSAGES ====================
  public listMessages(threadId: string): Array<MessageRecord & { tool_executions: ToolExecutionRecord[] }> {
    const msgs = this.db
      .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(threadId) as MessageRecord[];

    const tools = this.db
      .prepare('SELECT * FROM tool_executions WHERE thread_id = ? ORDER BY rowid ASC')
      .all(threadId) as ToolExecutionRecord[];

    const toolsByMsg = new Map<string, ToolExecutionRecord[]>();
    for (const t of tools) {
      const arr = toolsByMsg.get(t.message_id) || [];
      arr.push(t);
      toolsByMsg.set(t.message_id, arr);
    }

    return msgs.map((m) => {
      // Overlay any un-flushed in-flight buffer
      const buf = this.streamManager.get(m.id);
      if (buf) {
        return {
          ...m,
          content: buf.content,
          thinking_content: buf.thinkingContent,
          thinking_duration_ms: buf.thinkingDurationMs,
          thinking_tokens: buf.thinkingTokens,
          output_tokens: buf.outputTokens,
          tool_executions: toolsByMsg.get(m.id) || [],
        };
      }
      return {
        ...m,
        tool_executions: toolsByMsg.get(m.id) || [],
      };
    });
  }

  public createMessage(input: {
    id?: string;
    thread_id: string;
    role: MessageRole;
    content?: string;
    thinking_content?: string;
    thinking_duration_ms?: number;
    thinking_tokens?: number;
    output_tokens?: number;
    model_name?: string;
    tokens_per_sec?: number;
    attachments?: unknown[];
  }): MessageRecord {
    const id = input.id || crypto.randomUUID();
    const now = new Date().toISOString();
    const record: MessageRecord = {
      id,
      thread_id: input.thread_id,
      role: input.role,
      content: input.content || '',
      thinking_content: input.thinking_content || '',
      thinking_duration_ms: input.thinking_duration_ms || 0,
      thinking_tokens: input.thinking_tokens || 0,
      output_tokens: input.output_tokens || 0,
      model_name: input.model_name || '',
      tokens_per_sec: input.tokens_per_sec || 0,
      attachments: JSON.stringify(input.attachments || []),
      created_at: now,
    };

    this.db
      .prepare(
        `INSERT INTO messages (
          id, thread_id, role, content, thinking_content, thinking_duration_ms,
          thinking_tokens, output_tokens, model_name, tokens_per_sec, attachments, created_at
        ) VALUES (
          @id, @thread_id, @role, @content, @thinking_content, @thinking_duration_ms,
          @thinking_tokens, @output_tokens, @model_name, @tokens_per_sec, @attachments, @created_at
        )`
      )
      .run(record);

    this.syncMessageFts(id);
    this.updateThread(input.thread_id, {});
    return record;
  }

  public updateMessageMeta(
    messageId: string,
    meta: { model_name?: string; tokens_per_sec?: number; output_tokens?: number }
  ): void {
    const sets: string[] = [];
    const params: Record<string, unknown> = { id: messageId };
    if (typeof meta.model_name === 'string') {
      sets.push('model_name = @model_name');
      params.model_name = meta.model_name;
    }
    if (typeof meta.tokens_per_sec === 'number' && Number.isFinite(meta.tokens_per_sec)) {
      sets.push('tokens_per_sec = @tokens_per_sec');
      params.tokens_per_sec = meta.tokens_per_sec;
    }
    if (typeof meta.output_tokens === 'number' && Number.isFinite(meta.output_tokens)) {
      sets.push('output_tokens = @output_tokens');
      params.output_tokens = meta.output_tokens;
    }
    if (sets.length === 0) return;
    this.db.prepare(`UPDATE messages SET ${sets.join(', ')} WHERE id = @id`).run(params);
  }

  public updateMessageAttachments(messageId: string, attachments: unknown[]): void {
    this.db
      .prepare('UPDATE messages SET attachments = ? WHERE id = ?')
      .run(JSON.stringify(attachments || []), messageId);
  }

  // ==================== 250ms STREAM REHYDRATION ENGINE ====================
  public beginStreamingMessage(messageId: string, threadId: string): void {
    this.streamManager.begin(messageId, threadId);
  }

  public appendThoughtDelta(
    messageId: string,
    threadId: string,
    delta: string,
    durationMs: number,
    thinkingTokens: number
  ): InFlightStreamBuffer {
    return this.streamManager.appendThoughtDelta(messageId, threadId, delta, durationMs, thinkingTokens);
  }

  public appendTokenDelta(
    messageId: string,
    threadId: string,
    delta: string,
    outputTokens: number
  ): InFlightStreamBuffer {
    return this.streamManager.appendTokenDelta(messageId, threadId, delta, outputTokens);
  }

  public resetStreamingMessageContent(messageId: string, newContent = ''): void {
    this.streamManager.resetContent(messageId, newContent);
    this.syncMessageFts(messageId);
  }

  public finalizeStreamingMessage(messageId: string): void {
    this.streamManager.finalize(messageId);
    this.syncMessageFts(messageId);
  }

  public discardStreamsForThread(threadId: string): void {
    this.streamManager.discardForThread(threadId);
  }

  public getActiveStreamsForThread(threadId: string): InFlightStreamBuffer[] {
    return this.streamManager.getActiveForThread(threadId);
  }

  public flushStreamBuffersNow(): void {
    this.streamManager.flushNow();
  }

  // ==================== TOOL EXECUTIONS ====================
  public createToolExecution(input: {
    id?: string;
    message_id: string;
    thread_id: string;
    tool_name: string;
    mcp_server?: string | null;
    arguments_json?: string;
  }): ToolExecutionRecord {
    const id = input.id || crypto.randomUUID();
    const record: ToolExecutionRecord = {
      id,
      message_id: input.message_id,
      thread_id: input.thread_id,
      tool_name: input.tool_name,
      mcp_server: input.mcp_server || null,
      arguments_json: input.arguments_json || '{}',
      stdout_stream: '',
      stderr_stream: '',
      exit_code: null,
      status: 'running',
      duration_ms: 0,
    };

    this.db
      .prepare(
        `INSERT INTO tool_executions (
          id, message_id, thread_id, tool_name, mcp_server, arguments_json,
          stdout_stream, stderr_stream, exit_code, status, duration_ms
        ) VALUES (
          @id, @message_id, @thread_id, @tool_name, @mcp_server, @arguments_json,
          @stdout_stream, @stderr_stream, @exit_code, @status, @duration_ms
        )`
      )
      .run(record);

    return record;
  }

  public updateToolExecution(
    id: string,
    updates: Partial<{
      stdout_stream: string;
      stderr_stream: string;
      exit_code: number | null;
      status: 'running' | 'success' | 'error';
      duration_ms: number;
    }>
  ): ToolExecutionRecord | undefined {
    const existing = this.db
      .prepare('SELECT * FROM tool_executions WHERE id = ?')
      .get(id) as ToolExecutionRecord | undefined;
    if (!existing) return undefined;

    const updated: ToolExecutionRecord = {
      ...existing,
      stdout_stream: updates.stdout_stream ?? existing.stdout_stream,
      stderr_stream: updates.stderr_stream ?? existing.stderr_stream,
      exit_code: updates.exit_code !== undefined ? updates.exit_code : existing.exit_code,
      status: updates.status ?? existing.status,
      duration_ms: updates.duration_ms ?? existing.duration_ms,
    };

    this.db
      .prepare(
        `UPDATE tool_executions SET
          stdout_stream = @stdout_stream,
          stderr_stream = @stderr_stream,
          exit_code = @exit_code,
          status = @status,
          duration_ms = @duration_ms
        WHERE id = @id`
      )
      .run(updated);

    return updated;
  }

  public finalizeRunningToolExecutions(messageId: string): number {
    const res = this.db
      .prepare(
        `UPDATE tool_executions 
         SET status = 'error',
             exit_code = COALESCE(exit_code, 1),
             stdout_stream = COALESCE(stdout_stream, ''),
             stderr_stream = CASE WHEN stderr_stream IS NULL OR stderr_stream = '' THEN 'Interrupted or finalized before completion' ELSE stderr_stream END
         WHERE message_id = ? AND status = 'running'`
      )
      .run(messageId);
    return res.changes;
  }

  public listToolExecutions(threadId: string): ToolExecutionRecord[] {
    return this.db
      .prepare('SELECT * FROM tool_executions WHERE thread_id = ? ORDER BY rowid ASC')
      .all(threadId) as ToolExecutionRecord[];
  }

  // ==================== FILE CHECKPOINTS (UNDO / TIME-TRAVEL) ====================
  public createFileCheckpoint(input: {
    id?: string;
    thread_id: string;
    message_id: string;
    file_path: string;
    previous_content_blob: string | null;
    new_content_blob: string;
  }): FileCheckpointRecord {
    const id = input.id || crypto.randomUUID();
    const record: FileCheckpointRecord = {
      id,
      thread_id: input.thread_id || '',
      message_id: input.message_id || '',
      file_path: input.file_path.replace(/\\/g, '/'),
      previous_content_blob: input.previous_content_blob,
      new_content_blob: input.new_content_blob,
      created_at: new Date().toISOString(),
    };

    if (!input.thread_id || !input.message_id) {
      return record;
    }
    const msgExists = this.db
      .prepare('SELECT 1 FROM messages WHERE id = ? AND thread_id = ?')
      .get(input.message_id, input.thread_id);
    if (!msgExists) {
      return record;
    }

    this.db
      .prepare(
        `INSERT INTO file_checkpoints (
          id, thread_id, message_id, file_path, previous_content_blob, new_content_blob, created_at
        ) VALUES (
          @id, @thread_id, @message_id, @file_path, @previous_content_blob, @new_content_blob, @created_at
        )`
      )
      .run(record);

    return record;
  }

  public listFileCheckpoints(threadId: string): FileCheckpointRecord[] {
    return this.db
      .prepare('SELECT * FROM file_checkpoints WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC')
      .all(threadId) as FileCheckpointRecord[];
  }

  public getFileCheckpoint(id: string): FileCheckpointRecord | undefined {
    return this.db
      .prepare('SELECT * FROM file_checkpoints WHERE id = ?')
      .get(id) as FileCheckpointRecord | undefined;
  }

  public revertFileCheckpoint(checkpointId: string): {
    reverted: boolean;
    filePath: string;
    restoredContent: string | null;
  } {
    const cp = this.getFileCheckpoint(checkpointId);
    if (!cp) {
      throw new Error(`Checkpoint ${checkpointId} not found`);
    }

    if (cp.previous_content_blob === null) {
      if (fs.existsSync(cp.file_path)) {
        fs.unlinkSync(cp.file_path);
      }
      return { reverted: true, filePath: cp.file_path, restoredContent: null };
    } else {
      fs.mkdirSync(path.dirname(cp.file_path), { recursive: true });
      fs.writeFileSync(cp.file_path, cp.previous_content_blob, 'utf-8');
      return {
        reverted: true,
        filePath: cp.file_path,
        restoredContent: cp.previous_content_blob,
      };
    }
  }

  public revertCheckpointAndRewindThread(checkpointId: string): {
    reverted: boolean;
    rewound: boolean;
    threadId: string;
    filePath: string;
    messages: MessageRecord[];
    checkpoints: FileCheckpointRecord[];
  } {
    const cp = this.db
      .prepare('SELECT rowid, * FROM file_checkpoints WHERE id = ?')
      .get(checkpointId) as (FileCheckpointRecord & { rowid: number }) | undefined;
    if (!cp) {
      throw new Error(`Checkpoint ${checkpointId} not found`);
    }

    const revertedCheckpointIds: string[] = [];

    // Roll back any newer checkpoints on this thread in reverse chronological order first
    const newerCheckpoints = this.db
      .prepare(
        'SELECT id FROM file_checkpoints WHERE thread_id = ? AND (created_at > ? OR (created_at = ? AND rowid > ?)) ORDER BY created_at DESC, rowid DESC'
      )
      .all(cp.thread_id, cp.created_at, cp.created_at, cp.rowid) as Array<{ id: string }>;
    for (const newer of newerCheckpoints) {
      const res = this.revertFileCheckpoint(newer.id);
      if (res.reverted) {
        revertedCheckpointIds.push(newer.id);
      }
    }

    // Revert the selected checkpoint itself
    const targetRes = this.revertFileCheckpoint(checkpointId);
    if (targetRes.reverted) {
      revertedCheckpointIds.push(checkpointId);
    }

    const msgRow = cp.message_id
      ? (this.db
          .prepare('SELECT rowid, created_at FROM messages WHERE id = ?')
          .get(cp.message_id) as { rowid: number; created_at: string } | undefined)
      : undefined;

    const tx = this.db.transaction(() => {
      const delCp = this.db.prepare('DELETE FROM file_checkpoints WHERE id = ?');
      for (const id of revertedCheckpointIds) {
        delCp.run(id);
      }

      if (msgRow) {
        this.db
          .prepare(
            'DELETE FROM messages WHERE thread_id = ? AND (created_at > ? OR (created_at = ? AND rowid > ?))'
          )
          .run(cp.thread_id, msgRow.created_at, msgRow.created_at, msgRow.rowid);
      } else {
        this.db
          .prepare('DELETE FROM messages WHERE thread_id = ? AND created_at > ?')
          .run(cp.thread_id, cp.created_at);
      }
      this.db
        .prepare("UPDATE threads SET status = 'idle', updated_at = ? WHERE id = ?")
        .run(new Date().toISOString(), cp.thread_id);
    });
    tx();

    return {
      reverted: true,
      rewound: true,
      threadId: cp.thread_id,
      filePath: cp.file_path,
      messages: this.listMessages(cp.thread_id),
      checkpoints: this.listFileCheckpoints(cp.thread_id),
    };
  }

  // ==================== SWARM SESSIONS, MEMBERS & BOARD ====================
  public createOrGetSwarmSession(parentThreadId: string, title = 'Swarm Session'): SwarmSessionRecord {
    const existing = this.getSwarmSessionByThread(parentThreadId);
    if (existing) return existing;
    const record: SwarmSessionRecord = {
      id: `swarm-${crypto.randomUUID().slice(0, 8)}`,
      parent_thread_id: parentThreadId,
      title,
      status: 'active',
      created_at: Date.now(),
    };
    this.db
      .prepare(
        `INSERT INTO swarm_sessions (id, parent_thread_id, title, status, created_at)
         VALUES (@id, @parent_thread_id, @title, @status, @created_at)`
      )
      .run(record);
    return record;
  }

  public getSwarmSessionByThread(parentThreadId: string): SwarmSessionRecord | undefined {
    return this.db
      .prepare('SELECT * FROM swarm_sessions WHERE parent_thread_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(parentThreadId) as SwarmSessionRecord | undefined;
  }

  public getSwarmSession(id: string): SwarmSessionRecord | undefined {
    return this.db
      .prepare('SELECT * FROM swarm_sessions WHERE id = ?')
      .get(id) as SwarmSessionRecord | undefined;
  }

  public updateSwarmSession(id: string, patch: Partial<Pick<SwarmSessionRecord, 'title' | 'status'>>): SwarmSessionRecord | undefined {
    const existing = this.getSwarmSession(id);
    if (!existing) return undefined;
    const next = {
      id,
      title: patch.title ?? existing.title,
      status: patch.status ?? existing.status,
    };
    this.db
      .prepare('UPDATE swarm_sessions SET title = @title, status = @status WHERE id = @id')
      .run(next);
    return this.getSwarmSession(id);
  }

  public upsertSwarmMember(input: {
    id?: string;
    swarm_id: string;
    name: string;
    added_by?: string;
    thread_id: string;
    model?: string;
    state?: SwarmMemberState;
    workspace_mode?: SwarmWorkspaceMode;
    workspace_path?: string;
    channels?: string[];
    wait_since?: number;
    mentions_only?: boolean;
    last_read_seq?: number;
    last_post_seq?: number;
    brief?: string;
  }): SwarmMemberRecord {
    const existing = this.getSwarmMember(input.swarm_id, input.name);
    const record: SwarmMemberRecord = {
      id: existing?.id || input.id || `member-${crypto.randomUUID().slice(0, 8)}`,
      swarm_id: input.swarm_id,
      name: input.name,
      added_by: input.added_by ?? existing?.added_by ?? 'coordinator',
      thread_id: input.thread_id,
      model: input.model ?? existing?.model ?? '',
      state: input.state ?? existing?.state ?? 'waiting',
      workspace_mode: input.workspace_mode ?? existing?.workspace_mode ?? 'inherit',
      workspace_path: input.workspace_path ?? existing?.workspace_path ?? '',
      channels_json: input.channels ? JSON.stringify(input.channels) : existing?.channels_json ?? '["main"]',
      wait_since: input.wait_since ?? existing?.wait_since ?? 0,
      mentions_only: input.mentions_only !== undefined ? (input.mentions_only ? 1 : 0) : existing?.mentions_only ?? 1,
      last_read_seq: input.last_read_seq ?? existing?.last_read_seq ?? 0,
      last_post_seq: input.last_post_seq ?? existing?.last_post_seq ?? 0,
      brief: input.brief ?? existing?.brief ?? '',
    };
    this.db
      .prepare(
        `INSERT INTO swarm_members (
          id, swarm_id, name, added_by, thread_id, model, state,
          workspace_mode, workspace_path, channels_json, wait_since,
          mentions_only, last_read_seq, last_post_seq, brief
        ) VALUES (
          @id, @swarm_id, @name, @added_by, @thread_id, @model, @state,
          @workspace_mode, @workspace_path, @channels_json, @wait_since,
          @mentions_only, @last_read_seq, @last_post_seq, @brief
        )
        ON CONFLICT(swarm_id, name) DO UPDATE SET
          added_by = excluded.added_by,
          thread_id = excluded.thread_id,
          model = excluded.model,
          state = excluded.state,
          workspace_mode = excluded.workspace_mode,
          workspace_path = excluded.workspace_path,
          channels_json = excluded.channels_json,
          wait_since = excluded.wait_since,
          mentions_only = excluded.mentions_only,
          last_read_seq = excluded.last_read_seq,
          last_post_seq = excluded.last_post_seq,
          brief = excluded.brief`
      )
      .run(record);
    return this.getSwarmMember(input.swarm_id, input.name)!;
  }

  public getSwarmMember(swarmId: string, name: string): SwarmMemberRecord | undefined {
    return this.db
      .prepare('SELECT * FROM swarm_members WHERE swarm_id = ? AND name = ?')
      .get(swarmId, name) as SwarmMemberRecord | undefined;
  }

  public listSwarmMembers(swarmId: string): SwarmMemberRecord[] {
    return this.db
      .prepare('SELECT * FROM swarm_members WHERE swarm_id = ? ORDER BY rowid ASC')
      .all(swarmId) as SwarmMemberRecord[];
  }

  public updateSwarmMember(
    swarmId: string,
    name: string,
    patch: Partial<{
      model: string;
      state: SwarmMemberState;
      workspace_path: string;
      wait_since: number;
      mentions_only: boolean;
      last_read_seq: number;
      last_post_seq: number;
      brief: string;
    }>
  ): SwarmMemberRecord | undefined {
    const existing = this.getSwarmMember(swarmId, name);
    if (!existing) return undefined;
    const next = {
      swarm_id: swarmId,
      name,
      model: patch.model ?? existing.model,
      state: patch.state ?? existing.state,
      workspace_path: patch.workspace_path ?? existing.workspace_path,
      wait_since: patch.wait_since ?? existing.wait_since,
      mentions_only: patch.mentions_only !== undefined ? (patch.mentions_only ? 1 : 0) : existing.mentions_only,
      last_read_seq: patch.last_read_seq ?? existing.last_read_seq,
      last_post_seq: patch.last_post_seq ?? existing.last_post_seq,
      brief: patch.brief ?? existing.brief,
    };
    this.db
      .prepare(
        `UPDATE swarm_members SET
          model = @model, state = @state, workspace_path = @workspace_path,
          wait_since = @wait_since, mentions_only = @mentions_only,
          last_read_seq = @last_read_seq, last_post_seq = @last_post_seq,
          brief = @brief
        WHERE swarm_id = @swarm_id AND name = @name`
      )
      .run(next);
    return this.getSwarmMember(swarmId, name);
  }

  public appendSwarmMessage(input: {
    swarm_id: string;
    channel?: string;
    agent: string;
    text: string;
    kind?: string;
    mentions?: string[];
  }): SwarmMessageRecord {
    const info = this.db
      .prepare(
        `INSERT INTO swarm_messages (swarm_id, channel, agent, text, kind, mentions_json, created_at)
         VALUES (@swarm_id, @channel, @agent, @text, @kind, @mentions_json, @created_at)`
      )
      .run({
        swarm_id: input.swarm_id,
        channel: input.channel || 'main',
        agent: input.agent,
        text: input.text,
        kind: input.kind || 'message',
        mentions_json: JSON.stringify(input.mentions || []),
        created_at: Date.now(),
      });
    return this.db
      .prepare('SELECT * FROM swarm_messages WHERE seq = ?')
      .get(info.lastInsertRowid) as SwarmMessageRecord;
  }

  public readSwarmMessages(
    swarmId: string,
    opts: { since?: number; limit?: number; seqs?: number[]; channel?: string } = {}
  ): SwarmMessageRecord[] {
    if (Array.isArray(opts.seqs) && opts.seqs.length > 0) {
      const cleanSeqs = opts.seqs.filter((n) => Number.isFinite(n));
      if (cleanSeqs.length === 0) return [];
      const placeholders = cleanSeqs.map(() => '?').join(',');
      return this.db
        .prepare(`SELECT * FROM swarm_messages WHERE swarm_id = ? AND seq IN (${placeholders}) ORDER BY seq ASC`)
        .all(swarmId, ...cleanSeqs) as SwarmMessageRecord[];
    }

    const limit = Math.max(1, Math.min(200, opts.limit ?? 20));
    const channelFilter = opts.channel ? ' AND channel = ?' : '';
    const channelArgs = opts.channel ? [opts.channel] : [];

    if (opts.since !== undefined) {
      return this.db
        .prepare(`SELECT * FROM swarm_messages WHERE swarm_id = ? AND seq > ?${channelFilter} ORDER BY seq ASC LIMIT ?`)
        .all(swarmId, opts.since, ...channelArgs, limit) as SwarmMessageRecord[];
    }

    const latestDesc = this.db
      .prepare(`SELECT * FROM swarm_messages WHERE swarm_id = ?${channelFilter} ORDER BY seq DESC LIMIT ?`)
      .all(swarmId, ...channelArgs, limit) as SwarmMessageRecord[];
    return latestDesc.reverse();
  }

  public getSwarmHead(swarmId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS head FROM swarm_messages WHERE swarm_id = ?')
      .get(swarmId) as { head: number } | undefined;
    return row?.head ?? 0;
  }

  public close(): void {
    this.streamManager.dispose();
    this.db.close();
  }
}
