import fs from 'node:fs';
import os from 'node:os';
import type { LocalGravityDB, ModelTier, ThinkingBudget } from '../db/database.js';
import type { TabbyEngine } from '../tabby/tabbyEngine.js';
import {
  deduplicateRepeatedSequences,
  isStrataOrchestratorTier,
  isSeniorDevOrchestratorTier,
} from '../tabby/tabbyEngine.js';
import { TIER_SPECS } from '../tabby/modelSpecs.js';
import { GOOGLE_MODEL_SPECS } from '../google/googleAiEngine.js';
import {
  SENIOR_DEV_MALE_FINAL_PROSE_PERSONA,
  SENIOR_DEV_PERSONA_END_MARKER,
} from '../voice/seniorDevPersonas.js';
import type { McpClientManager } from '../mcp/mcpManager.js';
import type { SkillManager } from '../skills/skillManager.js';
import type { SharedTerminalManager } from '../terminal/terminalManager.js';
import type { BuiltinToolExecutor } from '../tools/builtinTools.js';
import type { Harness2Manager } from '../harness/harnessManager.js';
import type { AttachmentManager, SavedAttachment } from '../files/attachmentManager.js';
import { autoCompactMessages, offloadStaleImages } from '../utils/autoCompactor.js';
import { computeAdaptiveThinkingConfig, computeOrchestratorStepConfig } from './adaptiveCot.js';
import { detectPrematureStop } from './prematureStop.js';
import { parseAntigravitySlashCommand } from './slashCommands.js';
import { buildTurnSystemDirective, buildVolatileTurnContext } from './systemPrompt.js';
import { RepeatCallTracker } from '../tools/toolGuards.js';
import { captureWorkspaceSnapshot, computeWorkspaceTurnDiff } from '../tools/workspaceChanges.js';
import { buildChatHistoryMessages } from './messageBuilder.js';
import { TurnPhaseEmitter } from './turnStateMachine.js';
import { BUILTIN_TOOLS_SCHEMA } from '../tools/builtinTools.js';
import { SWARM_TOOLS_SCHEMA } from '../tools/builtinToolsSchema.js';
import { SwarmManager } from '../swarm/swarmManager.js';
import { EdgeBridgeManager } from '../bridge/edgeBridge.js';
import { SKILL_TOOLS_SCHEMA } from '../skills/skillManager.js';
import { selectScopedTools } from '../tools/toolScoper.js';
import { ComfyCompanionManager } from '../tools/handlers/comfyui/comfyCompanion.js';

const READ_ONLY_INSPECTION_TOOLS = new Set([
  'read_file',
  'list_dir',
  'list_directory',
  'search_code',
  'search_codebase',
  'find_files',
  'code_outline',
  'git_status',
  'git_diff',
  'grep_search',
  'read_harness',
  'list_skills',
  'read_skill',
  'search_sessions',
  'inspect_system',
  'inspect_models',
  'read_system_logs',
  'mcp_unity-mcp_read_console',
  'mcp_unity-mcp_find_gameobjects',
  'mcp_unreal-mcp_editor_project_info',
  'mcp_unreal-mcp_editor_get_map_info',
  'mcp_unreal-mcp_editor_get_world_outliner',
  'mcp_unreal-mcp_editor_list_assets',
  'mcp_unreal-mcp_editor_search_assets',
  'mcp_unreal-mcp_editor_get_asset_info',
  'mcp_unreal-mcp_editor_validate_assets',
  'mcp_godot-mcp_get_godot_version',
  'mcp_godot-mcp_list_projects',
  'mcp_godot-mcp_get_project_info',
  'mcp_godot-mcp_get_debug_output',
]);

const MUTATING_TERMINAL_RE =
  /(\b(Set-Content|Add-Content|Out-File|Remove-Item|New-Item|Move-Item|Copy-Item|mkdir|rmdir|rm|mv|cp|touch|Unity\.exe|UnrealEditor-Cmd|UnrealEditor|RunUAT|Godot_v4|godot|Start-Process|Stop-Process|npm|npx|tsc|node|python|uvx|pip|dotnet|msbuild|cargo|gradle|cmake|git\s+(add|commit|push|checkout|switch|merge|reset|tag)|Invoke-RestMethod)\b|(?<!-)>(?!=)|>>)/i;
const READ_ONLY_TERMINAL_RE =
  /\b(Get-ChildItem|Get-Content|Select-String|Test-Path|Get-Process|Get-Item|Get-CimInstance|Get-Location|dir|ls|cat|type|head|tail|where|pwd|git\s+(status|log|diff|branch))\b/i;

export function isReadOnlyToolCall(toolName: string, args?: any): boolean {
  if (READ_ONLY_INSPECTION_TOOLS.has(toolName)) return true;
  if (toolName === 'run_terminal') {
    const cmd = String(args?.command || '').trim();
    if (!cmd) return true;
    if (MUTATING_TERMINAL_RE.test(cmd)) return false;
    return READ_ONLY_TERMINAL_RE.test(cmd);
  }
  return false;
}

export function stripLeakedToolCallXml(text: string): string {
  if (!text) return '';
  return text
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '')
    .replace(/<tool_call>[\s\S]*$/gi, '')
    .replace(/<function=[^>]*>[\s\S]*?<\/function>/gi, '')
    .replace(/<function=[\s\S]*$/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const EDIT_INTENT_RE =
  /\b(fix|patch|edit|refactor|implement|build|create|add|update|change|modify|write|remove|delete|bug|clean\s*up)\b/i;

export type TurnPhaseName =
  | 'queued'
  | 'prefilling'
  | 'thinking'
  | 'streaming_prose'
  | 'preparing_tool_call'
  | 'executing_tools'
  | 'synthesizing_final_prose'
  | 'completed'
  | 'aborted'
  | 'error';

export interface ActiveTurnSnapshot {
  seq: number;
  thread_id: string;
  threadId: string;
  turn_id: string;
  message_id: string;
  phase: TurnPhaseName;
  is_active: boolean;
  step: number;
  max_steps: number;
  status_label: string;
  thinking_finished: boolean;
  active_tool_id?: string;
  error?: string;
  timestamp: number;
}

const HANDOFF_TO_QWEN4_TOOL = {
  type: 'function' as const,
  function: {
    name: 'handoff_to_qwen4',
    description:
      'Hand off real codebase inspection, file edits, refactoring, builds, or tests to Qwen4 35B-A3B once the design/goal is clear. Do NOT call this while still brainstorming or clarifying a vague idea with the user.',
    parameters: {
      type: 'object',
      properties: {
        task_brief: {
          type: 'string',
          description:
            'Exact engineering brief for Qwen4 35B-A3B explaining what to inspect, implement, and verify.',
        },
        constraints: {
          type: 'string',
          description:
            'Anti-bug guardrails, edge cases, or architectural constraints Qwen4 must follow.',
        },
        files_hint: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of likely file paths or directories to inspect first.',
        },
      },
      required: ['task_brief'],
    },
  },
};

export interface PromptTurnDeps {
  db: LocalGravityDB;
  tabby: TabbyEngine;
  mcp: McpClientManager;
  skills: SkillManager;
  tools: BuiltinToolExecutor;
  harness: Harness2Manager;
  terminal: SharedTerminalManager;
  attachmentManager: AttachmentManager;
  broadcastSync: (event: Record<string, any>) => void;
  activeAbortControllers: Map<string, AbortController>;
  activeTurns?: Map<string, ActiveTurnSnapshot>;
  repoRoot: string;
}

function isAbortLikeError(err: any): boolean {
  return (
    err?.name === 'AbortError' ||
    err?.code === 'ABORT_ERR' ||
    Boolean(err?.message?.toLowerCase().includes('abort'))
  );
}

export function formatToolExecutionOutput(stdout: string, stderr: string, exitCode: number): string {
  const out = (stdout || '').trim();
  const err = (stderr || '').trim();
  let combined = '';
  if (out && err) {
    combined = `${out}\n[stderr]\n${err}`;
  } else {
    combined = out || err || 'Success (no output)';
  }
  if (exitCode !== 0 && !combined.includes(`[exit_code: ${exitCode}]`)) {
    combined = combined ? `${combined}\n[exit_code: ${exitCode}]` : `[exit_code: ${exitCode}]`;
  }
  return combined;
}

export function createPromptTurnHandler(deps: PromptTurnDeps) {
  const { db, tabby, mcp, skills, tools, harness, attachmentManager, broadcastSync, activeAbortControllers, activeTurns, repoRoot } = deps;

  return async function handlePromptTurn(params: {
    threadId: string;
    prompt: string;
    tier: ModelTier;
    thinkingBudget: ThinkingBudget;
    attachments?: any[];
    executionPolicy?: 'always_proceed' | 'request_review' | 'ask_before_running';
  }) {
    const promptStr = typeof params.prompt === 'string' ? params.prompt : '';
    let thread = db.getThread(params.threadId);
    if (!thread) {
      const defaultProj = db.ensureDefaultProject(repoRoot);
      thread = db.createThread({
        id: params.threadId,
        project_id: defaultProj.id,
        title: promptStr.slice(0, 42) || 'New Thread',
        active_model_tier: params.tier,
        active_thinking_budget: params.thinkingBudget,
      });
    } else if (
      thread.title === 'New Thread' ||
      thread.title === 'Initial Thread' ||
      thread.title === 'New Conversation' ||
      thread.title === 'New Project'
    ) {
      const cleanTitle = promptStr.replace(/\s+/g, ' ').trim().slice(0, 44);
      if (cleanTitle) {
        thread = db.updateThread(thread.id, { title: cleanTitle }) || thread;
        broadcastSync({ type: 'THREAD_UPDATED', payload: { thread } });
      }
    }

    const project = db.getProject(thread.project_id) || db.ensureDefaultProject(repoRoot);
    const compiledHarness = harness.buildCompiledHarnessPrompt(project.root_path);

    const savedAttachments: SavedAttachment[] = [];
    const slashInfo = parseAntigravitySlashCommand(promptStr);
    const effectiveThinkingBudget: ThinkingBudget = slashInfo.forceThinkingBudget || params.thinkingBudget;

    const companionMgr = ComfyCompanionManager.getInstance();
    const studioCfg = companionMgr.getConfig();
    const effectiveCompanionBrain = companionMgr.resolveEffectiveBrain(studioCfg);
    const effectiveOllamaModel = companionMgr.resolveOllamaModel(studioCfg);
    const isComfyStudioTurn =
      slashInfo.command === '/comfy' ||
      Boolean(slashInfo.preferredWorkflow) ||
      (studioCfg.studioMode && !slashInfo.command);

    const brainProviderCfg = tabby.getBrainProviderConfig?.() || { provider: 'strata' as const };
    const resolvedModelDisplayName =
      brainProviderCfg.provider === 'google_ai_studio'
        ? tabby.getBrainProviderPublicConfig?.().activeDisplayName ||
          (brainProviderCfg.selectedGoogleModel
            ? GOOGLE_MODEL_SPECS[brainProviderCfg.selectedGoogleModel]?.displayName
            : undefined) ||
          'Gemini 4'
        : isComfyStudioTurn
          ? effectiveCompanionBrain === 'ollama_vision'
            ? `ComfyUI Vision (${effectiveOllamaModel} → ${studioCfg.defaultWorkflow})`
            : `ComfyUI Studio (${studioCfg.defaultWorkflow})`
          : TIER_SPECS[params.tier]?.displayName || 'Qwen4 35B-A3B Unbound v1.4';

    const userMsg = db.createMessage({
      thread_id: thread.id,
      role: 'user',
      content: promptStr,
      attachments: [],
    });
    const assistantMsg = db.createMessage({
      thread_id: thread.id,
      role: 'assistant',
      content: '',
      thinking_content: '',
      model_name: resolvedModelDisplayName,
    });
    db.beginStreamingMessage(assistantMsg.id, thread.id);
    db.updateThread(thread.id, {
      status: effectiveThinkingBudget === 'off' ? 'executing_tool' : 'thinking',
      active_model_tier: params.tier,
      active_thinking_budget: params.thinkingBudget,
    });
    const abortController = new AbortController();
    activeAbortControllers.set(thread.id, abortController);

    const send = (event: Record<string, any>) =>
      broadcastSync({
        ...event,
        payload: {
          thread_id: thread!.id,
          threadId: thread!.id,
          message_id: assistantMsg.id,
          ...(event.payload || {}),
        },
      });

    const phaseEmitter = new TurnPhaseEmitter({
      threadId: thread.id,
      turnId: assistantMsg.id,
      initialMaxSteps: slashInfo.maxToolSteps,
      activeTurns,
      send,
    });
    const emitPhase = phaseEmitter.emit.bind(phaseEmitter);

    send({
      type: 'TURN_STARTED',
      payload: {
        turn_id: assistantMsg.id,
        userMessage: userMsg,
        assistantMessage: assistantMsg,
        tier: params.tier,
        thinkingBudget: params.thinkingBudget,
        active_model: resolvedModelDisplayName,
        brain_provider: brainProviderCfg.provider,
      },
    });
    emitPhase('queued', 'Starting turn...');

    const subagentId = `subagent-${assistantMsg.id.slice(0, 8)}`;
    let emitSubagentEvents = false;
    let turnOutcome: 'completed' | 'aborted' | 'error' = 'completed';
    let turnErrorMsg = '';
    let turnStep = 0;

    try {
      if (Array.isArray(params.attachments) && params.attachments.length > 0) {
        for (const rawAtt of params.attachments) {
          try {
            if (typeof rawAtt === 'string') {
              const saved = await attachmentManager.saveAttachment(thread.id, {
                dataUrl: rawAtt,
                name: rawAtt.startsWith('data:image/') ? `image_${Date.now()}.jpg` : `upload_${Date.now()}.bin`,
              });
              savedAttachments.push(saved);
            } else if (rawAtt && typeof rawAtt === 'object') {
              const saved = await attachmentManager.saveAttachment(thread.id, {
                id: rawAtt.id,
                name: rawAtt.name,
                type: rawAtt.type,
                size: rawAtt.size,
                dataUrl: rawAtt.base64DataUrl || rawAtt.dataUrl || rawAtt.url,
                savedPath: rawAtt.savedPath,
              });
              savedAttachments.push(saved);
            }
          } catch (attErr) {
            console.error('[PromptTurn] Error saving attachment:', attErr);
          }
        }
        const attToPersist = savedAttachments.length > 0 ? savedAttachments : params.attachments || [];
        db.updateMessageAttachments(userMsg.id, attToPersist);
        userMsg.attachments = JSON.stringify(attToPersist);
      }

      const history = db.listMessages(thread.id);

      // Fast-path for /compact
      if (promptStr.trim().toLowerCase().startsWith('/compact')) {
        const msgCount = history.length;
        const mockMsgs = history.map((m) => ({
          role: m.role,
          content:
            m.content +
            (Array.isArray(m.tool_executions) && m.tool_executions.length > 0
              ? '\n' +
                m.tool_executions
                  .map((t) => `[Tool ${t.tool_name}]: ${(t.stdout_stream || t.stderr_stream || '').slice(0, 600)}`)
                  .join('\n')
              : ''),
        }));
        const cRes = autoCompactMessages(mockMsgs, 42000, 4, { forceCompact: true, pruneBudgetChars: 42000 });
        const prunedCount = db.compactThreadMessages(thread.id, 6, cRes.distilledMemory || cRes.summary);
        const summaryNote =
          `✅ **Context Compacted (/compact)**\n\n` +
          `Compacted **${msgCount}** historical messages in thread **${thread.title}** (${cRes.previousTokens} → ${cRes.compactedTokens} est. tokens, pruned ${prunedCount} older turns into Working Memory).\n` +
          `Older intermediate tool outputs and verbose turns have been distilled into a compact Working Memory Snapshot.`;
        send({
          type: 'CONTEXT_COMPACTED',
          payload: {
            threadId: thread.id,
            previousTokens: cRes.previousTokens,
            compactedTokens: cRes.compactedTokens,
            compactedTurnCount: cRes.compactedTurnCount,
            summary: cRes.summary,
            timestamp: Date.now(),
          },
        });
        db.appendTokenDelta(assistantMsg.id, thread.id, summaryNote, Math.ceil(summaryNote.length / 4));
        send({
          type: 'TOKEN_STREAM',
          payload: {
            session_id: thread.id,
            thread_id: thread.id,
            message_id: assistantMsg.id,
            chunk: summaryNote,
            output_tokens: Math.ceil(summaryNote.length / 4),
            is_finished: true,
          },
        });
        db.finalizeStreamingMessage(assistantMsg.id);
        db.updateMessageMeta(assistantMsg.id, {
          model_name: resolvedModelDisplayName,
          output_tokens: Math.ceil(summaryNote.length / 4),
        });
        const updatedThread = db.updateThread(thread.id, { status: 'idle' });
        emitPhase('completed', 'Completed');
        send({
          type: 'TURN_COMPLETED',
          payload: {
            threadId: thread.id,
            messageId: assistantMsg.id,
            message_id: assistantMsg.id,
            thread: updatedThread,
            final_content: summaryNote,
            active_model: resolvedModelDisplayName,
            brain_provider: brainProviderCfg.provider,
            telemetry: tabby.getTelemetry(),
          },
        });
        return;
      }

      // Fast-path for /reload
      if (promptStr.trim().toLowerCase().startsWith('/reload')) {
        const discoveredSkills = skills.discoverSkills?.() || [];
        harness.ensureWorkspaceHarness(project.root_path);
        const components = harness.listHarnessComponents(project.root_path);
        const mcpServers = mcp.loadConfig?.() || [];
        const permRules = tools.getPermissionEngine?.()?.reloadRules?.() || [];
        const reloadPayload = {
          reloaded: true,
          skillsCount: discoveredSkills.length,
          skills: discoveredSkills,
          componentsCount: components.length,
          mcpServersCount: mcpServers.length,
          permissionRulesCount: permRules.length,
          timestamp: Date.now(),
        };
        send({ type: 'HARNESS_RELOADED', payload: reloadPayload });
        const reloadNote =
          `🔄 **Harness Hot-Reloaded (/reload)**\n\n` +
          `- **Skills:** ${discoveredSkills.length} discovered (${discoveredSkills.slice(0, 8).map((s) => `\`${s.name}\``).join(', ') || 'none'})\n` +
          `- **Harness² Components:** ${components.length} active in \`.localgravity/harness/\`\n` +
          `- **MCP Servers:** ${mcpServers.filter((s) => s.enabled).length} enabled / ${mcpServers.length} configured\n` +
          `- **Permission Rules:** ${permRules.length} rules loaded`;
        db.appendTokenDelta(assistantMsg.id, thread.id, reloadNote, Math.ceil(reloadNote.length / 4));
        send({
          type: 'TOKEN_STREAM',
          payload: {
            session_id: thread.id,
            thread_id: thread.id,
            message_id: assistantMsg.id,
            chunk: reloadNote,
            output_tokens: Math.ceil(reloadNote.length / 4),
            is_finished: true,
          },
        });
        db.finalizeStreamingMessage(assistantMsg.id);
        db.updateMessageMeta(assistantMsg.id, {
          model_name: resolvedModelDisplayName,
          output_tokens: Math.ceil(reloadNote.length / 4),
        });
        const updatedThread = db.updateThread(thread.id, { status: 'idle' });
        emitPhase('completed', 'Completed');
        send({
          type: 'TURN_COMPLETED',
          payload: {
            threadId: thread.id,
            messageId: assistantMsg.id,
            message_id: assistantMsg.id,
            thread: updatedThread,
            final_content: reloadNote,
            active_model: resolvedModelDisplayName,
            brain_provider: brainProviderCfg.provider,
            telemetry: tabby.getTelemetry(),
          },
        });
        return;
      }

      const edgeBridge = EdgeBridgeManager.getInstance();
      const remoteClient = project.host_name
        ? edgeBridge.getClientByHost(project.host_name)
        : edgeBridge.getRemoteClientForThread(thread.id);
      const remoteHostNote = remoteClient
        ? `\n[REMOTE HOST BRIDGE ACTIVE]: File and terminal tools execute on "${remoteClient.hostname}" (${remoteClient.platform}${remoteClient.homeDir ? `, home: "${remoteClient.homeDir}"` : ''}).\n`
        : project.host_name && edgeBridge.isRemoteHost(project.host_name)
          ? `\n[REMOTE HOST OFFLINE]: This project belongs to "${project.host_name}", which is currently offline.\n`
          : '';

      const activePreset = harness.getActivePreset?.() || 'standard';
      const presetDirective = harness.getPresetDirective?.(activePreset) || '';
      const pluginDirectives = harness.compileActivePluginDirectives?.(project.root_path) || '';
      const policyDirective =
        params.executionPolicy === 'request_review' || params.executionPolicy === 'ask_before_running'
          ? '=== PLAN REVIEW POLICY ACTIVE (ASK BEFORE RUNNING) ===\n' +
            'The user has enabled Plan Review / Ask Before Running. Before performing mutating file edits (`write_file`, `edit_file`) or destructive/mutating shell commands, present your concise plan and ask the user for confirmation unless their latest message explicitly approves proceeding.'
          : '';
      const combinedModeDirective = [slashInfo.modeDirective, presetDirective, pluginDirectives, policyDirective]
        .filter(Boolean)
        .join('\n\n');

      const expandedSystemDirective = buildTurnSystemDirective({
        projectName: project.name,
        projectRoot: project.root_path,
        gitBranch: project.git_branch,
        customInstructions: project.custom_instructions,
        remoteHostNote,
        slashCommand: slashInfo.command,
        modeDirective: combinedModeDirective,
        compiledHarness,
        skillsSection: skills.buildSkillsPromptSection?.() || '',
        mcpInstructions: mcp.getServerInstructionsBlock?.() || '',
        brainProvider: brainProviderCfg.provider,
        tier: params.tier,
        resolvedModelDisplayName,
        isComfyStudio: isComfyStudioTurn,
        comfyDefaultWorkflow: studioCfg.defaultWorkflow,
        comfyCompanionBrain: effectiveCompanionBrain,
        comfyOllamaModel: effectiveOllamaModel,
        promptStr,
      });

      const historyMessages = buildChatHistoryMessages({
        history,
        assistantMsgId: assistantMsg.id,
        savedAttachments,
        slashCommand: slashInfo.command,
        slashCleanPrompt: slashInfo.cleanPrompt,
        limit: isComfyStudioTurn ? 6 : params.tier === 'senior_dev' ? 10 : 14,
      });

      const volatileContext = buildVolatileTurnContext({
        promptStr,
        projectRoot: project.root_path,
        searchSessions: (q) => db.searchSessionHistory(q, 5, thread!.id),
      });
      const beforeWsSnapshot = captureWorkspaceSnapshot(project.root_path);
      if (volatileContext && historyMessages.length > 0) {
        const lastIdx = historyMessages.length - 1;
        const lastMsg = historyMessages[lastIdx];
        if (lastMsg.role === 'user') {
          if (typeof lastMsg.content === 'string') {
            lastMsg.content = `${lastMsg.content}\n\n${volatileContext}`;
          } else if (Array.isArray(lastMsg.content)) {
            lastMsg.content = [...lastMsg.content, { type: 'text', text: `\n\n${volatileContext}` }];
          }
        }
      }

      const chatMessages: Array<{ role: string; content: any; tool_calls?: any[]; tool_call_id?: string; name?: string }> = [
        { role: 'system', content: expandedSystemDirective },
        ...historyMessages,
      ];

      const MAX_TOOL_STEPS = slashInfo.maxToolSteps;
      const MAX_AUTO_CONTINUES = slashInfo.maxAutoContinues;
      let step = 0;
      let totalStep = 0;
      let autoContinueCount = 0;
      let cumulativeOutputTokens = 0;
      let cumulativeThinkingTokens = 0;
      let lastThinkingMs = 0;
      const turnStartMs = Date.now();
      let hasExecutedTools = false;
      let committedFinalContent = '';
      const collectedStepNotes: string[] = [];
      let lastStepHadToolError = false;
      const MAX_STEP_WINDOWS = 4;
      let stepWindowCount = 0;
      let hitWindowCap = false;
      let consecutiveErrorSteps = 0;
      let consecutiveReadOnlySteps = 0;
      let mutatingToolCallsInWindow = 0;
      const isEditIntentPrompt = EDIT_INTENT_RE.test(promptStr);
      let lastToolSignature = '';
      let repeatedSignatureCount = 0;
      let hitStuckLoop = false;
      const usedToolsInTurn = new Set<string>();
      const skillsReadInTurn = new Set<string>();
      const repeatTracker = new RepeatCallTracker();
      emitSubagentEvents = ['/goal', '/teamwork', '/swarm'].includes(slashInfo.command || '');

      if (emitSubagentEvents) {
        send({
          type: 'SUBAGENT_EVENT',
          payload: {
            id: subagentId,
            thread_id: thread.id,
            message_id: assistantMsg.id,
            role: slashInfo.subagentRole,
            command: slashInfo.command || 'autonomous',
            status: 'running',
            step: 1,
            maxSteps: MAX_TOOL_STEPS,
            summary: `Starting ${slashInfo.subagentRole} (${
              brainProviderCfg.provider === 'google_ai_studio'
                ? resolvedModelDisplayName
                : params.tier.toUpperCase()
            } • ${effectiveThinkingBudget.toUpperCase()})`,
            timestamp: Date.now(),
          },
        });
      }

      const isSeniorDevOrchestrator =
        !isComfyStudioTurn &&
        brainProviderCfg.provider !== 'google_ai_studio' &&
        isSeniorDevOrchestratorTier(params.tier);
      let seniorDevDelegatedToQwen4 = false;
      let qwen4CodingStepCount = 0;
      const qwen4ToolSummaries: string[] = [];

      const runInferenceStep = async (infParams: Parameters<TabbyEngine['streamChatCompletion']>[0]) => {
        if (isComfyStudioTurn && typeof tabby.getGoogleEngine === 'function') {
          return await ComfyCompanionManager.getInstance().streamStudioTurn(
            infParams,
            tabby.getGoogleEngine(),
            (p) => tabby.streamChatCompletion(p)
          );
        }
        return await tabby.streamChatCompletion(infParams);
      };

      const compactThreshold =
        brainProviderCfg.provider === 'google_ai_studio' ? 140000 : 42000;

      while (step < MAX_TOOL_STEPS) {
        step++;
        totalStep++;
        turnStep = totalStep;
        const isLastWindow = stepWindowCount + 1 >= MAX_STEP_WINDOWS;
        const isFinalStep = isLastWindow && step === MAX_TOOL_STEPS;
        phaseEmitter.setStepState(step, MAX_TOOL_STEPS, false);

        let stepThinkingClosed = false;
        let streamedTokensThisStep = false;
        const closeThinking = () => {
          if (stepThinkingClosed) return;
          stepThinkingClosed = true;
          phaseEmitter.setThinkingFinished(true);
          send({
            type: 'THOUGHT_STREAM',
            payload: {
              session_id: thread!.id,
              chunk: '',
              elapsed_ms: lastThinkingMs,
              token_count: cumulativeThinkingTokens,
              is_finished: true,
            },
          });
        };

        const executedToolsThisStep: Array<{
          id: string;
          toolName: string;
          arguments: any;
          rawArguments?: string;
          output: string;
          screenshotBase64?: string;
          hadError?: boolean;
        }> = [];
        const recordedParseErrorKeys = new Set<string>();

        const recordMalformedToolCall = (info: {
          toolName: string;
          rawArguments: string;
          error: string;
          callId?: string;
        }) => {
          const toolName = (info.toolName || 'unknown_tool').trim();
          const rawArgs = String(info.rawArguments || '');
          const dedupeKey = `${info.callId || ''}:${toolName}:${rawArgs}`;
          if (recordedParseErrorKeys.has(dedupeKey)) return;
          recordedParseErrorKeys.add(dedupeKey);

          closeThinking();
          hasExecutedTools = true;
          usedToolsInTurn.add(toolName);
          const errMsg = `Malformed tool call arguments for "${toolName}": ${info.error}. Raw arguments: ${rawArgs.slice(0, 400)}. Please re-invoke "${toolName}" with valid JSON arguments.`;
          const toolExec = db.createToolExecution({
            message_id: assistantMsg.id,
            thread_id: thread!.id,
            tool_name: toolName,
            mcp_server: toolName.startsWith('mcp_') ? 'mcp' : null,
            arguments_json: rawArgs || '{}',
          });
          db.updateToolExecution(toolExec.id, {
            stdout_stream: '',
            stderr_stream: errMsg,
            exit_code: 1,
            status: 'error',
            duration_ms: 0,
          });
          send({
            type: 'TOOL_EVENT',
            payload: {
              session_id: thread!.id,
              thread_id: thread!.id,
              message_id: assistantMsg.id,
              tool_execution_id: toolExec.id,
              tool_name: toolName,
              command: `${toolName}(${rawArgs.slice(0, 120)})`,
              arguments: {},
              output: `${errMsg}\n[exit_code: 1]`,
              exit_code: 1,
              duration_ms: 0,
              status: 'error',
            },
          });
          executedToolsThisStep.push({
            id: info.callId || toolExec.id,
            toolName,
            arguments: {},
            rawArguments: rawArgs || '{}',
            output: `${errMsg}\n[exit_code: 1]`,
            hadError: true,
          });
        };

        const includeSwarmBoardTools =
          slashInfo.command === '/swarm' || SwarmManager.getInstance().hasActiveSwarm(thread.id);
        const recentContext = [
          project?.name || '',
          project?.root_path || '',
          thread?.title || '',
          ...chatMessages
            .filter((m: any) => m.role === 'user' || m.role === 'assistant')
            .slice(-4)
            .map((m: any) => (typeof m.content === 'string' ? m.content.slice(0, 400) : '')),
        ]
          .filter(Boolean)
          .join('\n');
        const isPhase1SeniorDev = isSeniorDevOrchestrator && !seniorDevDelegatedToQwen4;
        const baseActiveTools = isFinalStep
          ? undefined
          : selectScopedTools({
              prompt: slashInfo.cleanPrompt || promptStr,
              recentContext,
              slashCommand: slashInfo.command,
              forceLean: isPhase1SeniorDev || slashInfo.command === '/lean' || activePreset === 'minimal',
              forceComfyStudio: isComfyStudioTurn,
              includeSwarmBoardTools,
              builtinTools: BUILTIN_TOOLS_SCHEMA,
              skillTools: isPhase1SeniorDev ? [] : SKILL_TOOLS_SCHEMA,
              mcpTools: isPhase1SeniorDev ? [] : mcp.exportOpenAiTools(),
              swarmTools: includeSwarmBoardTools ? SWARM_TOOLS_SCHEMA : undefined,
              previouslyUsedTools: usedToolsInTurn,
            });
        const activeTools =
          isSeniorDevOrchestrator && !seniorDevDelegatedToQwen4 && Array.isArray(baseActiveTools)
            ? [HANDOFF_TO_QWEN4_TOOL, ...baseActiveTools]
            : baseActiveTools;

        if (isFinalStep && hasExecutedTools && chatMessages.length > 0) {
          const lastMsg = chatMessages[chatMessages.length - 1];
          const alreadyAppended =
            lastMsg?.role === 'user' &&
            typeof lastMsg.content === 'string' &&
            lastMsg.content.includes('[FINAL SYNTHESIS STEP]:');
          if (!alreadyAppended) {
            chatMessages.push({
              role: 'user',
              content:
                '[FINAL SYNTHESIS STEP]: You have gathered all needed information from tools. Now write your complete, detailed analysis, code refactoring, and actionable solution for the user.',
            });
          }
        }

        const stepTier: ModelTier =
          isSeniorDevOrchestrator && seniorDevDelegatedToQwen4 ? 'high' : params.tier;
        const stepThinkingBudget: ThinkingBudget =
          isSeniorDevOrchestrator && seniorDevDelegatedToQwen4 ? 'low' : effectiveThinkingBudget;
        const stepIndexForEngine =
          isSeniorDevOrchestrator && seniorDevDelegatedToQwen4 ? qwen4CodingStepCount + 1 : totalStep;
        const stepCompactThreshold =
          brainProviderCfg.provider === 'google_ai_studio'
            ? 140000
            : isSeniorDevOrchestrator && !seniorDevDelegatedToQwen4
              ? 11000
              : compactThreshold;

        const isLocalOrchestrator =
          !isComfyStudioTurn &&
          brainProviderCfg.provider !== 'google_ai_studio' &&
          isStrataOrchestratorTier(stepTier);
        const orchestratorStep = isLocalOrchestrator
          ? computeOrchestratorStepConfig(stepTier, stepIndexForEngine, lastStepHadToolError)
          : null;
        const adaptiveCot = computeAdaptiveThinkingConfig(stepThinkingBudget, stepIndexForEngine);
        const stepModeLabel = isComfyStudioTurn
          ? effectiveCompanionBrain === 'ollama_vision'
            ? `ComfyUI Studio • ollama:${effectiveOllamaModel}`
            : `ComfyUI Studio • ${effectiveCompanionBrain}`
          : isSeniorDevOrchestrator && !seniorDevDelegatedToQwen4
            ? 'Senior Dev 14B (Ollama • Hash Out & Orchestrate)'
            : isSeniorDevOrchestrator && seniorDevDelegatedToQwen4
              ? `Qwen4 35B-A3B Coder (Low Think • Step ${qwen4CodingStepCount + 1})`
              : orchestratorStep
                ? orchestratorStep.modeLabel
                : adaptiveCot.modeLabel;
        send({
          type: 'ADAPTIVE_COT_STATE',
          payload: {
            threadId: thread!.id,
            stepIndex: totalStep,
            budget: stepThinkingBudget,
            reasoningEffort:
              isSeniorDevOrchestrator && !seniorDevDelegatedToQwen4
                ? 'none'
                : orchestratorStep
                  ? orchestratorStep.reasoningEffort
                  : adaptiveCot.reasoningEffort,
            reasoningBudgetTokens:
              isSeniorDevOrchestrator && !seniorDevDelegatedToQwen4
                ? 0
                : orchestratorStep
                  ? orchestratorStep.reasoningBudgetTokens
                  : adaptiveCot.reasoningBudgetTokens,
            modeLabel: stepModeLabel,
            timestamp: Date.now(),
          },
        });
        send({
          type: 'THOUGHT_STREAM',
          payload: {
            session_id: thread!.id,
            thread_id: thread!.id,
            message_id: assistantMsg.id,
            chunk: totalStep > 1 ? `\n\n[Step ${totalStep} (${stepModeLabel})]: ` : '',
            elapsed_ms: Date.now() - turnStartMs,
            token_count: cumulativeThinkingTokens,
            is_finished: false,
          },
        });

        const imgOffload = offloadStaleImages(chatMessages, 2);
        if (imgOffload.offloadedCount > 0) {
          chatMessages.splice(0, chatMessages.length, ...imgOffload.messages);
        }
        const compactRes = autoCompactMessages(chatMessages, stepCompactThreshold, 6);
        if (compactRes.didCompact) {
          chatMessages.splice(0, chatMessages.length, ...compactRes.messages);
          send({
            type: 'CONTEXT_COMPACTED',
            payload: {
              threadId: thread!.id,
              previousTokens: compactRes.previousTokens,
              compactedTokens: compactRes.compactedTokens,
              compactedTurnCount: compactRes.compactedTurnCount,
              summary: compactRes.summary,
              timestamp: Date.now(),
            },
          });
        }

        emitPhase(
          'prefilling',
          isSeniorDevOrchestrator && seniorDevDelegatedToQwen4 && qwen4CodingStepCount === 0
            ? 'Handing coding work to Qwen4 35B-A3B...'
            : totalStep === 1
              ? 'Processing prompt...'
              : `Evaluating tool outputs (Step ${step}/${MAX_TOOL_STEPS})...`
        );
        const result = await runInferenceStep({
          tier: stepTier,
          thinkingBudget: stepThinkingBudget,
          stepIndex: stepIndexForEngine,
          hadToolError: lastStepHadToolError,
          messages: compactRes.messages,
          tools: activeTools,
          abortSignal: abortController.signal,
          onToolCallPreparing: (toolName) => {
            closeThinking();
            emitPhase('preparing_tool_call', toolName ? `Preparing tool call: ${toolName}...` : 'Preparing tool call...');
          },
          onThoughtDelta: (delta, elapsedMs) => {
            emitPhase('thinking', `Thinking (Step ${step}/${MAX_TOOL_STEPS})...`);
            cumulativeThinkingTokens += Math.max(1, Math.ceil(delta.length / 4));
            lastThinkingMs = elapsedMs;
            const liveTokPerSec =
              tabby.getTelemetry().tokensPerSec ||
              Number((cumulativeThinkingTokens / Math.max(0.08, elapsedMs / 1000)).toFixed(1));
            db.appendThoughtDelta(assistantMsg.id, thread!.id, delta, elapsedMs, cumulativeThinkingTokens);
            send({
              type: 'THOUGHT_STREAM',
              payload: {
                session_id: thread!.id,
                thread_id: thread!.id,
                message_id: assistantMsg.id,
                chunk: delta,
                elapsed_ms: elapsedMs,
                token_count: cumulativeThinkingTokens,
                tokens_per_sec: liveTokPerSec,
                is_finished: false,
              },
            });
          },
          onTokenDelta: (delta, _tokenCount, measuredTokPerSec) => {
            closeThinking();
            if (delta) streamedTokensThisStep = true;
            if (isFinalStep && hasExecutedTools) emitPhase('synthesizing_final_prose', 'Synthesizing final response...');
            else emitPhase('streaming_prose', 'Writing response...');
            cumulativeOutputTokens += Math.max(1, Math.ceil(delta.length / 4));
            const liveTokPerSec =
              measuredTokPerSec ||
              tabby.getTelemetry().tokensPerSec ||
              Number((cumulativeOutputTokens / Math.max(0.08, (Date.now() - turnStartMs) / 1000)).toFixed(1));
            db.appendTokenDelta(assistantMsg.id, thread!.id, delta, cumulativeOutputTokens);
            send({
              type: 'TOKEN_STREAM',
              payload: {
                session_id: thread!.id,
                thread_id: thread!.id,
                message_id: assistantMsg.id,
                chunk: delta,
                output_tokens: cumulativeOutputTokens,
                tokens_per_sec: liveTokPerSec,
                is_finished: false,
              },
            });
          },
          onToolCallParseError: isFinalStep
            ? undefined
            : (info) => {
                recordMalformedToolCall(info);
              },
          onToolCallRequest: isFinalStep
            ? undefined
            : async (toolName, toolArgs) => {
                closeThinking();
                hasExecutedTools = true;
                usedToolsInTurn.add(toolName);
                db.updateThread(thread!.id, { status: 'executing_tool' });
                const cmdFormatted = `${toolName}(${JSON.stringify(toolArgs)})`;
                const toolExec = db.createToolExecution({
                  message_id: assistantMsg.id,
                  thread_id: thread!.id,
                  tool_name: toolName,
                  mcp_server: toolName.startsWith('mcp_') ? 'mcp' : null,
                  arguments_json: JSON.stringify(toolArgs),
                });

                emitPhase('executing_tools', `Running ${toolName}...`, { active_tool_id: toolExec.id });
                send({
                  type: 'TOOL_EVENT',
                  payload: {
                    session_id: thread!.id,
                    thread_id: thread!.id,
                    message_id: assistantMsg.id,
                    tool_execution_id: toolExec.id,
                    tool_name: toolName,
                    command: cmdFormatted,
                    arguments: toolArgs,
                    output: '',
                    status: 'running',
                  },
                });

                if (isSeniorDevOrchestrator && toolName === 'handoff_to_qwen4') {
                  const handoffOutput =
                    'Handoff accepted. Qwen4 35B-A3B is now taking over the coding, codebase inspection, and verification work.';
                  db.updateToolExecution(toolExec.id, {
                    stdout_stream: handoffOutput,
                    stderr_stream: '',
                    exit_code: 0,
                    status: 'success',
                    duration_ms: 1,
                  });
                  send({
                    type: 'TOOL_EVENT',
                    payload: {
                      session_id: thread!.id,
                      thread_id: thread!.id,
                      message_id: assistantMsg.id,
                      tool_execution_id: toolExec.id,
                      tool_name: toolName,
                      command: cmdFormatted,
                      arguments: toolArgs,
                      output: handoffOutput,
                      exit_code: 0,
                      duration_ms: 1,
                      status: 'success',
                    },
                  });
                  executedToolsThisStep.push({
                    id: toolExec.id,
                    toolName,
                    arguments: toolArgs,
                    output: handoffOutput,
                    hadError: false,
                  });
                  return;
                }

                if (emitSubagentEvents) {
                  send({
                    type: 'SUBAGENT_EVENT',
                    payload: {
                      id: subagentId,
                      thread_id: thread!.id,
                      message_id: assistantMsg.id,
                      role: slashInfo.subagentRole,
                      command: slashInfo.command || 'autonomous',
                      status: 'running',
                      step: totalStep,
                      maxSteps: MAX_TOOL_STEPS,
                      summary: `Step ${totalStep}: ${toolName}(${toolArgs.path || toolArgs.command || toolArgs.url || ''})`.slice(0, 90),
                      timestamp: Date.now(),
                    },
                  });
                }

                try {
                  const requestedSkillName =
                    toolName === 'read_skill' ? String(toolArgs?.name || '').trim().toLowerCase() : '';
                  const isDuplicateSkillRead =
                    Boolean(requestedSkillName) && skillsReadInTurn.has(requestedSkillName);
                  if (requestedSkillName && !isDuplicateSkillRead) {
                    skillsReadInTurn.add(requestedSkillName);
                  }

                  const execResult = isDuplicateSkillRead
                    ? {
                        stdout: `[Skill Already Loaded] "${String(toolArgs?.name || requestedSkillName)}" was already read earlier in this turn and remains in context. Do not re-read it — proceed with executing your next concrete file write, edit, or build step.`,
                        stderr: '',
                        exitCode: 0,
                        durationMs: 1,
                      }
                    : await tools.executeTool(toolName, toolArgs, {
                    abortSignal: abortController.signal,
                    threadId: thread!.id,
                    messageId: assistantMsg.id,
                    workspaceRoot: project.root_path,
                    projectHost: project.host_name || undefined,
                    onStdoutChunk: (chunk) => {
                      send({
                        type: 'TOOL_STREAM',
                        payload: {
                          thread_id: thread!.id,
                          message_id: assistantMsg.id,
                          tool_execution_id: toolExec.id,
                          stream: 'stdout',
                          chunk,
                        },
                      });
                    },
                    onStderrChunk: (chunk) => {
                      send({
                        type: 'TOOL_STREAM',
                        payload: {
                          thread_id: thread!.id,
                          message_id: assistantMsg.id,
                          tool_execution_id: toolExec.id,
                          stream: 'stderr',
                          chunk,
                        },
                      });
                    },
                    onFileCheckpointCreated: (checkpoint) => {
                      send({
                        type: 'CHECKPOINT_CREATED',
                        payload: { thread_id: thread!.id, checkpoint },
                      });
                    },
                    onScreenCaptured: (base64Image, windowTitle) => {
                      send({
                        type: 'VISION_CAPTURE',
                        payload: { base64DataUrl: base64Image, activeWindowTitle: windowTitle },
                      });
                    },
                  });

                  const finalStatus = execResult.exitCode === 0 ? 'success' : 'error';
                  const formattedOutput = formatToolExecutionOutput(
                    execResult.stdout,
                    execResult.stderr,
                    execResult.exitCode
                  );
                  db.updateToolExecution(toolExec.id, {
                    stdout_stream: execResult.stdout,
                    stderr_stream: execResult.stderr,
                    exit_code: execResult.exitCode,
                    status: finalStatus,
                    duration_ms: execResult.durationMs,
                  });

                  send({
                    type: 'TOOL_EVENT',
                    payload: {
                      session_id: thread!.id,
                      thread_id: thread!.id,
                      message_id: assistantMsg.id,
                      tool_execution_id: toolExec.id,
                      tool_name: toolName,
                      command: cmdFormatted,
                      arguments: toolArgs,
                      output: formattedOutput,
                      exit_code: execResult.exitCode,
                      duration_ms: execResult.durationMs,
                      status: finalStatus,
                    },
                  });

                  if (abortController.signal.aborted) return;
                  const repeatCheck = repeatTracker.recordAndCheck(toolName, toolArgs);
                  const modelFacingOutput = repeatCheck.advisory
                    ? `${formattedOutput}\n\n${repeatCheck.advisory}`
                    : formattedOutput;
                  executedToolsThisStep.push({
                    id: toolExec.id,
                    toolName,
                    arguments: toolArgs,
                    output: modelFacingOutput,
                    screenshotBase64: execResult.screenshotBase64,
                    hadError: finalStatus === 'error',
                  });

                  try {
                    const ppcCycle = await harness.recordToolOutcomeAndMaybeRunPPC({
                      workspaceRoot: project.root_path,
                      toolName,
                      command: cmdFormatted,
                      exitCode: execResult.exitCode,
                      stdout: execResult.stdout,
                      stderr: execResult.stderr,
                    });

                    if (ppcCycle) {
                      send({
                        type: 'HARNESS_PPC_COMPLETED',
                        payload: {
                          cycle: ppcCycle,
                          components: harness.listHarnessComponents(project.root_path),
                        },
                      });
                    }
                  } catch {
                    // Non-fatal PPC recording
                  }
                } catch (toolErr: any) {
                  const errStr = toolErr?.message || String(toolErr);
                  db.updateToolExecution(toolExec.id, {
                    stdout_stream: '',
                    stderr_stream: `Tool execution failed: ${errStr}`,
                    exit_code: 1,
                    status: 'error',
                    duration_ms: 0,
                  });
                  send({
                    type: 'TOOL_EVENT',
                    payload: {
                      session_id: thread!.id,
                      thread_id: thread!.id,
                      message_id: assistantMsg.id,
                      tool_execution_id: toolExec.id,
                      tool_name: toolName,
                      command: cmdFormatted,
                      arguments: toolArgs,
                      output: `Tool execution failed: ${errStr}\n[exit_code: 1]`,
                      exit_code: 1,
                      duration_ms: 0,
                      status: 'error',
                    },
                  });
                  executedToolsThisStep.push({
                    id: toolExec.id,
                    toolName,
                    arguments: toolArgs,
                    output: `Tool error: ${errStr}\n[exit_code: 1]`,
                    hadError: true,
                  });
                }
              },
        });

        if (!isFinalStep && Array.isArray(result.malformedToolCalls) && result.malformedToolCalls.length > 0) {
          for (const malformed of result.malformedToolCalls) {
            recordMalformedToolCall(malformed);
          }
        }

        if (abortController.signal.aborted) {
          break;
        }

        const rawStepText = deduplicateRepeatedSequences((result.content || '').trim());
        const stepText = isFinalStep ? stripLeakedToolCallXml(rawStepText) : rawStepText;

        if (executedToolsThisStep.length === 0) {
          if (!isFinalStep) {
            const autoCheck = detectPrematureStop(
              stepText,
              hasExecutedTools,
              autoContinueCount,
              MAX_AUTO_CONTINUES,
              promptStr,
              Array.from(usedToolsInTurn),
              { slashCommand: slashInfo.command, finishReason: result.finishReason }
            );
            if (autoCheck.shouldContinue) {
              autoContinueCount++;
              if (stepText) {
                collectedStepNotes.push(stepText);
              }
              db.resetStreamingMessageContent(assistantMsg.id, committedFinalContent);
              send({
                type: 'STEP_NOTE_COMMITTED',
                payload: {
                  session_id: thread.id,
                  thread_id: thread.id,
                  message_id: assistantMsg.id,
                  step,
                  note: stepText || 'Continuing multi-step execution...',
                  committed_content: committedFinalContent,
                  is_auto_continue: true,
                },
              });
              if (emitSubagentEvents) {
                send({
                  type: 'SUBAGENT_EVENT',
                  payload: {
                    id: subagentId,
                    thread_id: thread.id,
                    message_id: assistantMsg.id,
                    role: slashInfo.subagentRole,
                    command: slashInfo.command || 'autonomous',
                    status: 'running',
                    step: totalStep,
                    maxSteps: MAX_TOOL_STEPS,
                    summary: `Auto-continuing (#${autoContinueCount}): ${(stepText || 'proceeding to next action').slice(0, 75)}`,
                    timestamp: Date.now(),
                  },
                });
              }
              lastStepHadToolError = false;
              chatMessages.push({
                role: 'assistant',
                content: stepText || 'Proceeding to next action.',
              });
              chatMessages.push({
                role: 'user',
                content: autoCheck.continuationPrompt,
              });
              continue;
            }
          }

          if (isSeniorDevOrchestrator && seniorDevDelegatedToQwen4 && !abortController.signal.aborted) {
            const qwen4FinalReport = stepText;
            if (qwen4FinalReport) {
              collectedStepNotes.push(`[Qwen4 35B-A3B Coding Report]\n${qwen4FinalReport}`);
              db.resetStreamingMessageContent(assistantMsg.id, committedFinalContent);
              send({
                type: 'STEP_NOTE_COMMITTED',
                payload: {
                  session_id: thread.id,
                  thread_id: thread.id,
                  message_id: assistantMsg.id,
                  step,
                  note: qwen4FinalReport,
                  committed_content: committedFinalContent,
                  is_auto_continue: false,
                },
              });
            }

            send({
              type: 'ADAPTIVE_COT_STATE',
              payload: {
                threadId: thread.id,
                stepIndex: totalStep + 1,
                budget: 'off',
                reasoningEffort: 'none',
                reasoningBudgetTokens: 0,
                modeLabel: 'Senior Dev 14B (Ollama • Final Prose Review)',
                timestamp: Date.now(),
              },
            });
            emitPhase('synthesizing_final_prose', 'Handing back to Senior Dev 14B for final prose...');

            const recentBrainstorm = historyMessages
              .slice(0, -1)
              .slice(-4)
              .map((m) => {
                const txt =
                  typeof m.content === 'string'
                    ? m.content
                    : Array.isArray(m.content)
                      ? m.content.map((p: any) => p?.text || '').join(' ')
                      : '';
                return txt ? `${m.role === 'user' ? 'User' : 'Senior Dev'}: ${txt.slice(0, 600)}` : '';
              })
              .filter(Boolean)
              .join('\n');

            const phase3Messages: Array<{ role: string; content: string }> = [
              { role: 'system', content: SENIOR_DEV_MALE_FINAL_PROSE_PERSONA },
              ...(recentBrainstorm
                ? [{ role: 'user', content: `Prior discussion context:\n${recentBrainstorm}` }]
                : []),
              {
                role: 'user',
                content: [
                  `User request:\n${promptStr.slice(0, 1200)}`,
                  qwen4ToolSummaries.length > 0
                    ? `Verified tool executions performed by Qwen4 35B-A3B:\n${qwen4ToolSummaries.slice(-12).join('\n').slice(0, 3200)}`
                    : '',
                  `Qwen4 35B-A3B technical completion report:\n${(qwen4FinalReport || 'Completed requested inspection/changes.').slice(0, 5500)}`,
                  'Now write the final response directly to the user in your Cranky Senior Dev voice. Summarize only what was genuinely inspected, implemented, or verified above, highlight any production-bug guardrails, and skip tool calls.',
                ]
                  .filter(Boolean)
                  .join('\n\n'),
              },
            ];

            try {
              const phase3Result = await runInferenceStep({
                tier: 'senior_dev',
                thinkingBudget: 'off',
                stepIndex: totalStep + 1,
                messages: phase3Messages,
                tools: undefined,
                abortSignal: abortController.signal,
                onThoughtDelta: () => {},
                onTokenDelta: (delta, _tokenCount, measuredTokPerSec) => {
                  if (!delta) return;
                  cumulativeOutputTokens += Math.max(1, Math.ceil(delta.length / 4));
                  const liveTokPerSec =
                    measuredTokPerSec ||
                    tabby.getTelemetry().tokensPerSec ||
                    Number((cumulativeOutputTokens / Math.max(0.08, (Date.now() - turnStartMs) / 1000)).toFixed(1));
                  db.appendTokenDelta(assistantMsg.id, thread!.id, delta, cumulativeOutputTokens);
                  send({
                    type: 'TOKEN_STREAM',
                    payload: {
                      session_id: thread!.id,
                      thread_id: thread!.id,
                      message_id: assistantMsg.id,
                      chunk: delta,
                      output_tokens: cumulativeOutputTokens,
                      tokens_per_sec: liveTokPerSec,
                      is_finished: false,
                    },
                  });
                },
              });
              const final12bText =
                deduplicateRepeatedSequences((phase3Result.content || '').trim()) || qwen4FinalReport;
              committedFinalContent = committedFinalContent
                ? `${committedFinalContent}\n\n${final12bText}`
                : final12bText;
            } catch (phase3Err) {
              if (isAbortLikeError(phase3Err)) throw phase3Err;
              console.error('[PromptTurn] Senior Dev Phase 3 final prose failed, falling back to Qwen4 report:', phase3Err);
              committedFinalContent = committedFinalContent
                ? `${committedFinalContent}\n\n${qwen4FinalReport}`
                : qwen4FinalReport;
            }
            break;
          }

          committedFinalContent = committedFinalContent
            ? `${committedFinalContent}\n\n${stepText}`
            : stepText;
          break;
        }

        if (stepText || streamedTokensThisStep) {
          if (stepText) {
            collectedStepNotes.push(stepText);
          }
          db.resetStreamingMessageContent(assistantMsg.id, committedFinalContent);
          if (stepText) {
            send({
              type: 'STEP_NOTE_COMMITTED',
              payload: {
                session_id: thread.id,
                thread_id: thread.id,
                message_id: assistantMsg.id,
                step,
                note: stepText,
                committed_content: committedFinalContent,
                is_auto_continue: false,
              },
            });
          }
        }

        lastStepHadToolError = executedToolsThisStep.some((t) => Boolean(t.hadError));
        if (executedToolsThisStep.length > 0 && executedToolsThisStep.every((t) => Boolean(t.hadError))) {
          consecutiveErrorSteps++;
        } else {
          consecutiveErrorSteps = 0;
        }
        const currentSig = executedToolsThisStep
          .map((t) => `${t.toolName}:${t.rawArguments ?? JSON.stringify(t.arguments)}`)
          .join('|');
        if (currentSig && currentSig === lastToolSignature) {
          repeatedSignatureCount++;
        } else {
          lastToolSignature = currentSig;
          repeatedSignatureCount = 1;
        }

        db.updateThread(thread.id, { status: 'thinking' });

        const toolCallsArray = executedToolsThisStep.map((t) => ({
          id: t.id,
          type: 'function',
          function: {
            name: t.toolName,
            arguments: t.rawArguments ?? JSON.stringify(t.arguments),
          },
        }));

        chatMessages.push({
          role: 'assistant',
          content: result.content || '',
          tool_calls: toolCallsArray,
        });

        // Push all role: 'tool' messages contiguously FIRST
        for (const t of executedToolsThisStep) {
          chatMessages.push({
            role: 'tool',
            tool_call_id: t.id,
            name: t.toolName,
            content: t.output,
          });
          if (isSeniorDevOrchestrator && t.toolName !== 'handoff_to_qwen4') {
            qwen4ToolSummaries.push(
              `- ${t.toolName}(${JSON.stringify(t.arguments).slice(0, 120)}): ${t.output.slice(0, 260).replace(/\s+/g, ' ')}`
            );
          }
        }

        if (isSeniorDevOrchestrator && seniorDevDelegatedToQwen4) {
          qwen4CodingStepCount++;
        }

        if (isSeniorDevOrchestrator && !seniorDevDelegatedToQwen4 && executedToolsThisStep.length > 0) {
          seniorDevDelegatedToQwen4 = true;
          if (
            chatMessages.length > 0 &&
            chatMessages[0].role === 'system' &&
            typeof chatMessages[0].content === 'string'
          ) {
            const endIdx = chatMessages[0].content.indexOf(SENIOR_DEV_PERSONA_END_MARKER);
            if (endIdx >= 0) {
              chatMessages[0].content = chatMessages[0].content
                .slice(endIdx + SENIOR_DEV_PERSONA_END_MARKER.length)
                .trimStart();
            }
          }
          chatMessages.push({
            role: 'user',
            content:
              '[ORCHESTRATOR HANDOFF -> QWEN4 35B-A3B CODER]: You are now Qwen4 35B-A3B executing the real codebase inspection, implementation, and build/test verification requested by the Lead Senior Dev (14B). Be thorough and surgical: read real files before editing, avoid production bugs, run build/test verification if code changed, and when done output a crisp, factual technical report of exact files read/changed and verified outputs so the Senior Dev (14B) can write the final review prose.',
          });
        }

        // Only push screenshot role: 'user' messages AFTER all role: 'tool' messages
        for (const t of executedToolsThisStep) {
          if (t.screenshotBase64) {
            chatMessages.push({
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: `[Visual Capture from ${t.toolName}]: Screen captured successfully. Here is the screenshot:`,
                },
                {
                  type: 'image_url',
                  image_url: { url: t.screenshotBase64 },
                },
              ],
            });
          }
        }

        // Stuck-loop detection evaluated on EVERY step
        if (consecutiveErrorSteps >= 4 || repeatedSignatureCount >= 4) {
          hitStuckLoop = true;
          break;
        }
        if (consecutiveErrorSteps >= 2 || repeatedSignatureCount >= 2) {
          chatMessages.push({
            role: 'user',
            content:
              `[System Recovery Hint]: The last ${Math.max(consecutiveErrorSteps, repeatedSignatureCount)} tool attempts repeated the same call or failed with errors. Do NOT repeat the exact same failing call; inspect the error output and adjust your arguments or strategy.`,
          });
        }

        // Anti-overthinking edit-commitment nudge across all budgets + pure-inspection window cap
        const allReadOnlyThisStep =
          executedToolsThisStep.length > 0 &&
          executedToolsThisStep.every((t) => isReadOnlyToolCall(t.toolName, t.arguments));
        if (allReadOnlyThisStep) {
          consecutiveReadOnlySteps++;
        } else {
          consecutiveReadOnlySteps = 0;
          if (executedToolsThisStep.length > 0) {
            mutatingToolCallsInWindow += executedToolsThisStep.filter(
              (t) => !isReadOnlyToolCall(t.toolName, t.arguments)
            ).length;
          }
        }
        if (
          isEditIntentPrompt &&
          consecutiveReadOnlySteps >= 5 &&
          consecutiveReadOnlySteps % 5 === 0
        ) {
          const escalated =
            consecutiveReadOnlySteps >= 10
              ? `[Anti-Overthink ESCALATION]: You have executed ${consecutiveReadOnlySteps} consecutive read-only inspection steps without editing or building. Immediately write/edit code or run a build/test command now, or summarize what is blocked — further pure read-only spinning will halt the turn.`
              : `[Anti-Overthink Directive]: You have executed ${consecutiveReadOnlySteps} consecutive read-only inspection steps. Stop over-analyzing and commit your first surgical edit (edit_file, apply_diff, or write_file) or run a concrete build/test verification now.`;
          chatMessages.push({
            role: 'user',
            content: escalated,
          });
        }

        if (!abortController.signal.aborted && step >= MAX_TOOL_STEPS) {
          if (!isLastWindow && (!isEditIntentPrompt || mutatingToolCallsInWindow > 0)) {
            stepWindowCount++;
            mutatingToolCallsInWindow = 0;
            const windowCompact = autoCompactMessages(chatMessages, compactThreshold, 6, {
              forceCompact: true,
              pruneBudgetChars: compactThreshold,
            });
            if (windowCompact.didCompact) {
              chatMessages.splice(0, chatMessages.length, ...windowCompact.messages);
              send({
                type: 'CONTEXT_COMPACTED',
                payload: {
                  threadId: thread!.id,
                  previousTokens: windowCompact.previousTokens,
                  compactedTokens: windowCompact.compactedTokens,
                  compactedTurnCount: windowCompact.compactedTurnCount,
                  summary: windowCompact.summary,
                  timestamp: Date.now(),
                },
              });
            }
            chatMessages.push({
              role: 'user',
              content:
                `[System Auto-Continue • Context Compacted (Window ${stepWindowCount + 1}/${MAX_STEP_WINDOWS})]: ` +
                `Earlier tool outputs were distilled to keep inference fast. Continue executing the remaining steps to complete the user's request.`,
            });
            emitPhase(
              'thinking',
              `Compacted context — continuing automatically (Window ${stepWindowCount + 1}/${MAX_STEP_WINDOWS})...`
            );
            step = 0;
            continue;
          } else {
            hitWindowCap = true;
          }
        }
      }

      if (!abortController.signal.aborted && (hitStuckLoop || (hitWindowCap && hasExecutedTools))) {
        const limitNotice = hitStuckLoop
          ? `\n\n---\n*Paused because the last few tool calls kept repeating or failing. Let me know how you'd like me to proceed or adjust the approach.*`
          : `\n\n---\n*Paused after ${MAX_STEP_WINDOWS} compacted ${MAX_TOOL_STEPS}-step windows (${MAX_STEP_WINDOWS * MAX_TOOL_STEPS} total steps). Send a follow-up message or use \`/goal\` to keep going.*`;
        const cleanBase = committedFinalContent.trim();
        const finalText = cleanBase ? `${cleanBase}${limitNotice}` : limitNotice.trim();
        committedFinalContent = finalText;
        db.resetStreamingMessageContent(assistantMsg.id, finalText);
        send({
          type: 'STEP_NOTE_COMMITTED',
          payload: {
            session_id: thread.id,
            thread_id: thread.id,
            message_id: assistantMsg.id,
            step: totalStep,
            note: limitNotice.trim(),
            committed_content: finalText,
            is_auto_continue: false,
          },
        });
      }

      if (abortController.signal.aborted) {
        turnOutcome = 'aborted';
        db.finalizeRunningToolExecutions(assistantMsg.id);
        db.finalizeStreamingMessage(assistantMsg.id);
        db.updateThread(thread.id, { status: 'idle' });
        emitPhase('aborted', 'Stopped');
        send({
          type: 'TURN_ABORTED',
          payload: { thread_id: thread.id, session_id: thread.id, turn_id: assistantMsg.id, message_id: assistantMsg.id },
        });
        send({
          type: 'TOKEN_STREAM',
          payload: {
            session_id: thread.id,
            thread_id: thread.id,
            message_id: assistantMsg.id,
            chunk: '',
            output_tokens: cumulativeOutputTokens,
            is_finished: true,
          },
        });
        return;
      }

      if (slashInfo.command === '/plan' && committedFinalContent.trim().length > 40) {
        send({
          type: 'ARTIFACT_SYNC',
          payload: {
            session_id: thread.id,
            artifact_name: 'plan.md',
            content: committedFinalContent,
            version: Date.now(),
          },
        });
      }

      if (!committedFinalContent.trim()) {
        if (hasExecutedTools && !abortController.signal.aborted) {
          emitPhase('synthesizing_final_prose', 'Synthesizing final response...');
          try {
            const rawSynthMessages = [
              ...chatMessages,
              {
                role: 'user',
                content:
                  'Please summarize the results and provide your complete, clear final answer for the user based on the tool outputs above. Do not call any tools.',
              },
            ];
            const compactedSynth = autoCompactMessages(rawSynthMessages, compactThreshold, 6);
            const synthResult = await runInferenceStep({
              tier: params.tier,
              thinkingBudget: effectiveThinkingBudget,
              stepIndex: totalStep + 1,
              messages: compactedSynth.messages,
              tools: undefined,
              abortSignal: abortController.signal,
              onThoughtDelta: () => {},
              onTokenDelta: (delta) => {
                if (!delta) return;
                cumulativeOutputTokens += Math.max(1, Math.ceil(delta.length / 4));
                db.appendTokenDelta(assistantMsg.id, thread!.id, delta, cumulativeOutputTokens);
                send({
                  type: 'TOKEN_STREAM',
                  payload: {
                    session_id: thread!.id,
                    thread_id: thread!.id,
                    message_id: assistantMsg.id,
                    chunk: delta,
                    output_tokens: cumulativeOutputTokens,
                    tokens_per_sec: tabby.getTelemetry().tokensPerSec,
                    is_finished: false,
                  },
                });
              },
            });
            const synthClean = stripLeakedToolCallXml(
              deduplicateRepeatedSequences((synthResult.content || '').trim())
            );
            if (synthClean) {
              committedFinalContent = synthClean;
            }
          } catch (synthErr) {
            if (!isAbortLikeError(synthErr)) {
              console.error('[PromptTurn] Final synthesis step failed:', synthErr);
            }
          }
        }

        if (!committedFinalContent.trim()) {
          const substantialNote = [...collectedStepNotes].reverse().find((n) => n.trim().length >= 40);
          let fallbackText = substantialNote || '';
          if (!fallbackText && collectedStepNotes.length > 0) {
            fallbackText = collectedStepNotes[collectedStepNotes.length - 1];
          }
          committedFinalContent =
            fallbackText ||
            `Completed all actions across ${totalStep} autonomous step${totalStep === 1 ? '' : 's'}.`;
          cumulativeOutputTokens += Math.max(1, Math.ceil(committedFinalContent.length / 4));
          db.resetStreamingMessageContent(assistantMsg.id, committedFinalContent);
          send({
            type: 'TOKEN_STREAM',
            payload: {
              session_id: thread.id,
              thread_id: thread.id,
              message_id: assistantMsg.id,
              chunk: committedFinalContent,
              output_tokens: cumulativeOutputTokens,
              tokens_per_sec: tabby.getTelemetry().tokensPerSec,
              is_finished: false,
            },
          });
        }
      }

      db.resetStreamingMessageContent(assistantMsg.id, committedFinalContent);
      db.finalizeRunningToolExecutions(assistantMsg.id);
      db.finalizeStreamingMessage(assistantMsg.id);
      const updatedThread = db.updateThread(thread.id, { status: 'idle' });

      phaseEmitter.setThinkingFinished(true);
      send({
        type: 'THOUGHT_STREAM',
        payload: {
          session_id: thread.id,
          thread_id: thread.id,
          message_id: assistantMsg.id,
          chunk: '',
          elapsed_ms: lastThinkingMs,
          token_count: cumulativeThinkingTokens,
          is_finished: true,
        },
      });

      send({
        type: 'TOKEN_STREAM',
        payload: {
          session_id: thread.id,
          thread_id: thread.id,
          message_id: assistantMsg.id,
          chunk: '',
          output_tokens: cumulativeOutputTokens,
          tokens_per_sec: tabby.getTelemetry().tokensPerSec,
          is_finished: true,
        },
      });

      const afterWsSnapshot = captureWorkspaceSnapshot(project.root_path);
      const workspaceChanges = computeWorkspaceTurnDiff(beforeWsSnapshot, afterWsSnapshot);
      if (workspaceChanges.files.length > 0) {
        send({
          type: 'TURN_WORKSPACE_CHANGES',
          payload: {
            thread_id: thread.id,
            message_id: assistantMsg.id,
            ...workspaceChanges,
          },
        });
      }

      const endTelemetry = tabby.getTelemetry();
      db.updateMessageMeta(assistantMsg.id, {
        model_name: resolvedModelDisplayName,
        tokens_per_sec: endTelemetry.lastGenTokPerSec || endTelemetry.tokensPerSec || 0,
        output_tokens: cumulativeOutputTokens,
      });
      emitPhase('completed', 'Completed');
      send({
        type: 'TURN_COMPLETED',
        payload: {
          threadId: thread.id,
          turn_id: assistantMsg.id,
          messageId: assistantMsg.id,
          message_id: assistantMsg.id,
          final_content: committedFinalContent,
          active_model: resolvedModelDisplayName,
          brain_provider: brainProviderCfg.provider,
          thread: updatedThread,
          workspace_changes: workspaceChanges.files.length > 0 ? workspaceChanges : undefined,
          telemetry: endTelemetry,
        },
      });
    } catch (err: any) {
      if (abortController.signal.aborted || isAbortLikeError(err)) {
        turnOutcome = 'aborted';
        db.finalizeRunningToolExecutions(assistantMsg.id);
        db.finalizeStreamingMessage(assistantMsg.id);
        db.updateThread(thread.id, { status: 'idle' });
        emitPhase('aborted', 'Stopped');
        send({
          type: 'TURN_ABORTED',
          payload: { thread_id: thread.id, session_id: thread.id, turn_id: assistantMsg.id, message_id: assistantMsg.id },
        });
        send({
          type: 'TOKEN_STREAM',
          payload: {
            session_id: thread.id,
            thread_id: thread.id,
            message_id: assistantMsg.id,
            chunk: '',
            output_tokens: 0,
            is_finished: true,
          },
        });
        return;
      }

      turnOutcome = 'error';
      turnErrorMsg = err?.message || String(err);
      db.finalizeRunningToolExecutions(assistantMsg.id);
      db.finalizeStreamingMessage(assistantMsg.id);
      db.updateThread(thread.id, { status: 'error' });
      emitPhase('error', 'Error', { error: turnErrorMsg });
      send({
        type: 'TURN_ERROR',
        payload: {
          threadId: thread.id,
          turn_id: assistantMsg.id,
          messageId: assistantMsg.id,
          error: turnErrorMsg,
        },
      });
    } finally {
      if (emitSubagentEvents) {
        send({
          type: 'SUBAGENT_EVENT',
          payload: {
            id: subagentId,
            role: slashInfo.subagentRole,
            command: slashInfo.command || 'autonomous',
            status: turnOutcome === 'error' ? 'error' : 'completed',
            step: turnStep,
            maxSteps: slashInfo.maxToolSteps,
            summary:
              turnOutcome === 'error'
                ? `Failed: ${turnErrorMsg.slice(0, 120)}`
                : turnOutcome === 'aborted'
                  ? `Stopped at step ${turnStep}`
                  : `Completed in ${turnStep} step${turnStep === 1 ? '' : 's'}`,
            timestamp: Date.now(),
          },
        });
      }
      if (activeAbortControllers.get(thread.id) === abortController) {
        activeAbortControllers.delete(thread.id);
      }
      if (activeTurns?.get(thread.id)?.turn_id === assistantMsg.id) {
        activeTurns.delete(thread.id);
      }
    }
  };
}
