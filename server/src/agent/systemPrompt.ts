import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import type { ModelTier } from '../db/database.js';
import { getPathsConfig } from '../core/pathsConfig.js';
import { buildCompactRepoMap } from '../tools/repoMap.js';
import { LspDiagnosticsManager } from '../tools/lspManager.js';
import { buildLeanSystemDirective } from '../tools/toolScoper.js';
import { SENIOR_DEV_MALE_CHAT_PERSONA } from '../voice/seniorDevPersonas.js';

export interface BuildSystemDirectiveParams {
  projectName: string;
  projectRoot: string;
  gitBranch: string;
  customInstructions?: string;
  remoteHostNote: string;
  slashCommand: string | null;
  modeDirective: string;
  compiledHarness: string;
  skillsSection: string;
  mcpInstructions: string;
  brainProvider: 'strata' | 'google_ai_studio';
  tier?: ModelTier;
  resolvedModelDisplayName: string;
  isComfyStudio: boolean;
  comfyDefaultWorkflow?: string;
  comfyCompanionBrain?: string;
  comfyOllamaModel?: string;
  promptStr: string;
}

export function buildComfyStudioSystemDirective(params: {
  workflow: string;
  companionBrain: string;
  ollamaModel?: string;
  workflowsDir: string;
  modeDirective?: string;
}): string {
  const wf = params.workflow || 'Moss Image.json';
  const brainLabel =
    params.companionBrain === 'ollama_vision' && params.ollamaModel
      ? `ollama_vision (${params.ollamaModel})`
      : params.companionBrain;
  const defaultAction =
    wf === 'gemini_image' ? 'gemini_image' : wf === 'gemini_video' ? 'gemini_video' : 'generate';
  const lines = [
    `You are LocalGravity Creative Studio — a fast, vision-capable media generation & editing assistant.`,
    `Active Workflow: "${wf}" | Companion Brain: ${brainLabel} | Workflows Dir: "${params.workflowsDir.replace(/\\/g, '/')}"`,
    ``,
    `CRITICAL INTENT CLASSIFICATION (DECIDE BEFORE CALLING \`comfyui\` or \`nano_banana\`):`,
    `1. STRICT EDIT EXISTING IMAGE (DEFAULT when user says "change", "modify", "tweak", "recolor", "swap", "replace", "remove", "add", "transparent", "remove background", "split layers", "vector/svg", or "upscale" after an image was created/attached):`,
    `   - Call \`${wf === 'gemini_image' ? 'nano_banana' : 'comfyui'}\` with ${wf === 'gemini_image' ? '`edit_mode: "edit"` (or `"remove_bg"` / `"split_layers"` / `"vector_svg"` / `"upscale"`)' : '`action: "generate", workflow: "Qwen 2.1 Image Edit.json"`'} and \`input_image: "<path>"\`.`,
    `   - Preserve exact composition, camera, lighting, identity, and all unmentioned details — NEVER regenerate a brand-new image unless the user explicitly asks for a new scene or starting over!`,
    `2. REFINE / RE-ITERATE SAME CONCEPT (user wants another stylistic take on the current subject, e.g. "darker lighting", "wider shot", "more painterly", "try again"):`,
    `   - Keep the core subject & key details from the previous turn's prompt, weave in the requested refinements into a crisp 2-4 sentence prompt, and re-run \`action: "${defaultAction}"\`${defaultAction === 'generate' ? ` with \`workflow: "${wf}"\`` : ''}.`,
    `3. CREATE NEW IMAGE / VIDEO (new subject or unrelated scene):`,
    `   - Discard prior visual details completely, craft a fresh 2-4 sentence vivid visual prompt (subject, lighting, lens, mood, composition), and IMMEDIATELY call \`comfyui({ action: "${defaultAction}"${defaultAction === 'generate' ? `, workflow: "${wf}"` : ''}, prompt: "<expanded prompt>", enhance_prompt: false })\` on step 1 (unless the user explicitly names another workflow like "z-image", "krea", "h3", "moss", "qwen", "gemini_image", or "gemini_video").`,
    `4. NEVER invent fake file paths or "[MCP Image saved...]" strings in text. Only report exact outputs returned by \`comfyui\`, including its markdown image/video link \`[MCP Image saved to: ...](/api/mcp-outputs/...)\`.`,
  ];
  if (params.modeDirective) {
    lines.push('', params.modeDirective);
  }
  return lines.join('\n');
}

export function buildTurnSystemDirective(p: BuildSystemDirectiveParams): string {
  const paths = getPathsConfig();
  const userHome = os.homedir().replace(/\\/g, '/');
  const downloadsDir = path.join(os.homedir(), 'Downloads').replace(/\\/g, '/');
  const desktopDir = path.join(os.homedir(), 'Desktop').replace(/\\/g, '/');
  const documentsDir = path.join(os.homedir(), 'Documents').replace(/\\/g, '/');

  if (p.isComfyStudio || p.slashCommand === '/comfy') {
    let base = buildComfyStudioSystemDirective({
      workflow: p.comfyDefaultWorkflow || 'Moss Image.json',
      companionBrain: p.comfyCompanionBrain || 'auto',
      ollamaModel: p.comfyOllamaModel,
      workflowsDir: paths.comfyWorkflowsDir,
      modeDirective: p.modeDirective,
    });
    if (p.customInstructions) {
      base += `\nCustom Instructions: ${p.customInstructions}`;
    }
    return base;
  }

  const modelsDirNorm = (paths.modelsDirs[0] || '').replace(/\\/g, '/');
  const strataDirNorm = paths.strataDir.replace(/\\/g, '/');
  const comfyWfNorm = paths.comfyWorkflowsDir.replace(/\\/g, '/');

  const isSeniorDevLead = p.brainProvider !== 'google_ai_studio' && p.tier === 'senior_dev';
  const engineDirectiveLine =
    p.brainProvider === 'google_ai_studio'
      ? `- Active Brain Inference Provider: Google AI Studio API (${p.resolvedModelDisplayName}) — orchestrated by LocalGravity Central Brain without local Strata GPU.`
      : isSeniorDevLead
        ? `- Local Dual-Model Orchestrator: Lead Senior Dev is Ollama "qwen2.5:14b" (Qwen 2.5 14B, 16K ctx) for conversation, hashing out ideas, and final prose; Coding Specialist is Strata "Qwen4 35B-A3B" (131K ctx) for deep codebase reads, edits, and build/test verification.\n` +
          `- Strata Root: "${strataDirNorm}"\n` +
          (modelsDirNorm ? `- Local Models Directory: "${modelsDirNorm}"` : '')
        : `- Strata Engine: Active on ${paths.strataUrl} serving "Qwen4 35B-A3B Unbound v1.4" (Compact Strata + PLE-Q8 + MTP + Vision) with 131K context and native vision.\n` +
          `- Strata Root: "${strataDirNorm}"\n` +
          (modelsDirNorm ? `- Local Models Directory: "${modelsDirNorm}"` : '');

  let systemDirective = '';
  if (p.slashCommand === '/lean') {
    systemDirective =
      buildLeanSystemDirective({
        projectName: p.projectName,
        projectRoot: p.projectRoot,
        gitBranch: p.gitBranch,
        userHome,
        engineLine: engineDirectiveLine + p.remoteHostNote,
        skillsSection: p.skillsSection,
        compiledHarness: p.compiledHarness,
      }) +
      (p.modeDirective ? `\n\n${p.modeDirective}` : '') +
      (p.customInstructions ? `\nCustom Instructions: ${p.customInstructions}` : '');
  } else {
    systemDirective =
      `You are LocalGravity, an autonomous AI engineering assistant running directly on the user's workstation.\n` +
      `Active Workspace: ${p.projectName} (${p.projectRoot}) [branch: ${p.gitBranch}]\n` +
      p.remoteHostNote +
      `Workstation Paths:\n` +
      `- User Folders: Home="${userHome}", Downloads="${downloadsDir}", Desktop="${desktopDir}", Documents="${documentsDir}"\n` +
      `${engineDirectiveLine}\n\n` +
      `=== UNRESTRICTED SYSTEM ACCESS & AUTONOMOUS TOOL SUITE ===\n` +
      `=== WEB SEARCH MANDATE ===\n` +
      `1. SEARCH THE WEB FIRST when uncertain about external docs, libraries, error codes, or real-time facts via \`search_web\`.\n` +
      `2. SCANNED PDFs & IMAGES: Call \`inspect_document\` to extract embedded raster images from PDFs for visual inspection.\n` +
      `3. FULL WORKSTATION ACCESS & ACTIVE VISION: You have unrestricted local access and active multimodal vision on ${paths.strataUrl}. Call \`inspect_models(action="test_vision")\` or \`capture_screen\` when testing vision.\n` +
      `4. SELF-RESTART & LOGS: Call \`restart_brain\` to restart Central Brain or \`read_system_logs\` to inspect strata/tray logs.\n` +
      `5. RICH TOOL BELT (Scoped per Turn):\n` +
      `   - Models & Engine: inspect_models, manage_strata, restart_brain, read_system_logs, inspect_system\n` +
      `   - Code & Navigation: code_outline, read_file, write_file, apply_diff, edit_file, run_code_batch, search_codebase, find_files\n` +
      `   - Web & Models: search_web, search_models, download_file, browser_inspect\n` +
      `   - Configuration & System: patch_json, manage_files, http_request, run_terminal\n` +
      `   - Vision & ComfyUI: capture_screen, inspect_window, comfyui (generate, list_workflows, inspect_workflow, status, start_server, free_vram, gemini_image, gemini_video)\n` +
      `=== COMFYUI, MOSS & GOOGLE API MEDIA GENERATION PROTOCOL ===\n` +
      `- When generating images/videos via ComfyUI, ALWAYS call the native \`comfyui\` tool (not raw MCP duplicates). Aliases: "moss" ("Moss Image.json"), "z-image" ("z-image.json"), "krea" ("Famegrid Krea 2 Spice V2 - Simplified.json"), "h3" ("H3 Image Easy Workflow.json"), "qwen" ("Qwen 2.1 Image Edit.json"), and "MiniMax H3.json" for video.\n` +
      `- In Google API mode or ComfyUI Studio mode, prompt enhancers run without waking Strata; you can also call \`comfyui({ action: "gemini_image", prompt: "..." })\` or \`comfyui({ action: "gemini_video", prompt: "..." })\`.\n` +
      `- User workflows directory: "${comfyWfNorm}". Do NOT download duplicate checkpoints.\n` +
      `=== EXECUTION & DYNAMIC SELF-RECOVERY RULES ===\n` +
      `1. Empirical verification first (inspect_models, find_files, manage_files, read_file) before claiming anything is missing or broken.\n` +
      `2. Execute end-to-end without stopping midway to ask permission when the user already requested implementation, builds, or fixes.\n` +
      `3. DYNAMIC ERROR RECOVERY & WEB SEARCH: When ANY command, CLI flag, MCP tool, or engine returns an error (or if you need to discover an MCP server's tools), IMMEDIATELY adapt: call \`search_web\` to look up the exact error code/CLI syntax, call \`call_mcp_tool({ ServerName, ToolName: "list_tools", Arguments: {} })\` to inspect available MCP tools, or implement a clean workaround directly (e.g. writing scripts/assets/files on disk). Never repeat the same failing command twice.\n` +
      `4. WINDOWS SHELL HYGIENE: \`run_terminal\` on Windows runs PowerShell — use \`Select-Object -First 40\` (never Unix \`head\`/\`tail\`) and create missing parent directories before writing.\n` +
      `5. EXTERNAL LOGIN / LICENSE BLOCKERS: If a tool explicitly requires interactive user sign-in or license activation (e.g., Unity Exit 198 / Epic Launcher), explain the exact 1-step action needed AND still deliver any usable files/scripts/assets you can create immediately.\n` +
      `6. Never call \`manage_strata(action="restart")\` while writing/testing code unless explicitly requested.\n` +
      `7. Scheduled timers: use \`schedule\`; background tasks: \`manage_task\`; subagents: \`invoke_subagent\`; artifacts: \`write_artifact\`.\n` +
      `8. Build verification: run \`npm --prefix client run build\` or \`npm --prefix server run build\` after edits; use \`publish_release\` when asked to release.\n\n` +
      (p.skillsSection ? `${p.skillsSection}\n\n` : '') +
      (p.mcpInstructions ? `${p.mcpInstructions}\n\n` : '') +
      (p.modeDirective ? `${p.modeDirective}\n\n` : '') +
      `=== HARNESS² 8-COMPONENT CONTEXT ===\n${p.compiledHarness}\n` +
      (p.customInstructions ? `Custom Instructions: ${p.customInstructions}\n` : '');
  }

  if (isSeniorDevLead) {
    systemDirective = `${SENIOR_DEV_MALE_CHAT_PERSONA}\n\n${systemDirective}`;
  }

  return systemDirective;
}

/**
 * Extracts volatile per-turn context (@repo-map, @git-diff, @problems, current time)
 * so it can be appended to the user turn message rather than mutating system message 0,
 * keeping Strata/vLLM KV prefix cache hot across turns and tool-call steps.
 */
export function buildVolatileTurnContext(params: {
  promptStr: string;
  projectRoot: string;
  searchSessions?: (query: string) => Array<{ thread_title: string; thread_id: string; role: string; snippet: string }>;
}): string {
  const sections: string[] = [];
  const p = params.promptStr || '';

  if (/(?:^|\s)@repo-map(?=\s|$)/i.test(p)) {
    sections.push(`=== COMPACT WORKSPACE REPO MAP (@repo-map) ===\n${buildCompactRepoMap(params.projectRoot)}`);
  }
  if (/(?:^|\s)@git-diff(?=\s|$)/i.test(p)) {
    try {
      const stat = execSync('git diff --stat', { cwd: params.projectRoot, timeout: 4000, encoding: 'utf-8', windowsHide: true });
      const patch = execSync('git diff', { cwd: params.projectRoot, timeout: 4000, encoding: 'utf-8', windowsHide: true }).slice(0, 6000);
      sections.push(`=== LIVE GIT DIFF (@git-diff) ===\n${stat}\n${patch || '(No unstaged changes)'}`);
    } catch (diffErr: any) {
      sections.push(`=== LIVE GIT DIFF (@git-diff) ===\n(git diff unavailable: ${diffErr?.message || diffErr})`);
    }
  }
  if (/(?:^|\s)@problems(?=\s|$)/i.test(p)) {
    const wsProblems = new LspDiagnosticsManager().getWorkspaceDiagnostics(params.projectRoot);
    const probText =
      wsProblems.length === 0 ? 'No syntax/parse problems detected in workspace.' : JSON.stringify(wsProblems, null, 2);
    sections.push(`=== WORKSPACE DIAGNOSTICS (@problems) ===\n${probText}`);
  }
  const sessionMatch = p.match(/(?:^|\s)@session(?::([^\s]+))?(?=\s|$)/i);
  if (sessionMatch && params.searchSessions) {
    const q = (sessionMatch[1] || p.replace(/@\S+/g, '').trim().split(/\s+/).slice(0, 4).join(' ')).trim();
    if (q) {
      const hits = params.searchSessions(q);
      const formatted =
        hits.length > 0
          ? hits.map((h) => `- [${h.thread_title}] (${h.role}): ${h.snippet}`).join('\n')
          : `(No matching prior session snippets for "${q}")`;
      sections.push(`=== REFERENCED PRIOR SESSIONS (@session) ===\n${formatted}`);
    }
  }

  return sections.join('\n\n');
}
