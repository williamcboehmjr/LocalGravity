export const PI_CORE_TOOL_NAMES = [
  'read_file',
  'write_file',
  'edit_file',
  'apply_diff',
  'run_terminal',
  'run_code_batch',
  'find_files',
  'search_codebase',
  'code_outline',
  'list_directory',
  'list_skills',
  'read_skill',
] as const;

export const DEFAULT_CORE_TOOL_NAMES = [
  ...PI_CORE_TOOL_NAMES,
  'lsp_diagnostics',
  'list_directory',
  'ask_question',
  'search_web',
  'patch_json',
  'manage_files',
  'http_request',
  'write_artifact',
  'render_ui',
  'present_deliverable',
  'search_sessions',
  'invoke_subagent',
  'manage_task',
  'schedule',
] as const;

const COMFY_MEDIA_TOOLS = new Set(['comfyui', 'nano_banana', 'download_file', 'search_models']);
const VISION_DOC_BROWSER_TOOLS = new Set([
  'capture_screen',
  'inspect_window',
  'inspect_document',
  'inspect_file_metadata',
  'browser_inspect',
]);
const ENGINE_SYSTEM_RELEASE_TOOLS = new Set([
  'inspect_models',
  'manage_strata',
  'inspect_system',
  'read_system_logs',
  'restart_brain',
  'publish_release',
  'reload_harness',
]);

  export interface SelectScopedToolsOptions {
  prompt: string;
  /** Optional recent conversation + project context (thread title, project name/path, last few messages) so domain MCPs like Unity/Unreal/Godot stay unlocked across follow-up turns. */
  recentContext?: string;
  slashCommand?: string | null;
  forceLean?: boolean;
  forceComfyStudio?: boolean;
  includeSwarmBoardTools?: boolean;
  builtinTools: any[];
  skillTools: any[];
  mcpTools: any[];
  swarmTools?: any[];
  previouslyUsedTools?: Iterable<string>;
}

function getToolName(schema: any): string {
  return String(schema?.function?.name || schema?.name || '').trim();
}

function dedupeSchemasByName(tools: any[]): any[] {
  const seen = new Set<string>();
  const out: any[] = [];
  for (const t of tools) {
    const name = getToolName(t);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(t);
  }
  return out;
}

export function selectScopedTools(opts: SelectScopedToolsOptions): any[] {
  const prompt = String(opts.prompt || '');
  const promptLower = prompt.toLowerCase();
  const slashCommand = opts.slashCommand || null;
  const previouslyUsed = new Set<string>(opts.previouslyUsedTools || []);

  const allBuiltinAndSkill = [...opts.builtinTools, ...opts.skillTools];

  // Ultra-lean single-tool mode for ComfyUI Studio turns
  if (opts.forceComfyStudio || slashCommand === '/comfy') {
    const comfyOnly = opts.builtinTools.filter((t) => getToolName(t) === 'comfyui');
    if (comfyOnly.length > 0) {
      return comfyOnly;
    }
  }

  if (opts.forceLean || slashCommand === '/lean') {
    const allowed = new Set<string>(PI_CORE_TOOL_NAMES);
    for (const name of previouslyUsed) {
      allowed.add(name);
    }
    if (
      opts.includeSwarmBoardTools ||
      (opts.swarmTools && opts.swarmTools.length > 0) ||
      slashCommand === '/swarm' ||
      /\bswarm\b|\/swarm\b/i.test(prompt)
    ) {
      allowed.add('swarm');
    }
    if (slashCommand === '/grill-me' || /\/grill-me\b/i.test(prompt)) {
      allowed.add('ask_question');
    }
    for (const t of allBuiltinAndSkill) {
      const name = getToolName(t);
      if (name && promptLower.includes(name.toLowerCase())) {
        allowed.add(name);
      }
    }
    const filtered = allBuiltinAndSkill.filter((t) => allowed.has(getToolName(t)));
    return dedupeSchemasByName([
      ...filtered,
      ...opts.skillTools,
      ...(opts.swarmTools || []),
    ]);
  }

  const allowed = new Set<string>(DEFAULT_CORE_TOOL_NAMES);
  for (const name of previouslyUsed) {
    allowed.add(name);
  }

  if (
    opts.includeSwarmBoardTools ||
    (opts.swarmTools && opts.swarmTools.length > 0) ||
    slashCommand === '/swarm' ||
    /\bswarm\b|\/swarm\b/i.test(prompt)
  ) {
    allowed.add('swarm');
  }
  if (slashCommand === '/grill-me' || /\/grill-me\b/i.test(prompt)) {
    allowed.add('ask_question');
  }

  const wantComfyMedia =
    slashCommand === '/vision' ||
    slashCommand === '/image' ||
    slashCommand === '/edit' ||
    slashCommand === '/video' ||
    slashCommand === '/banana' ||
    slashCommand === '/omni' ||
    /\b(comfy|comfyui|moss|h3|krea|zimage|banana|omni|image|video|picture|photo|draw|render|edit|workflow|flux|sdxl|lora|checkpoint|gguf|huggingface|hf|gemini_image|gemini_video)\b/i.test(
      prompt
    );
  if (wantComfyMedia) {
    for (const n of COMFY_MEDIA_TOOLS) allowed.add(n);
  }

  const wantVisionDocBrowser =
    slashCommand === '/vision' ||
    slashCommand === '/browser' ||
    /\b(screen|screenshot|window|vision|see|look|pdf|document|menu|scan|receipt|browser|browse|webpage|site|url|http)\b/i.test(
      prompt
    );
  if (wantVisionDocBrowser) {
    for (const n of VISION_DOC_BROWSER_TOOLS) allowed.add(n);
  }

  const wantEngineSystemRelease =
    slashCommand === '/restart' ||
    slashCommand === '/reload' ||
    slashCommand === '/vision' ||
    slashCommand === '/goal' ||
    slashCommand === '/boost' ||
    /\b(strata|model|models|vram|gpu|nvidia|system|log|logs|port|process|restart|reload|release|publish|update|version|msi|git|tag|health|vision)\b/i.test(
      prompt
    );
  if (wantEngineSystemRelease) {
    for (const n of ENGINE_SYSTEM_RELEASE_TOOLS) allowed.add(n);
  }

  // Always unlock any tool explicitly named in the prompt
  for (const t of allBuiltinAndSkill) {
    const name = getToolName(t);
    if (name && promptLower.includes(name.toLowerCase())) {
      allowed.add(name);
    }
  }

  const scopedBuiltin = allBuiltinAndSkill.filter((t) => allowed.has(getToolName(t)));
  const hasNativeComfy = scopedBuiltin.some((t) => getToolName(t) === 'comfyui');
  const explicitComfyMcpMention = /\bcomfy(?:ui)?[-_\s]?mcp\b|@comfy/i.test(prompt);
  const COMFY_MCP_CORE_SUFFIXES = new Set([
    'server_info',
    'launch_comfyui',
    'generate_image',
    'run_workflow',
    'run_template',
    'job',
    'fetch_outputs',
    'search_models',
    'search_templates',
    'system_stats',
    'free_memory',
    'get_logs',
  ]);
  const UNITY_MCP_CORE_SUFFIXES = new Set([
    'manage_scene',
    'manage_gameobject',
    'manage_material',
    'manage_components',
    'manage_script',
    'create_script',
    'execute_code',
    'batch_execute',
    'manage_asset',
    'manage_editor',
    'read_console',
    'find_gameobjects',
    'execute_menu_item',
    'run_tests',
    'set_active_instance',
    'read_resource',
    'list_resources',
  ]);
  const UNREAL_MCP_CORE_SUFFIXES = new Set([
    'set_unreal_engine_path',
    'set_unreal_project_path',
    'editor_project_info',
    'editor_get_map_info',
    'editor_get_world_outliner',
    'editor_list_assets',
    'editor_search_assets',
    'editor_create_object',
    'editor_update_object',
    'editor_delete_object',
    'editor_run_python',
    'editor_console_command',
    'editor_take_screenshot',
  ]);
  const GODOT_MCP_CORE_SUFFIXES = new Set([
    'launch_editor',
    'run_project',
    'get_debug_output',
    'stop_project',
    'get_godot_version',
    'list_projects',
    'get_project_info',
    'create_scene',
    'add_node',
    'save_scene',
  ]);
  const wantGithubMcp = /\b(github|pull request|pr\b|issue|repo|commit|branch)\b/i.test(prompt);
  const wantMemoryMcp = /\b(memory|knowledge graph|entity|entities|remember)\b/i.test(prompt);
  const wantSqliteMcp = /\b(sqlite|sql|database|db|table|query)\b/i.test(prompt);
  const wantWebFetchMcp = wantVisionDocBrowser || /\b(fetch|web|search|docs|documentation|context7|parallel)\b/i.test(prompt);
  const wantTimeMcp = /\b(time|timezone|clock|date)\b/i.test(prompt);
  const engineContext = `${prompt}\n${String(opts.recentContext || '')}`;
  const wantUnrealMcp = /\b(unreal|ue5|ue\s*5\.?\d*|unreal-mcp|unrealeditor|runuat|blueprint|uproject|niagara|lumen|nanite|sequencer)\b|\.uproject\b|Content[\\/]/i.test(engineContext);
  const wantUnityMcp = /\b(unity|unity3d|unity-mcp|gameobject|prefab|monobehaviour|urp|hdrp|scene|csharp|c#)\b|\.cs\b|Assets[\\/]|ProjectSettings[\\/]/i.test(engineContext);
  const wantGodotMcp = /\b(godot|godot-mcp|godot_v4|gdscript|\.tscn|\.tres|node2d|node3d|characterbody)\b|project\.godot|\.gd\b|res:\/\//i.test(engineContext);

  const filteredMcp = opts.mcpTools.filter((t) => {
    const name = getToolName(t);
    const lower = name.toLowerCase();
    if (name === 'call_mcp_tool') return true;
    if (previouslyUsed.has(name) || promptLower.includes(lower)) return true;

    if (lower.startsWith('mcp_comfy-mcp_') || lower.startsWith('mcp_comfy_')) {
      if (!wantComfyMedia) return false;
      if (hasNativeComfy && !explicitComfyMcpMention && /(run_workflow|generate_image|run_template)$/.test(lower)) {
        return false;
      }
      const suffix = lower.replace(/^mcp_comfy(?:[-_]mcp)?_/, '');
      return COMFY_MCP_CORE_SUFFIXES.has(suffix);
    }
    if (lower.startsWith('mcp_playwright_')) return wantVisionDocBrowser;
    if (lower.startsWith('mcp_github_')) return wantGithubMcp;
    if (lower.startsWith('mcp_memory_')) return wantMemoryMcp;
    if (lower.startsWith('mcp_sqlite_')) return wantSqliteMcp;
    if (lower.startsWith('mcp_fetch_') || lower.startsWith('mcp_local-fetch_') || lower.startsWith('mcp_context7_') || lower.startsWith('mcp_parallel_')) {
      return wantWebFetchMcp;
    }
    if (lower.startsWith('mcp_time_')) return wantTimeMcp;
    if (lower.startsWith('mcp_unreal-mcp_') || lower.startsWith('mcp_unreal_')) {
      if (!wantUnrealMcp) return false;
      const suffix = lower.replace(/^mcp_unreal(?:[-_]mcp)?_/, '');
      return suffix === 'invoke' || UNREAL_MCP_CORE_SUFFIXES.has(suffix);
    }
    if (lower.startsWith('mcp_unity-mcp_') || lower.startsWith('mcp_unity_')) {
      if (!wantUnityMcp) return false;
      const suffix = lower.replace(/^mcp_unity(?:[-_]mcp)?_/, '');
      return suffix === 'invoke' || UNITY_MCP_CORE_SUFFIXES.has(suffix);
    }
    if (lower.startsWith('mcp_godot-mcp_') || lower.startsWith('mcp_godot_')) {
      if (!wantGodotMcp) return false;
      const suffix = lower.replace(/^mcp_godot(?:[-_]mcp)?_/, '');
      return suffix === 'invoke' || GODOT_MCP_CORE_SUFFIXES.has(suffix);
    }
    return true;
  });

  return dedupeSchemasByName([
    ...scopedBuiltin,
    ...opts.skillTools,
    ...(opts.swarmTools || []),
    ...filteredMcp,
  ]);
}

export interface BuildLeanSystemDirectiveParams {
  projectName: string;
  projectRoot: string;
  gitBranch: string;
  userHome: string;
  engineLine: string;
  skillsSection: string;
  compiledHarness: string;
}

export function buildLeanSystemDirective(params: BuildLeanSystemDirectiveParams): string {
  const harnessSnippet = (params.compiledHarness || '').trim().slice(0, 1200);
  const skillsSnippet = (params.skillsSection || '').trim().slice(0, 800);

  return [
    `You are LocalGravity, an autonomous AI engineering agent on the user's workstation.`,
    `Workspace: ${params.projectName} (${params.projectRoot}) [branch: ${params.gitBranch}]`,
    `Home: ${params.userHome}`,
    params.engineLine.trim(),
    ``,
    `Core tools:`,
    `- read_file, write_file, edit_file, apply_diff: Inspect and edit files (checkpoints saved automatically).`,
    `- run_terminal: Execute shell commands in workspace.`,
    `- run_code_batch: Batch multi-file reads, searches, edits, and checks in a single Node ESM script via global \`lg\` helpers (\`lg.readFile\`, \`lg.writeFile\`, \`lg.editFile\`, \`lg.listFiles\`, \`lg.search\`, \`lg.sh\`). Prefer this over many small sequential calls.`,
    `- find_files, search_codebase, code_outline: Fast code navigation.`,
    `- list_skills, read_skill: Load specialized skill rules on demand.`,
    ``,
    `Rules:`,
    `1. Inspect files before editing; prefer targeted edits over full rewrites.`,
    `2. Execute tasks end-to-end and verify builds/tests before reporting completion.`,
    `3. Never probe ports 5000 or 5001.`,
    skillsSnippet ? `\n${skillsSnippet}` : '',
    harnessSnippet ? `\n=== HARNESS SUMMARY ===\n${harnessSnippet}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
