/**
 * Static model-tier and thinking-budget configuration for LocalGravity's local
 * TabbyAPI stack, plus the telemetry/status shape surfaced by TabbyEngine.
 *
 * Kept free of runtime logic so it can be imported by the engine, the HTTP/WS
 * routes, and host-telemetry utilities without pulling in the engine class.
 */

import { ModelTier, ThinkingBudget } from '../db/database.js';

export interface TierModelSpec {
  tier: ModelTier;
  displayName: string;
  shortLabel: string;
  modelName: string;
  fallbackFolderNames: string[];
  bpw: string;
  maxSeqLen: number;
  cacheMode: 'Q4';
  autosplitReserve: [number];
  visionOffload: boolean;
  draftMode: 'ngram';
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
  lastLatencyMs?: number;
  kvBudgetTokens?: number;
  cacheMode: 'Q4';
  autosplitReserveMb: number;
  draftMode: 'ngram';
  hybridDraftTokens: number;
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
    displayName: 'Orchestrator - Qwen 3.6 35B MoE - Swift 1.5',
    shortLabel: 'Orch: Qwen 3.6 35B → Swift 1.5',
    modelName: 'orchestrator-qwen36-35b-swift-1.5',
    fallbackFolderNames: ['qwen36-UD-Q4_K_XL', 'Swift-1.5', 'Swift-1.5-Qwen3.8-Flash-Next-GSQ-RCO-IQ2_XS'],
    bpw: 'IQ2_XS Plan → UD-Q4_K_XL Execute',
    maxSeqLen: 65536,
    cacheMode: 'Q4',
    autosplitReserve: [256],
    visionOffload: true,
    draftMode: 'ngram',
    hybridDraftTokens: 4,
    estimatedVramGb: 14.8,
  },
  medium: {
    tier: 'medium',
    displayName: 'Orchestrator - Swift 1.5',
    shortLabel: 'Orch: Swift 1.5',
    modelName: 'orchestrator-swift-1.5',
    fallbackFolderNames: [
      'Swift-1.5',
      'Swift-1.5-Qwen3.8-Flash-Next-GSQ-RCO-IQ2_XS',
      'Qwen3.8-Flash-Next-IQ3_S',
      'Qwen3.8-Flash-Next-IQ3_XXS',
    ],
    bpw: 'IQ2_XS Think-Once → Fast Execute',
    maxSeqLen: 65536,
    cacheMode: 'Q4',
    autosplitReserve: [256],
    visionOffload: true,
    draftMode: 'ngram',
    hybridDraftTokens: 4,
    estimatedVramGb: 14.8,
  },
  high: {
    tier: 'high',
    displayName: 'Swift 1.5 Flash-Next',
    shortLabel: 'Swift 1.5',
    modelName: 'swift-1.5-iq2_xs',
    fallbackFolderNames: [
      'Swift-1.5',
      'Swift-1.5-Qwen3.8-Flash-Next-GSQ-RCO-IQ2_XS',
      'Qwen3.8-Flash-Next-IQ3_S',
      'Qwen3.8-Flash-Next-IQ3_XXS',
      'Qwen3.8-Flash-Next',
    ],
    bpw: 'IQ2_XS (Sparse MoE + Vision)',
    maxSeqLen: 65536,
    cacheMode: 'Q4',
    autosplitReserve: [256],
    visionOffload: true,
    draftMode: 'ngram',
    hybridDraftTokens: 4,
    estimatedVramGb: 14.8,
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
    draftMode: 'ngram',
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
    draftMode: 'ngram',
    hybridDraftTokens: 4,
    estimatedVramGb: 10.5,
  },
};

export function isStrataOrchestratorTier(tier?: ModelTier): boolean {
  return tier === 'medium' || tier === 'low' || tier === 'inkling_orch';
}

export function isStrataTier(tier?: ModelTier): boolean {
  return tier === 'high' || tier === 'inkling' || isStrataOrchestratorTier(tier);
}

export function getStrataProfileForTier(tier?: ModelTier): 'swift-1.5-iq2_xs' | 'qwen36-ud-q4_k_xl' | 'inkling-2-mini-sq-10' {
  if (tier === 'inkling' || tier === 'inkling_orch') return 'inkling-2-mini-sq-10';
  return 'swift-1.5-iq2_xs';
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
