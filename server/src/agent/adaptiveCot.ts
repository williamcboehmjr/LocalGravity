import type { ModelTier, ThinkingBudget } from '../db/database.js';
import type { StrataProfileId } from '../tabby/llamaSidecar.js';

export interface AdaptiveThinkingConfig {
  budget: ThinkingBudget;
  stepIndex: number;
  enableThinking: boolean;
  reasoningEffort: 'none' | 'low' | 'medium' | 'high' | 'xhigh';
  reasoningBudgetTokens: number;
  maxThinkingTokens: number;
  prefillClosedThink: boolean;
  modeLabel: string;
}

export interface OrchestratorStepConfig {
  tier: ModelTier;
  stepIndex: number;
  hadToolError: boolean;
  enableThinking: boolean;
  reasoningEffort: 'none' | 'low' | 'medium' | 'high';
  reasoningBudgetTokens: number;
  prefillClosedThink: boolean;
  targetStrataProfile: StrataProfileId;
  executionDirective: string;
  modeLabel: string;
}

/**
 * Computes per-step config for Strata Orchestrator tiers:
 * - 'medium' (Orchestrator - Swift 1.5): Think-Once (Step 1) + Execute-Fast w/ Thinking OFF (Step 2+),
 *   re-enabling Thinking if the prior step encountered a tool error.
 * - 'low' (Orchestrator - Qwen 3.6 35B MoE - Swift 1.5): Plans & recovers from errors on Swift 1.5
 *   with Thinking ON, then hands fast buildout/edits (Step 2+) to Qwen 3.6 35B-A3B with Thinking OFF.
 */
export function computeOrchestratorStepConfig(
  tier: ModelTier,
  stepIndex = 1,
  hadToolError = false
): OrchestratorStepConfig {
  const step = Math.max(1, Math.floor(stepIndex));
  const isDualModel = tier === 'low';
  const isInklingOrch = tier === 'inkling_orch';

  if (isInklingOrch) {
    if (step === 1) {
      return {
        tier,
        stepIndex: step,
        hadToolError: false,
        enableThinking: true,
        reasoningEffort: 'medium',
        reasoningBudgetTokens: 1024,
        prefillClosedThink: false,
        targetStrataProfile: 'inkling-2-mini-sq-10',
        executionDirective:
          '[STRATA ORCHESTRATOR — INKLING 2 MINI THINK FAST]: Think briefly (1-2 short paragraphs max) to identify exact target files/tools, then IMMEDIATELY invoke the first tool(s).',
        modeLabel: 'Orchestrator Plan (Inkling 2 Mini • Think Fast • Step 1)',
      };
    }

    if (hadToolError) {
      return {
        tier,
        stepIndex: step,
        hadToolError: true,
        enableThinking: true,
        reasoningEffort: 'medium',
        reasoningBudgetTokens: 1024,
        prefillClosedThink: false,
        targetStrataProfile: 'inkling-2-mini-sq-10',
        executionDirective:
          '[STRATA ORCHESTRATOR — INKLING ERROR RECOVERY]: Previous tool execution reported an error. Diagnose the failure concisely and issue corrective surgical edits or checks.',
        modeLabel: `Orchestrator Error Recovery (Inkling 2 Mini • Think Fast • Step ${step})`,
      };
    }

    return {
      tier,
      stepIndex: step,
      hadToolError: false,
      enableThinking: false,
      reasoningEffort: 'none',
      reasoningBudgetTokens: 0,
      prefillClosedThink: true,
      targetStrataProfile: 'inkling-2-mini-sq-10',
      executionDirective:
        '[STRATA FAST EXECUTOR — INKLING 2 MINI • THINKING OFF]: Execute boilerplate edits, reads, and tool calls immediately with zero deliberation. Prefer surgical edit_file / apply_diff patches.',
      modeLabel: `Fast Builder Execute (Inkling 2 Mini • Thinking OFF • Step ${step})`,
    };
  }

  if (step === 1) {
    return {
      tier,
      stepIndex: step,
      hadToolError: false,
      enableThinking: true,
      reasoningEffort: 'high',
      reasoningBudgetTokens: 2560,
      prefillClosedThink: false,
      targetStrataProfile: 'qwen4-35b-a3b',
      executionDirective:
        '[STRATA ORCHESTRATOR — PLAN STEP]: Think concisely once to map out target files, symbols, edge cases, and verification steps, then IMMEDIATELY invoke the first tool(s).',
      modeLabel: isDualModel
        ? 'Orchestrator Plan (Qwen4 35B-A3B • Thinking ON • Step 1)'
        : 'Orchestrator Plan (Qwen4 35B-A3B • Thinking ON • Step 1)',
    };
  }

  if (hadToolError) {
    return {
      tier,
      stepIndex: step,
      hadToolError: true,
      enableThinking: true,
      reasoningEffort: 'medium',
      reasoningBudgetTokens: 1024,
      prefillClosedThink: false,
      targetStrataProfile: 'qwen4-35b-a3b',
      executionDirective:
        '[STRATA ORCHESTRATOR — ERROR RECOVERY]: Previous tool execution reported an error. Diagnose the failure concisely and issue corrective surgical edits or checks.',
      modeLabel: `Orchestrator Error Recovery (Qwen4 35B-A3B • Thinking ON • Step ${step})`,
    };
  }

  if (isDualModel) {
    return {
      tier,
      stepIndex: step,
      hadToolError: false,
      enableThinking: false,
      reasoningEffort: 'none',
      reasoningBudgetTokens: 0,
      prefillClosedThink: true,
      targetStrataProfile: 'qwen4-35b-a3b',
      executionDirective:
        '[STRATA FAST BUILDER — QWEN4 35B-A3B • THINKING OFF]: Execute the plan rapidly. Emit tool calls directly with zero deliberation. Prefer surgical edit_file / apply_diff patches over rewriting whole files.',
      modeLabel: `Fast Builder Execute (Qwen4 35B-A3B • Thinking OFF • Step ${step})`,
    };
  }

  return {
    tier,
    stepIndex: step,
    hadToolError: false,
    enableThinking: false,
    reasoningEffort: 'none',
    reasoningBudgetTokens: 0,
    prefillClosedThink: true,
    targetStrataProfile: 'qwen4-35b-a3b',
    executionDirective:
      '[STRATA FAST BUILDER — QWEN4 35B-A3B • THINKING OFF]: Execute the plan rapidly. Emit tool calls directly with zero deliberation. Prefer surgical edit_file / apply_diff patches over rewriting whole files.',
    modeLabel: `Fast Builder Execute (Qwen4 35B-A3B • Thinking OFF • Step ${step})`,
  };
}

/**
 * Computes the per-step Adaptive Chain-of-Thought configuration.
 * - Step 1 (Initial Planning): Uses the user's selected thinking budget to plan cleanly.
 * - Step 2+ (Follow-up Tool Loops): Dynamically throttles thinking tokens so tool iterations
 *   (read_file -> apply_diff -> run_terminal) execute in 1-2 seconds instead of 30+ seconds.
 */
export function computeAdaptiveThinkingConfig(
  thinkingBudget: ThinkingBudget,
  stepIndex = 1
): AdaptiveThinkingConfig {
  const step = Math.max(1, Math.floor(stepIndex));

  if (thinkingBudget === 'off') {
    return {
      budget: 'off',
      stepIndex: step,
      enableThinking: false,
      reasoningEffort: 'none',
      reasoningBudgetTokens: 0,
      maxThinkingTokens: 0,
      prefillClosedThink: true,
      modeLabel: `Direct Execution (0 tok • Step ${step})`,
    };
  }

  if (thinkingBudget === 'low') {
    return {
      budget: 'low',
      stepIndex: step,
      enableThinking: true,
      reasoningEffort: 'low',
      reasoningBudgetTokens: 512,
      maxThinkingTokens: 512,
      prefillClosedThink: false,
      modeLabel: `Low Thinking (512 tok budget • Step ${step})`,
    };
  }

  if (thinkingBudget === 'medium') {
    if (step === 1) {
      return {
        budget: 'medium',
        stepIndex: 1,
        enableThinking: true,
        reasoningEffort: 'medium',
        reasoningBudgetTokens: 1024,
        maxThinkingTokens: 1024,
        prefillClosedThink: false,
        modeLabel: 'Medium Thinking (1024 tok budget • Step 1)',
      };
    }
    return {
      budget: 'medium',
      stepIndex: step,
      enableThinking: true,
      reasoningEffort: 'medium',
      reasoningBudgetTokens: 1024,
      maxThinkingTokens: 1024,
      prefillClosedThink: false,
      modeLabel: `Medium Tool Loop (1024 tok budget • Step ${step})`,
    };
  }

  if (thinkingBudget === 'high') {
    if (step === 1) {
      return {
        budget: 'high',
        stepIndex: 1,
        enableThinking: true,
        reasoningEffort: 'high',
        reasoningBudgetTokens: 2560,
        maxThinkingTokens: 2560,
        prefillClosedThink: false,
        modeLabel: 'High Thinking (2560 tok budget • Step 1)',
      };
    }
    if (step === 2) {
      return {
        budget: 'high',
        stepIndex: 2,
        enableThinking: true,
        reasoningEffort: 'medium',
        reasoningBudgetTokens: 1280,
        maxThinkingTokens: 1280,
        prefillClosedThink: false,
        modeLabel: 'High Tool Loop (1280 tok cap • Step 2)',
      };
    }
    return {
      budget: 'high',
      stepIndex: step,
      enableThinking: true,
      reasoningEffort: 'medium',
      reasoningBudgetTokens: 1024,
      maxThinkingTokens: 1024,
      prefillClosedThink: false,
      modeLabel: `High Tool Loop (1024 tok cap • Step ${step})`,
    };
  }

  if (thinkingBudget === 'xhigh') {
    if (step === 1) {
      return {
        budget: 'xhigh',
        stepIndex: 1,
        enableThinking: true,
        reasoningEffort: 'xhigh',
        reasoningBudgetTokens: 4096,
        maxThinkingTokens: 4096,
        prefillClosedThink: false,
        modeLabel: 'Max Thinking (4096 tok budget • Step 1)',
      };
    }
    if (step === 2) {
      return {
        budget: 'xhigh',
        stepIndex: 2,
        enableThinking: true,
        reasoningEffort: 'high',
        reasoningBudgetTokens: 2048,
        maxThinkingTokens: 2048,
        prefillClosedThink: false,
        modeLabel: 'X-High Tool Loop (2048 tok cap • Step 2)',
      };
    }
    return {
      budget: 'xhigh',
      stepIndex: step,
      enableThinking: true,
      reasoningEffort: 'medium',
      reasoningBudgetTokens: 1280,
      maxThinkingTokens: 1280,
      prefillClosedThink: false,
      modeLabel: `X-High Tool Loop (1280 tok cap • Step ${step})`,
    };
  }

  if (thinkingBudget === 'fast') {
    if (step === 1) {
      return {
        budget: 'fast',
        stepIndex: 1,
        enableThinking: true,
        reasoningEffort: 'medium',
        reasoningBudgetTokens: 1024,
        maxThinkingTokens: 1024,
        prefillClosedThink: false,
        modeLabel: 'Fast Plan (1024 tok budget • Step 1)',
      };
    }
    return {
      budget: 'fast',
      stepIndex: step,
      enableThinking: true,
      reasoningEffort: 'low',
      reasoningBudgetTokens: 640,
      maxThinkingTokens: 640,
      prefillClosedThink: false,
      modeLabel: `Fast Tool Loop (640 tok throttle • Step ${step})`,
    };
  }

  // 'deep' thinking budget
  if (step === 1) {
    return {
      budget: 'deep',
      stepIndex: 1,
      enableThinking: true,
      reasoningEffort: 'high',
      reasoningBudgetTokens: 2560,
      maxThinkingTokens: 2560,
      prefillClosedThink: false,
      modeLabel: 'Deep Architecture Plan (2560 tok budget • Step 1)',
    };
  }

  if (step === 2) {
    return {
      budget: 'deep',
      stepIndex: 2,
      enableThinking: true,
      reasoningEffort: 'medium',
      reasoningBudgetTokens: 1024,
      maxThinkingTokens: 1024,
      prefillClosedThink: false,
      modeLabel: 'Adaptive Verification (1024 tok budget • Step 2)',
    };
  }

  return {
    budget: 'deep',
    stepIndex: step,
    enableThinking: true,
    reasoningEffort: 'low',
    reasoningBudgetTokens: 1024,
    maxThinkingTokens: 1024,
    prefillClosedThink: false,
    modeLabel: `Rapid Tool Loop (1024 tok budget • Step ${step})`,
  };
}
