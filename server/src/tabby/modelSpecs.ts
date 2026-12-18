/**
 * Static model-tier and thinking-budget configuration for LocalGravity's local
 * TabbyAPI stack, plus the telemetry/status shape surfaced by TabbyEngine.
 *
 * Kept free of runtime logic so it can be imported by the engine, the HTTP/WS
 * routes, and host-telemetry utilities without pulling in the engine class.
 */

import { ModelTier, ThinkingBudget } from '../db/database.js';

export type KvCacheMode = 'int8' | 'Q4' | 'fp16';
export type DraftMode = 'mtp' | 'dspark' | 'ngram' | 'off';

export interface TierModelSpec {
  tier: ModelTier;
  displayName: string;
  shortLabel: string;
  modelName: string;
  fallbackFolderNames: string[];
  bpw: string;
  maxSeqLen: number;
  cacheMode: KvCacheMode;
  autosplitReserve: [number];
  visionOffload: boolean;
  draftMode: DraftMode;
  hybridDraftTokens: number;
  estimatedVramGb: number;
}

export interface SysRamWarmStatus {
  tier: ModelTier;
  modelName: string;
  state: 'cold' | 'warming' | 'warm' | 'vram_active';
  bytesWarmed: number;
  totalBytes: number;
  filesCount: number;
  throughputMBps: number;
  lastWarmedAt: string | null;
}

export interface TabbyEngineTelemetry {
  connected: boolean;
  tabbyUrl: string;
  activeTier: ModelTier;
  activeModel: string;
  activeProfile?: string;
  swapStatus: 'idle' | 'swapping' | 'ready' | 'generating' | 'error';
  lastSwapDurationMs: number;
  tokensPerSec: number;
  lastGenTokPerSec?: number;
  lastPromptEvalTokPerSec?: number;
  lastPromptTokens?: number;
  lastCompletionTokens?: number;
  lastCacheTokens?: number;
  lastLatencyMs?: number;
  kvBudgetTokens?: number;
  cacheMode: KvCacheMode;
  autosplitReserveMb: number;
  draftMode: DraftMode;
  hybridDraftTokens: number;
  engineType?: 'strata' | 'basalt' | 'llama-server' | 'external';
  loopEnabled?: boolean;
  sysramCache: Record<ModelTier, SysRamWarmStatus>;
}

export const REASONING_BUDGET_TOKEN_CAPS: Record<ThinkingBudget, number> = {
  off: 0,
  fast: 2048,
  low: 2048,
  medium: 4096,
  deep: 8192,
  high: 8192,
  xhigh: 16384,
};

export function resolveReasoningTokenCap(budget: ThinkingBudget): number {
  return REASONING_BUDGET_TOKEN_CAPS[budget] ?? 2048;
}

export const TIER_SPECS: Record<ModelTier, TierModelSpec> = {
  low: {
    tier: 'low',
    displayName: 'Orchestrator - Qwen4 35B-A3B Unbound v1.4',
    shortLabel: 'Orch: Qwen4 Unbound v1.4',
    modelName: 'orchestrator-qwen4-35b-a3b',
    fallbackFolderNames: ['Qwen4-35B-A3B'],
    bpw: 'Unbound v1.4 Compact Strata + PLE-Q8 + MTP (Think-Once)',
    maxSeqLen: 131072,
    cacheMode: 'int8',
    autosplitReserve: [256],
    visionOffload: true,
    draftMode: 'mtp',
    hybridDraftTokens: 2,
    estimatedVramGb: 12.8,
  },
  medium: {
    tier: 'medium',
    displayName: 'Orchestrator - Qwen4 35B-A3B Unbound v1.4',
    shortLabel: 'Orch: Qwen4 Unbound v1.4',
    modelName: 'orchestrator-qwen4-35b-a3b',
    fallbackFolderNames: ['Qwen4-35B-A3B'],
    bpw: 'Unbound v1.4 Compact Think-Once → Fast Execute',
    maxSeqLen: 131072,
    cacheMode: 'int8',
    autosplitReserve: [256],
    visionOffload: true,
    draftMode: 'mtp',
    hybridDraftTokens: 2,
    estimatedVramGb: 12.8,
  },
  high: {
    tier: 'high',
    displayName: 'Qwen4 35B-A3B Unbound v1.4',
    shortLabel: 'Qwen4 Unbound v1.4',
    modelName: 'qwen4-35b-a3b',
    fallbackFolderNames: ['Qwen4-35B-A3B'],
    bpw: 'Unbound v1.4 Compact Strata + PLE-Q8 + MTP + Vision',
    maxSeqLen: 131072,
    cacheMode: 'int8',
    autosplitReserve: [256],
    visionOffload: true,
    draftMode: 'mtp',
    hybridDraftTokens: 2,
    estimatedVramGb: 12.8,
  },
  inkling: {
    tier: 'inkling',
    displayName: 'Inkling 2 Mini',
    shortLabel: 'Inkling 2 Mini',
    modelName: 'inkling-2-mini-sq-10',
    fallbackFolderNames: [
      'inkling-2-mini',
      'Inkling-2-Mini',
      'Inkling-2-Mini-SQ-10',
      'inkling-2-mini-sq-10',
    ],
    bpw: 'SQ-10 (100% VRAM + DSpark + Vision)',
    maxSeqLen: 65536,
    cacheMode: 'Q4',
    autosplitReserve: [256],
    visionOffload: true,
    draftMode: 'dspark',
    hybridDraftTokens: 4,
    estimatedVramGb: 10.5,
  },
  inkling_orch: {
    tier: 'inkling_orch',
    displayName: 'Orchestrator - Inkling 2 Mini',
    shortLabel: 'Orch: Inkling 2 Mini',
    modelName: 'orchestrator-inkling-2-mini',
    fallbackFolderNames: [
      'inkling-2-mini',
      'Inkling-2-Mini',
      'Inkling-2-Mini-SQ-10',
      'inkling-2-mini-sq-10',
    ],
    bpw: 'SQ-10 Think-Fast → Execute-Fast',
    maxSeqLen: 65536,
    cacheMode: 'Q4',
    autosplitReserve: [256],
    visionOffload: true,
    draftMode: 'dspark',
    hybridDraftTokens: 4,
    estimatedVramGb: 10.5,
  },
  senior_dev: {
    tier: 'senior_dev',
    displayName: 'Orchestrator - Senior Dev 14B → Qwen4',
    shortLabel: 'Senior Dev 14B → Qwen4',
    modelName: 'senior-dev-14b-qwen4',
    fallbackFolderNames: [],
    bpw: 'Qwen 2.5 14B (Chat/Plan/Prose) → Qwen4 35B-A3B (Code)',
    maxSeqLen: 24576,
    cacheMode: 'int8',
    autosplitReserve: [256],
    visionOffload: false,
    draftMode: 'off',
    hybridDraftTokens: 0,
    estimatedVramGb: 10.8,
  },
};

export function isOllamaChatTier(tier?: ModelTier): boolean {
  return tier === 'senior_dev';
}

export function isSeniorDevOrchestratorTier(tier?: ModelTier): boolean {
  return tier === 'senior_dev';
}

export function getOllamaModelForTier(_tier?: ModelTier): string {
  return 'qwen2.5:14b';
}

export function isStrataOrchestratorTier(tier?: ModelTier): boolean {
  return tier === 'medium' || tier === 'low' || tier === 'inkling_orch';
}

export function isStrataTier(tier?: ModelTier): boolean {
  return tier === 'high' || tier === 'inkling' || isStrataOrchestratorTier(tier);
}

export function getStrataProfileForTier(tier?: ModelTier): 'qwen4-35b-a3b' | 'swift-1.5-iq2_xs' | 'qwen36-ud-q4_k_xl' | 'inkling-2-mini-sq-10' {
  if (tier === 'inkling' || tier === 'inkling_orch') return 'inkling-2-mini-sq-10';
  return 'qwen4-35b-a3b';
}

export const THINKING_BUDGET_SPECS: Record<
  ThinkingBudget,
  {
    budget: ThinkingBudget;
    maxThinkingTokens: number;
    followUpStepMaxThinkingTokens: number;
    prefillClosedThink: boolean;
    systemDirective: string;
  }
> = {
  off: {
    budget: 'off',
    maxThinkingTokens: 0,
    followUpStepMaxThinkingTokens: 256,
    prefillClosedThink: true,
    systemDirective:
      'THINKING BUDGET: OFF (0 tokens). Execute requested tools or respond directly with zero deliberation.',
  },
  fast: {
    budget: 'fast',
    maxThinkingTokens: 1024,
    followUpStepMaxThinkingTokens: 640,
    prefillClosedThink: true,
    systemDirective:
      'THINKING BUDGET: FAST. Reason concisely to select tools accurately, then execute immediately.',
  },
  deep: {
    budget: 'deep',
    maxThinkingTokens: 2560,
    followUpStepMaxThinkingTokens: 1024,
    prefillClosedThink: false,
    systemDirective:
      'THINKING BUDGET: DEEP (Goal-Directed Action). Plan concisely (under 20 lines): determine objective, select exact tools/files, then IMMEDIATELY execute. Never output speculative prose or monologue in place of executing real tool calls.',
  },
  low: {
    budget: 'low',
    maxThinkingTokens: 512,
    followUpStepMaxThinkingTokens: 512,
    prefillClosedThink: true,
    systemDirective:
      'THINKING LEVEL: LOW. Reason briefly to select tools accurately, then execute immediately.',
  },
  medium: {
    budget: 'medium',
    maxThinkingTokens: 1024,
    followUpStepMaxThinkingTokens: 640,
    prefillClosedThink: true,
    systemDirective:
      'THINKING LEVEL: MEDIUM. Reason concisely to select tools accurately, then execute immediately.',
  },
  high: {
    budget: 'high',
    maxThinkingTokens: 2560,
    followUpStepMaxThinkingTokens: 1024,
    prefillClosedThink: false,
    systemDirective:
      'THINKING LEVEL: HIGH. Plan concisely: determine objective, select exact tools/files, then IMMEDIATELY execute.',
  },
  xhigh: {
    budget: 'xhigh',
    maxThinkingTokens: 4096,
    followUpStepMaxThinkingTokens: 1536,
    prefillClosedThink: false,
    systemDirective:
      'THINKING LEVEL: EXTRA HIGH. Perform thorough verification and multi-step reasoning, then execute accurately.',
  },
};
