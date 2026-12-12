import assert from 'node:assert/strict';
import { computeAdaptiveThinkingConfig, computeOrchestratorStepConfig } from '../agent/adaptiveCot.js';
import { isStrataOrchestratorTier, getStrataProfileForTier } from '../tabby/modelSpecs.js';

function runAdaptiveCotTests() {
  console.log('Running Piece 1 Unit Tests: Adaptive Chain-of-Thought...');

  // 1. Budget 'off' should always disable thinking on every step
  const offStep1 = computeAdaptiveThinkingConfig('off', 1);
  assert.equal(offStep1.enableThinking, false);
  assert.equal(offStep1.reasoningEffort, 'none');
  assert.equal(offStep1.reasoningBudgetTokens, 0);

  const offStep3 = computeAdaptiveThinkingConfig('off', 3);
  assert.equal(offStep3.enableThinking, false);
  assert.equal(offStep3.reasoningBudgetTokens, 0);

  // 2. Budget 'fast' should use 1024 tokens on Step 1, and throttle to 640 tokens on Step 2+
  const fastStep1 = computeAdaptiveThinkingConfig('fast', 1);
  assert.equal(fastStep1.enableThinking, true);
  assert.equal(fastStep1.reasoningEffort, 'medium');
  assert.equal(fastStep1.reasoningBudgetTokens, 1024);

  const fastStep2 = computeAdaptiveThinkingConfig('fast', 2);
  assert.equal(fastStep2.enableThinking, true);
  assert.equal(fastStep2.reasoningEffort, 'low');
  assert.equal(fastStep2.reasoningBudgetTokens, 640);

  const fastStep5 = computeAdaptiveThinkingConfig('fast', 5);
  assert.equal(fastStep5.reasoningBudgetTokens, 640);

  // 3. Budget 'deep' should use 2560 on Step 1, and 1024 on Step 2+
  const deepStep1 = computeAdaptiveThinkingConfig('deep', 1);
  assert.equal(deepStep1.enableThinking, true);
  assert.equal(deepStep1.reasoningEffort, 'high');
  assert.equal(deepStep1.reasoningBudgetTokens, 2560);

  const deepStep2 = computeAdaptiveThinkingConfig('deep', 2);
  assert.equal(deepStep2.reasoningEffort, 'medium');
  assert.equal(deepStep2.reasoningBudgetTokens, 1024);

  const deepStep3 = computeAdaptiveThinkingConfig('deep', 3);
  assert.equal(deepStep3.reasoningEffort, 'low');
  assert.equal(deepStep3.reasoningBudgetTokens, 1024);

  // 3b. Budgets 'high' and 'xhigh' apply adaptive anti-overthink decay on Step 2 and Step 3+
  const highStep1 = computeAdaptiveThinkingConfig('high', 1);
  assert.equal(highStep1.reasoningEffort, 'high');
  assert.equal(highStep1.reasoningBudgetTokens, 2560);

  const highStep2 = computeAdaptiveThinkingConfig('high', 2);
  assert.equal(highStep2.reasoningEffort, 'medium');
  assert.equal(highStep2.reasoningBudgetTokens, 1280);

  const highStep3 = computeAdaptiveThinkingConfig('high', 3);
  assert.equal(highStep3.reasoningEffort, 'medium');
  assert.equal(highStep3.reasoningBudgetTokens, 1024);

  const xhighStep1 = computeAdaptiveThinkingConfig('xhigh', 1);
  assert.equal(xhighStep1.reasoningEffort, 'xhigh');
  assert.equal(xhighStep1.reasoningBudgetTokens, 4096);

  const xhighStep2 = computeAdaptiveThinkingConfig('xhigh', 2);
  assert.equal(xhighStep2.reasoningEffort, 'high');
  assert.equal(xhighStep2.reasoningBudgetTokens, 2048);

  const xhighStep4 = computeAdaptiveThinkingConfig('xhigh', 4);
  assert.equal(xhighStep4.reasoningEffort, 'medium');
  assert.equal(xhighStep4.reasoningBudgetTokens, 1280);

  // 4. Strata Orchestrator helper tier detection
  assert.equal(isStrataOrchestratorTier('high'), false);
  assert.equal(isStrataOrchestratorTier('medium'), true);
  assert.equal(isStrataOrchestratorTier('low'), true);

  // 5. Orchestrator - Qwen4 35B-A3B ('medium'): Think Once (Step 1) -> Execute Fast (Step 2+) -> Recover on Error
  const medStep1 = computeOrchestratorStepConfig('medium', 1, false);
  assert.equal(medStep1.enableThinking, true);
  assert.equal(medStep1.reasoningEffort, 'high');
  assert.equal(medStep1.reasoningBudgetTokens, 2560);
  assert.equal(medStep1.prefillClosedThink, false);
  assert.equal(medStep1.targetStrataProfile, 'qwen4-35b-a3b');

  const medStep2 = computeOrchestratorStepConfig('medium', 2, false);
  assert.equal(medStep2.enableThinking, false);
  assert.equal(medStep2.reasoningEffort, 'none');
  assert.equal(medStep2.reasoningBudgetTokens, 0);
  assert.equal(medStep2.prefillClosedThink, true);
  assert.equal(medStep2.targetStrataProfile, 'qwen4-35b-a3b');

  const medRecover = computeOrchestratorStepConfig('medium', 3, true);
  assert.equal(medRecover.hadToolError, true);
  assert.equal(medRecover.enableThinking, true);
  assert.equal(medRecover.reasoningEffort, 'medium');
  assert.equal(medRecover.reasoningBudgetTokens, 1024);
  assert.equal(medRecover.targetStrataProfile, 'qwen4-35b-a3b');

  // 6. Orchestrator - Qwen4 35B-A3B ('low'): Plan -> Execute Fast -> Recover
  const lowStep1 = computeOrchestratorStepConfig('low', 1, false);
  assert.equal(lowStep1.enableThinking, true);
  assert.equal(lowStep1.reasoningEffort, 'high');
  assert.equal(lowStep1.reasoningBudgetTokens, 2560);
  assert.equal(lowStep1.targetStrataProfile, 'qwen4-35b-a3b');

  const lowStep2 = computeOrchestratorStepConfig('low', 2, false);
  assert.equal(lowStep2.enableThinking, false);
  assert.equal(lowStep2.reasoningEffort, 'none');
  assert.equal(lowStep2.reasoningBudgetTokens, 0);
  assert.equal(lowStep2.prefillClosedThink, true);
  assert.equal(lowStep2.targetStrataProfile, 'qwen4-35b-a3b');

  const lowRecover = computeOrchestratorStepConfig('low', 4, true);
  assert.equal(lowRecover.hadToolError, true);
  assert.equal(lowRecover.enableThinking, true);
  assert.equal(lowRecover.reasoningEffort, 'medium');
  assert.equal(lowRecover.reasoningBudgetTokens, 1024);
  assert.equal(lowRecover.targetStrataProfile, 'qwen4-35b-a3b');

  // 7. Inkling 2 Mini ('inkling' & 'inkling_orch'): Think Fast (Step 1) -> Execute Fast w/ No Thinking (Step 2+) -> Recover
  assert.equal(isStrataOrchestratorTier('inkling'), false);
  assert.equal(isStrataOrchestratorTier('inkling_orch'), true);
  assert.equal(getStrataProfileForTier('inkling'), 'inkling-2-mini-sq-10');
  assert.equal(getStrataProfileForTier('inkling_orch'), 'inkling-2-mini-sq-10');

  const inkStep1 = computeOrchestratorStepConfig('inkling_orch', 1, false);
  assert.equal(inkStep1.enableThinking, true);
  assert.equal(inkStep1.reasoningEffort, 'medium');
  assert.equal(inkStep1.reasoningBudgetTokens, 1024);
  assert.equal(inkStep1.prefillClosedThink, false);
  assert.equal(inkStep1.targetStrataProfile, 'inkling-2-mini-sq-10');

  const inkStep2 = computeOrchestratorStepConfig('inkling_orch', 2, false);
  assert.equal(inkStep2.enableThinking, false);
  assert.equal(inkStep2.reasoningEffort, 'none');
  assert.equal(inkStep2.reasoningBudgetTokens, 0);
  assert.equal(inkStep2.prefillClosedThink, true);
  assert.equal(inkStep2.targetStrataProfile, 'inkling-2-mini-sq-10');

  const inkRecover = computeOrchestratorStepConfig('inkling_orch', 3, true);
  assert.equal(inkRecover.hadToolError, true);
  assert.equal(inkRecover.enableThinking, true);
  assert.equal(inkRecover.reasoningEffort, 'medium');
  assert.equal(inkRecover.reasoningBudgetTokens, 1024);
  assert.equal(inkRecover.targetStrataProfile, 'inkling-2-mini-sq-10');

  console.log('✅ Piece 1 Unit Tests PASSED (Inkling 2 Mini + Orchestrator checks)');
}

runAdaptiveCotTests();
