import type { ThinkingBudget } from '../db/database.js';

export interface SlashCommandParseResult {
  command: string | null;
  cleanPrompt: string;
  modeDirective: string;
  maxToolSteps: number;
  maxAutoContinues: number;
  forceThinkingBudget?: ThinkingBudget;
  preferredWorkflow?: string;
  subagentRole: string;
}

const KNOWN_SLASH_COMMANDS =
  'goal|plan|boost|grill-me|teamwork|restart|browser|learn|schedule|vision|swarm|lean|reload|comfy|image|edit|video|banana|omni|moss|zimage|krea|h3';

export function parseAntigravitySlashCommand(rawPrompt: string): SlashCommandParseResult {
  const trimmed = rawPrompt.trim();
  const cmdRegex = new RegExp(`(^|\\s)\\/(${KNOWN_SLASH_COMMANDS})(?=\\s|$)`, 'i');
  const match = trimmed.match(cmdRegex);
  if (!match) {
    return {
      command: null,
      cleanPrompt: rawPrompt,
      modeDirective: '',
      maxToolSteps: 32,
      maxAutoContinues: 5,
      subagentRole: 'Autonomous Engineer',
    };
  }

  const cmd = match[2].toLowerCase();
  const body = trimmed
    .replace(cmdRegex, (_full, leadingWs: string) => (leadingWs ? ' ' : ''))
    .replace(/\s{2,}/g, ' ')
    .trim();

  switch (cmd) {
    case 'goal':
      return {
        command: '/goal',
        cleanPrompt: body || 'Complete the active workspace objective thoroughly from end to end.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /goal (RELENTLESS AUTONOMOUS GOAL EXECUTION) ===\n' +
          'You are operating in /goal mode. Do NOT stop until the goal is 100% achieved, implemented, and verified.\n' +
          '1. Decompose the goal into concrete phases.\n' +
          '2. Execute all required file inspections, edits, and terminal verifications.\n' +
          '3. Never stop after merely reading files—follow through all the way to the finished deliverable.',
        maxToolSteps: 50,
        maxAutoContinues: 5,
        subagentRole: 'Goal Executor',
      };
    case 'plan':
      return {
        command: '/plan',
        cleanPrompt: body || 'Create a comprehensive step-by-step architectural implementation plan for this workspace.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /plan (ARCHITECTURAL IMPLEMENTATION PLANNER) ===\n' +
          'Inspect the relevant files in the workspace first, then produce a structured, production-grade Markdown Implementation Plan containing:\n' +
          '1. Objective & Architectural Overview\n' +
          '2. Proposed File Changes (with exact file paths & responsibilities)\n' +
          '3. Step-by-Step Execution Checklist\n' +
          '4. Verification & Testing Strategy',
        maxToolSteps: 25,
        maxAutoContinues: 2,
        subagentRole: 'System Architect',
      };
    case 'boost':
      return {
        command: '/boost',
        cleanPrompt: body || 'Perform a deep, multi-perspective architectural analysis and verification.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /boost (DEEP MULTI-PERSPECTIVE REASONING & VERIFICATION) ===\n' +
          'Engage maximum analytical rigor: evaluate correctness, edge cases, concurrency/state bugs, and maintainability.\n' +
          'Cross-check assumptions against the real source files before delivering a comprehensive, verified solution.',
        maxToolSteps: 38,
        maxAutoContinues: 2,
        forceThinkingBudget: 'deep',
        subagentRole: 'Principal Verifier',
      };
    case 'grill-me':
      return {
        command: '/grill-me',
        cleanPrompt: body || 'Interview me to align on design decisions and requirements for our next feature or refactor.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /grill-me (INTERACTIVE DESIGN INTERVIEW) ===\n' +
          'Briefly inspect the workspace context if helpful, then ask the user 3 to 5 high-leverage architectural/design questions.\n' +
          'For each question, provide clear options with a "(Recommended)" default and explain the trade-off concisely.',
        maxToolSteps: 15,
        maxAutoContinues: 2,
        subagentRole: 'Design Interviewer',
      };
    case 'teamwork':
      return {
        command: '/teamwork',
        cleanPrompt: body || 'Coordinate a multi-agent team to analyze, architect, and improve this project.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /teamwork (AUTONOMOUS MULTI-AGENT TEAMWORK) ===\n' +
          'Execute this task by coordinating four specialized subagent phases sequentially:\n' +
          '- [Subagent 1: Codebase Researcher] — Map relevant files and dependencies.\n' +
          '- [Subagent 2: Lead Architect] — Formulate the modular design.\n' +
          '- [Subagent 3: Implementation Specialist] — Write or refactor the code.\n' +
          '- [Subagent 4: QA Verifier] — Validate build & runtime integrity.\n' +
          'Present the final output clearly organized by team findings and actions.',
        maxToolSteps: 45,
        maxAutoContinues: 2,
        subagentRole: 'Team Coordinator',
      };
    case 'restart':
      return {
        command: '/restart',
        cleanPrompt: body || 'Restart LocalGravity Central Brain and reload runtime state.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /restart (SUPERVISED SELF-RESTART) ===\n' +
          'The user requested a self-restart. Immediately call the `restart_brain` tool to signal the Windows Taskbar Supervisor to recycle the server and reconnect.',
        maxToolSteps: 5,
        maxAutoContinues: 0,
        subagentRole: 'System Supervisor',
      };
    case 'browser':
      return {
        command: '/browser',
        cleanPrompt: body || 'Use browser inspection automation to inspect or research the target.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /browser (WEB INSPECTION AGENT) ===\n' +
          'Immediately use the `browser_inspect` tool to navigate to the URL or search target, extract the live DOM text, and synthesize the findings.',
        maxToolSteps: 25,
        maxAutoContinues: 2,
        subagentRole: 'Browser Agent',
      };
    case 'learn':
      return {
        command: '/learn',
        cleanPrompt: body || 'Persist the key lessons and architectural rules from our session into Harness² memory.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /learn (PERSIST TO HARNESS² MEMORY) ===\n' +
          'Read `.localgravity/harness/memory.md` (or `.localgravity/harness/skills/<name>.md`), distill the user\'s instruction or lesson into a clear, permanent engineering rule, write the updated file back to disk using `write_file`, and confirm what was learned.',
        maxToolSteps: 20,
        maxAutoContinues: 2,
        subagentRole: 'Harness² Learner',
      };
    case 'schedule':
      return {
        command: '/schedule',
        cleanPrompt: body || 'Design and configure a scheduled background automation task.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /schedule (BACKGROUND AUTOMATION DESIGNER) ===\n' +
          'Use the `schedule` tool to set countdown timers or design a scheduled automation workflow for the user\'s request, specifying the cron schedule, execution command, and persistence in `.localgravity/harness/scripts.md`.',
        maxToolSteps: 20,
        maxAutoContinues: 2,
        subagentRole: 'Automation Scheduler',
      };
    case 'vision':
      return {
        command: '/vision',
        cleanPrompt: body || 'Verify the active multimodal vision pipeline and inspect the current desktop screen.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /vision (MULTIMODAL VISION & SCREEN INSPECTOR) ===\n' +
          'Call `capture_screen`, `inspect_window`, or `inspect_models` with `{"action": "test_vision"}` to inspect the live visual state using the active brain provider (Google AI Studio Gemini multimodal vision or local Strata Qwen4 35B-A3B Unbound v1.4 Vision on port 8080), and report the exact visual findings.',
        maxToolSteps: 15,
        maxAutoContinues: 1,
        subagentRole: 'Vision Specialist',
      };
    case 'swarm':
      return {
        command: '/swarm',
        cleanPrompt: body || 'Coordinate a multi-agent swarm on the shared message board to decompose and execute this task.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /swarm (SINGLE-GPU MULTI-AGENT SWARM COORDINATOR) ===\n' +
          'You are the Swarm Coordinator. Use `swarm`, `post_message`, `read_board`, and `swarm_wait` to spawn specialized workers (e.g., researcher, author, verifier).\n' +
          '1. Set a swarm title with `swarm({ action: "title", title: "..." })`.\n' +
          '2. Spawn independent workers with `swarm({ action: "add", name, brief, workspace: "share"|"inherit" })`.\n' +
          '3. Coordinate handoffs with @name mentions via `post_message`, read results with `read_board`, and kill finished workers before synthesizing the final response.',
        maxToolSteps: 45,
        maxAutoContinues: 2,
        subagentRole: 'Swarm Coordinator',
      };
    case 'lean':
      return {
        command: '/lean',
        cleanPrompt: body || 'Execute the task using Pi minimal-core prompt and batched tool execution.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /lean (PI MINIMAL-CORE FAST MODE) ===\n' +
          'Operate with minimal system-prompt & tool-schema overhead. Batch multi-file inspections, edits, and verifications into `run_code_batch` wherever possible to minimize round-trips and keep context tight.',
        maxToolSteps: 32,
        maxAutoContinues: 3,
        subagentRole: 'Lean Engineer',
      };
    case 'reload':
      return {
        command: '/reload',
        cleanPrompt: body || 'Hot-reload LocalGravity skills, Harness² components, MCP configs, and permission rules.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /reload (HOT-RELOAD HARNESS & SKILLS) ===\n' +
          'Reloading discovered skills, workspace Harness² components, MCP server configurations, and permission rules without restarting Central Brain.',
        maxToolSteps: 5,
        maxAutoContinues: 0,
        subagentRole: 'Harness Reloader',
      };
    case 'comfy':
      return {
        command: '/comfy',
        cleanPrompt: body || 'Generate an image using the active ComfyUI Studio workflow.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /comfy (FAST COMFYUI STUDIO MODE) ===\n' +
          'You are in lean 1-tool ComfyUI Studio mode. Immediately call the `comfyui` tool with the requested prompt (and active studio workflow unless overridden). Keep prose concise and include the generated markdown image link(s).',
        maxToolSteps: 8,
        maxAutoContinues: 2,
        forceThinkingBudget: 'off',
        subagentRole: 'ComfyUI Studio',
      };
    case 'image':
      return {
        command: '/image',
        cleanPrompt: body || 'Generate a high-quality image for the active conversation.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /image (IMAGE GENERATOR) ===\n' +
          'Immediately generate the requested image: use `nano_banana` (`action: "generate"`) when Google AI Studio is active or cloud Nano Banana 3 is requested, or `comfyui` (`workflow: "Moss Image.json"`) for local generation. Embed the generated markdown image link cleanly.',
        maxToolSteps: 8,
        maxAutoContinues: 1,
        subagentRole: 'Image Generator',
      };
    case 'edit':
      return {
        command: '/edit',
        cleanPrompt: body || 'Modify the most recent image in-place preserving scene and identity.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /edit (IN-PLACE IMAGE EDITING) ===\n' +
          'The user wants an IN-PLACE modification to the existing image — preserve composition, identity, and lighting unless changed. Immediately call `nano_banana` (`action: "edit"` / `remove_bg` / `split_layers` / `vector_svg` / `upscale`) or `comfyui` (`workflow: "Qwen 2.1 Image Edit.json"`).',
        maxToolSteps: 8,
        maxAutoContinues: 1,
        subagentRole: 'Image Editor',
      };
    case 'video':
      return {
        command: '/video',
        cleanPrompt: body || 'Generate a video clip for the user prompt.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /video (VIDEO GENERATOR) ===\n' +
          'Immediately generate the requested video using `nano_banana` (`action: "video"`, Gemini Omni 1.2 Flash) or local `comfyui` (`workflow: "H3 Video"`, MiniMax H3 Video) as appropriate.',
        maxToolSteps: 8,
        maxAutoContinues: 1,
        subagentRole: 'Video Generator',
      };
    case 'banana':
      return {
        command: '/banana',
        cleanPrompt: body || 'Create or edit an image with Google Nano Banana 3.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /banana (NANO BANANA 3 STUDIO) ===\n' +
          'Immediately call the `nano_banana` tool (`generate`, `edit`, `remove_bg`, `split_layers`, `vector_svg`, or `upscale` — defaulting to in-place `edit` when modifying a prior image).',
        maxToolSteps: 8,
        maxAutoContinues: 1,
        subagentRole: 'Nano Banana 3',
      };
    case 'omni':
      return {
        command: '/omni',
        cleanPrompt: body || 'Generate a video clip with Gemini Omni 1.2 Flash.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /omni (GEMINI OMNI 1.2 FLASH VIDEO) ===\n' +
          'Immediately call `nano_banana` with `action: "video"` (using Gemini Omni 1.2 Flash, optionally referencing an existing image/video).',
        maxToolSteps: 8,
        maxAutoContinues: 1,
        subagentRole: 'Omni 1.2 Video',
      };
    case 'moss':
      return {
        command: '/moss',
        cleanPrompt: body || 'Generate an image with ComfyUI MOSS Image.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /moss (COMFYUI MOSS IMAGE) ===\n' +
          'Immediately call `comfyui` with `workflow: "Moss Image.json"` for the requested prompt and embed the output markdown image link.',
        maxToolSteps: 8,
        maxAutoContinues: 1,
        forceThinkingBudget: 'off',
        preferredWorkflow: 'Moss Image.json',
        subagentRole: 'MOSS Image',
      };
    case 'zimage':
      return {
        command: '/zimage',
        cleanPrompt: body || 'Generate a fast draft image with ComfyUI Z-Image Turbo.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /zimage (COMFYUI Z-IMAGE TURBO) ===\n' +
          'Immediately call `comfyui` with `workflow: "z-image.json"` (9-step rapid draft) and embed the output markdown image link.',
        maxToolSteps: 8,
        maxAutoContinues: 1,
        forceThinkingBudget: 'off',
        preferredWorkflow: 'z-image.json',
        subagentRole: 'Z-Image Turbo',
      };
    case 'krea':
      return {
        command: '/krea',
        cleanPrompt: body || 'Generate an image with ComfyUI Krea 2 Spice Turbo.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /krea (COMFYUI KREA 2 SPICE) ===\n' +
          'Immediately call `comfyui` with `workflow: "Famegrid Krea 2 Spice V2 - Simplified.json"` and embed the output markdown image link.',
        maxToolSteps: 8,
        maxAutoContinues: 1,
        forceThinkingBudget: 'off',
        preferredWorkflow: 'Famegrid Krea 2 Spice V2 - Simplified.json',
        subagentRole: 'Krea 2 Spice',
      };
    case 'h3':
      return {
        command: '/h3',
        cleanPrompt: body || 'Generate image or video using ComfyUI MiniMax H3.',
        modeDirective:
          '=== SLASH COMMAND ACTIVE: /h3 (COMFYUI MINIMAX H3) ===\n' +
          'Immediately call `comfyui` with `workflow: "H3 Image Easy Workflow.json"` (or `MiniMax H3 Video` if video/animation is requested) and embed the output link.',
        maxToolSteps: 8,
        maxAutoContinues: 1,
        forceThinkingBudget: 'off',
        preferredWorkflow: 'H3 Image Easy Workflow.json',
        subagentRole: 'MiniMax H3',
      };
    default:
      return {
        command: null,
        cleanPrompt: rawPrompt,
        modeDirective: '',
        maxToolSteps: 32,
        maxAutoContinues: 5,
        subagentRole: 'Autonomous Engineer',
      };
  }
}
