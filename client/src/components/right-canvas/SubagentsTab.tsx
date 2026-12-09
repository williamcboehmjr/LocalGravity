import React, { useState, useEffect, useCallback } from 'react';
import {
  Users,
  Cpu,
  Terminal,
  RefreshCw,
  Trash2,
  Send,
  ChevronDown,
  ChevronRight,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Network,
  MessageSquare,
} from 'lucide-react';
import { useSessionStore } from '../../store/useSessionStore';
import { useArtifactStore } from '../../store/useArtifactStore';

interface BgTask {
  taskId: string;
  type: 'command' | 'timer';
  title: string;
  commandOrPrompt: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  exitCode: number | null;
  startedAt: number;
  completedAt: number | null;
  recentLogs: string[];
}

interface SubagentMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
  timestamp?: number;
}

/** Subagents & Background Tasks tab with conversation inspector, logs, kill, and send_input support. */
export const SubagentsTab: React.FC = () => {
  const apiBaseUrl = useSessionStore((s) => s.apiBaseUrl);
  const sessionId = useSessionStore((s) => s.sessionId);
  const allSubagentTasks = useSessionStore((s) => s.subagentTasks);
  const selectedSubagentId = useSessionStore((s) => s.selectedSubagentId);
  const setSelectedSubagentId = useSessionStore((s) => s.setSelectedSubagentId);
  const storeBgTasks = useSessionStore((s) => s.backgroundTasks) as BgTask[];
  const setBackgroundTasks = useSessionStore((s) => s.setBackgroundTasks);
  const swarmState = useSessionStore((s) => s.swarmState);
  const setActiveTab = useArtifactStore((s) => s.setActiveTab);

  const subagentTasks = allSubagentTasks.filter(
    (s) => !s.thread_id || s.thread_id === sessionId
  );

  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [subagentConvos, setSubagentConvos] = useState<Record<string, SubagentMessage[]>>({});
  const [loadingConvoId, setLoadingConvoId] = useState<string | null>(null);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [refreshing, setRefreshing] = useState(false);

  const loadSubagentConversation = useCallback(
    async (id: string, silent = false) => {
      if (!silent) setLoadingConvoId(id);
      try {
        const res = await fetch(`${apiBaseUrl}/api/subagents/${encodeURIComponent(id)}/messages`);
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.messages)) {
            setSubagentConvos((prev) => ({ ...prev, [id]: data.messages }));
          }
        }
      } catch {}
      if (!silent) setLoadingConvoId((curr) => (curr === id ? null : curr));
    },
    [apiBaseUrl]
  );

  useEffect(() => {
    if (selectedSubagentId) {
      setExpandedIds((prev) => ({ ...prev, [selectedSubagentId]: true }));
      void loadSubagentConversation(selectedSubagentId);
    }
  }, [selectedSubagentId, loadSubagentConversation]);

  const selectedSubagent = subagentTasks.find((s) => s.id === selectedSubagentId);
  const isSelectedRunning = selectedSubagent?.status === 'running';

  useEffect(() => {
    if (!selectedSubagentId || !isSelectedRunning) return;
    const timer = setInterval(() => {
      void loadSubagentConversation(selectedSubagentId, true);
    }, 2000);
    return () => clearInterval(timer);
  }, [selectedSubagentId, isSelectedRunning, loadSubagentConversation]);

  const loadTasks = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/tasks`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.tasks)) setBackgroundTasks(data.tasks);
      }
    } catch {}
    setRefreshing(false);
  }, [apiBaseUrl, setBackgroundTasks]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  const bgTasks: BgTask[] = storeBgTasks || [];
  const hasRunningBg = bgTasks.some((t) => t.status === 'running');

  useEffect(() => {
    if (!hasRunningBg) return;
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [hasRunningBg]);

  const formatBgElapsed = (startedAt: number) => {
    const sec = Math.max(0, Math.floor((nowMs - startedAt) / 1000));
    return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`;
  };

  const toggleExpand = (id: string) =>
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));

  const handleKill = async (taskId: string) => {
    try {
      await fetch(`${apiBaseUrl}/api/tasks/${encodeURIComponent(taskId)}/kill`, { method: 'POST' });
      loadTasks();
    } catch {}
  };

  const handleSendInput = async (taskId: string, e: React.FormEvent) => {
    e.preventDefault();
    const val = inputs[taskId];
    if (!val) return;
    try {
      await fetch(`${apiBaseUrl}/api/tasks/${encodeURIComponent(taskId)}/input`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: val }),
      });
      setInputs((prev) => ({ ...prev, [taskId]: '' }));
      loadTasks();
    } catch {}
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 text-xs bg-[#131314]">
      <div className="px-3 py-2 bg-[#161618] border-b border-[#222226] flex items-center justify-between shrink-0 select-none">
        <div className="flex items-center gap-1.5 font-medium text-[#E8EAED]">
          <Users className="w-3.5 h-3.5 text-[#8AB4F8]" />
          <span>Subagents & Background Tasks</span>
        </div>
        <button
          type="button"
          onClick={loadTasks}
          className={`p-1 rounded hover:bg-[#222327] text-[#8E8E93] hover:text-[#E8EAED] cursor-pointer ${
            refreshing ? 'animate-spin text-[#8AB4F8]' : ''
          }`}
          title="Refresh tasks"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {/* Active Swarm Roster & Live Board Feed */}
        {swarmState && (
          <section className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[#8E8E93] min-w-0">
                <Network className="w-3 h-3 text-[#8AB4F8] shrink-0" />
                <span className="truncate">
                  Swarm: {swarmState.title || 'Active'} ({swarmState.members.length})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('swarm')}
                className="text-[11px] text-[#8AB4F8] hover:underline shrink-0 cursor-pointer"
              >
                Full Board →
              </button>
            </div>

            <div className="space-y-1.5">
              {swarmState.members.map((m) => {
                const key = `swarm:${m.name}`;
                const open = Boolean(expandedIds[key]);
                const memberPosts = swarmState.messages
                  .filter(
                    (msg) =>
                      msg.agent === m.name ||
                      (msg.text || '').toLowerCase().includes(`@${m.name.toLowerCase()}`)
                  )
                  .slice(-6);
                return (
                  <div
                    key={m.id || m.name}
                    className="rounded-lg bg-[#17181B] border border-[#25262B] overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => toggleExpand(key)}
                      className="w-full flex items-center justify-between gap-2 p-2 text-left hover:bg-[#1E1F24] cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {m.state === 'working' ? (
                          <Loader2 className="w-3.5 h-3.5 text-[#8AB4F8] animate-spin shrink-0" />
                        ) : m.state === 'waiting' ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        ) : (
                          <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        )}
                        <span className="font-mono font-medium text-[#E8EAED] truncate">
                          {m.name}
                        </span>
                        <span className="text-[10px] font-mono text-[#70757A] shrink-0">
                          {m.state}
                        </span>
                      </div>
                      {open ? (
                        <ChevronDown className="w-3.5 h-3.5 text-[#6E6E73] shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-[#6E6E73] shrink-0" />
                      )}
                    </button>

                    {m.brief && (
                      <div className="px-2.5 pb-1.5 text-[11px] text-[#9AA0A6] truncate">
                        {m.brief}
                      </div>
                    )}

                    {open && (
                      <div className="border-t border-[#222328] bg-[#101113] p-2 space-y-1.5 max-h-56 overflow-y-auto">
                        {memberPosts.length === 0 ? (
                          <div className="text-[11px] text-[#6E6E73]">
                            No board posts for @{m.name} yet.
                          </div>
                        ) : (
                          memberPosts.map((msg) => (
                            <div
                              key={msg.seq}
                              className="rounded bg-[#17191E] border border-[#242730] px-2 py-1 text-[11px]"
                            >
                              <div className="flex items-center justify-between text-[9.5px] font-mono text-[#70757A] mb-0.5">
                                <span>
                                  #{msg.seq} • {msg.agent}
                                </span>
                                <span>{msg.channel || 'main'}</span>
                              </div>
                              <div className="text-[#D2D6DC] whitespace-pre-wrap break-words max-h-24 overflow-y-auto">
                                {msg.text}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {swarmState.messages.length > 0 && (
                <div className="rounded-lg bg-[#16171A] border border-[#222328] p-2 space-y-1">
                  <div className="flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider text-[#70757A]">
                    <MessageSquare className="w-3 h-3 text-[#8AB4F8]" />
                    <span>Latest Board Messages (#{swarmState.head})</span>
                  </div>
                  {swarmState.messages.slice(-3).map((msg) => (
                    <div key={msg.seq} className="text-[11px] text-[#BDC1C6] truncate">
                      <span className="font-mono text-[#8AB4F8]">{msg.agent}:</span>{' '}
                      <span>{msg.text}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {/* Subagents */}
        <section className="space-y-2">
          <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[#8E8E93] px-1">
            <Cpu className="w-3 h-3 text-[#C58AF9]" />
            <span>Subagents ({subagentTasks.length})</span>
          </div>

          {subagentTasks.length === 0 ? (
            <div className="p-2.5 rounded-lg bg-[#16171A] border border-[#222328] text-[11px] text-[#6E6E73]">
              No subagents invoked in this session yet.
            </div>
          ) : (
            <div className="space-y-1.5">
              {subagentTasks.map((sa) => {
                const open = Boolean(expandedIds[sa.id]);
                const isSelected = selectedSubagentId === sa.id;
                const convo = subagentConvos[sa.id] || [];
                const visibleMsgs = convo.filter((m) => m.role !== 'system');
                return (
                  <div
                    key={sa.id}
                    className={`rounded-lg bg-[#17181B] border overflow-hidden transition-colors ${
                      isSelected ? 'border-[#8AB4F8]/60 ring-1 ring-[#8AB4F8]/25' : 'border-[#25262B]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        const nextOpen = !open;
                        toggleExpand(sa.id);
                        setSelectedSubagentId(nextOpen ? sa.id : null);
                        if (nextOpen) loadSubagentConversation(sa.id);
                      }}
                      className="w-full flex items-center justify-between gap-2 p-2 text-left hover:bg-[#1E1F24] cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {sa.status === 'running' ? (
                          <Loader2 className="w-3.5 h-3.5 text-[#8AB4F8] animate-spin shrink-0" />
                        ) : sa.status === 'error' ? (
                          <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        )}
                        <span className="font-medium text-[#E8EAED] truncate">{sa.role}</span>
                        <span className="text-[10px] font-mono text-[#70757A]">
                          step {sa.step}/{sa.maxSteps}
                        </span>
                      </div>
                      {open ? (
                        <ChevronDown className="w-3.5 h-3.5 text-[#6E6E73] shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-[#6E6E73] shrink-0" />
                      )}
                    </button>

                    {sa.summary && (
                      <div className="px-2.5 pb-2 text-[11px] text-[#9AA0A6] leading-snug">
                        {sa.summary}
                      </div>
                    )}

                    {open && (
                      <div className="border-t border-[#222328] bg-[#101113] p-2.5 space-y-2 max-h-72 overflow-y-auto">
                        {loadingConvoId === sa.id && visibleMsgs.length === 0 ? (
                          <div className="text-[11px] text-[#8E8E93] flex items-center gap-1.5">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>Loading subagent conversation...</span>
                          </div>
                        ) : visibleMsgs.length > 0 ? (
                          visibleMsgs.map((m, idx) => (
                            <div
                              key={idx}
                              className={`rounded-md px-2.5 py-1.5 text-[11px] leading-relaxed ${
                                m.role === 'user'
                                  ? 'bg-[#1D1F24] border border-[#2C2F36] text-[#E8EAED]'
                                  : m.role === 'tool'
                                    ? 'bg-[#14161A] border border-[#22252C] text-[#9AA0A6] font-mono text-[10.5px]'
                                    : 'bg-[#171920] border border-[#252A36] text-[#D2E3FC]'
                              }`}
                            >
                              <div className="text-[9.5px] uppercase tracking-wider font-semibold text-[#70757A] mb-0.5 flex items-center justify-between">
                                <span>{m.role === 'tool' ? `tool: ${m.name || 'output'}` : m.role}</span>
                                {m.tool_calls && m.tool_calls.length > 0 && (
                                  <span className="text-[#8AB4F8] font-mono lowercase">
                                    {m.tool_calls.map((tc) => tc.function?.name).filter(Boolean).join(', ')}
                                  </span>
                                )}
                              </div>
                              <div className="whitespace-pre-wrap break-words max-h-32 overflow-y-auto">
                                {m.content || (m.tool_calls?.length ? '(dispatched tool calls)' : '')}
                              </div>
                            </div>
                          ))
                        ) : sa.logs && sa.logs.length > 0 ? (
                          <div className="font-mono text-[10.5px] text-[#BDC1C6] space-y-0.5">
                            {sa.logs.map((line, i) => (
                              <div key={i} className="whitespace-pre-wrap">
                                {line}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="text-[11px] text-[#6E6E73]">Waiting for subagent output...</div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Background Tasks */}
        <section className="space-y-2">
          <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[#8E8E93] px-1">
            <Terminal className="w-3 h-3 text-emerald-400" />
            <span>Background Tasks ({bgTasks.length})</span>
          </div>

          {bgTasks.length === 0 ? (
            <div className="p-2.5 rounded-lg bg-[#16171A] border border-[#222328] text-[11px] text-[#6E6E73]">
              No active background commands or timers.
            </div>
          ) : (
            <div className="space-y-1.5">
              {bgTasks.map((t) => {
                const open = Boolean(expandedIds[t.taskId]);
                return (
                  <div
                    key={t.taskId}
                    className="rounded-lg bg-[#17181B] border border-[#25262B] overflow-hidden"
                  >
                    <div className="flex items-center justify-between gap-2 p-2">
                      <button
                        type="button"
                        onClick={() => toggleExpand(t.taskId)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        {t.status === 'running' ? (
                          <Loader2 className="w-3.5 h-3.5 text-[#8AB4F8] animate-spin shrink-0" />
                        ) : t.status === 'failed' || t.status === 'cancelled' ? (
                          <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        )}
                        <span className="font-mono text-[11.5px] text-[#E8EAED] truncate">
                          {t.title}
                        </span>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <span className="px-1.5 py-0.5 rounded bg-[#222327] text-[10px] font-mono text-[#9AA0A6]">
                          {t.status === 'running' ? `running · ${formatBgElapsed(t.startedAt)}` : t.status}
                        </span>
                        {t.status === 'running' && (
                          <button
                            type="button"
                            onClick={() => handleKill(t.taskId)}
                            className="p-1 rounded hover:bg-rose-950/60 text-[#8E8E93] hover:text-rose-300 cursor-pointer"
                            title="Kill task"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    {open && (
                      <div className="border-t border-[#222328] bg-[#101113] p-2 space-y-2">
                        <div className="font-mono text-[10.5px] text-[#BDC1C6] max-h-40 overflow-y-auto space-y-0.5">
                          {t.recentLogs.length === 0 ? (
                            <span className="text-[#6E6E73]">No log output yet.</span>
                          ) : (
                            t.recentLogs.map((l, idx) => (
                              <div key={idx} className="whitespace-pre-wrap">
                                {l}
                              </div>
                            ))
                          )}
                        </div>

                        {t.status === 'running' && t.type === 'command' && (
                          <form
                            onSubmit={(e) => handleSendInput(t.taskId, e)}
                            className="flex items-center gap-1"
                          >
                            <input
                              type="text"
                              value={inputs[t.taskId] || ''}
                              onChange={(e) =>
                                setInputs((prev) => ({ ...prev, [t.taskId]: e.target.value }))
                              }
                              placeholder="Send stdin..."
                              className="flex-1 bg-[#16171A] border border-[#2C2D32] rounded px-2 py-1 text-[11px] font-mono text-[#E8EAED] outline-none"
                            />
                            <button
                              type="submit"
                              className="px-2 py-1 rounded bg-[#242529] hover:bg-[#303238] text-[#8AB4F8] cursor-pointer"
                              title="Send input"
                            >
                              <Send className="w-3 h-3" />
                            </button>
                          </form>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
