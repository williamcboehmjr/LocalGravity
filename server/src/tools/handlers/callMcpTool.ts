// Migrated handler: call_mcp_tool (Strangler-Fig extraction from BuiltinToolExecutor).
import type { BuiltinToolHandler } from './types.js';

export const name = 'call_mcp_tool';

export const execute: BuiltinToolHandler = async (args, ctx, exec) => {
  const startMs = performance.now();

  if (!exec.mcp) {
    return {
      stdout: '',
      stderr: 'MCP Client Manager is not available on this server.',
      exitCode: 1,
      durationMs: Math.round(performance.now() - startMs),
    };
  }

  const serverName = String(
    args.ServerName ?? args.server_name ?? args.serverName ?? args.server ?? ''
  ).trim();
  const tName = String(
    args.ToolName ?? args.tool_name ?? args.toolName ?? args.tool ?? args.action ?? ''
  ).trim();
  const rawArgs = args.Arguments ?? args.arguments ?? args.args ?? args.payload ?? {};
  const tArgs = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, any>;

  if (!serverName) {
    const avail = exec.mcp.listServers?.().map((s) => s.name).join(', ') || '';
    return {
      stdout: '',
      stderr: `Missing ServerName for call_mcp_tool. Available MCP servers: ${avail}`,
      exitCode: 1,
      durationMs: Math.round(performance.now() - startMs),
    };
  }

  const effectiveTool = tName || 'list_tools';
  const res = await exec.mcp.callMcpTool(serverName, effectiveTool, tArgs, 30000, ctx.abortSignal);

  return {
    stdout: res.outputText,
    stderr: res.isError ? res.outputText : '',
    exitCode: res.isError ? 1 : 0,
    durationMs: Math.round(performance.now() - startMs),
  };
};
