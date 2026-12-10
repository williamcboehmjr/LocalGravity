import type { BuiltinToolResult, ToolExecutionContext, ToolExec } from './types.js';
import { executeGeminiMediaAction } from './comfyui/geminiMedia.js';

export const nanoBanana = {
  name: 'nano_banana',
  async execute(
    args: Record<string, any>,
    ctx: ToolExecutionContext,
    exec: ToolExec
  ): Promise<BuiltinToolResult> {
    const startMs = performance.now();
    const rawAction = String(args.action || 'image').toLowerCase().trim();
    const mappedAction =
      rawAction === 'video' || rawAction === 'gemini_video' ? 'gemini_video' : 'gemini_image';
    return await executeGeminiMediaAction(mappedAction, args, ctx, exec, startMs);
  },
};
