import { create } from 'zustand';
import { ModelTier } from '../types/protocol';

export interface SysRamWarmItem {
  tier: ModelTier;
  modelName: string;
  state: 'cold' | 'warming' | 'warm' | 'vram_active';
  bytesWarmed: number;
  totalBytes: number;
  filesCount: number;
  throughputMBps: number;
  lastWarmedAt: string | null;
}

export interface McpServerStatusItem {
  name: string;
  transport: 'stdio' | 'sse';
  command: string;
  args: string[];
  enabled: boolean;
  status: 'connected' | 'ready' | 'disabled' | 'error';
  toolsCount: number;
}

interface TelemetryState {
  vramUsedGb: number;
  vramTotalGb: number;
  vramPercent: number;
  hostRamUsedGb: number;
  hostRamTotalGb: number;
  hostRamPercent: number;
  gpuUtilization: number;
  cpuUtilization: number;
  rttLatencyMs: number;
  activeTier: ModelTier;
  activeModel: string;
  activeProfile?: string;
  tokensPerSec: number;
  lastGenTokPerSec?: number;
  lastPromptEvalTokPerSec?: number;
  lastPromptTokens?: number;
  lastCompletionTokens?: number;
  lastCacheTokens?: number;
  lastLatencyMs?: number;
  kvBudgetTokens?: number;
  lastSwapDurationMs: number;
  engineType?: 'strata' | 'basalt' | 'llama-server' | 'external';
  loopEnabled?: boolean;
  tabbyConnected: boolean;
  tabbyUrl: string;
  daemonPort: number;
  tabbyPort: number;
  lanUrl: string;
  sysramCache: Record<ModelTier, SysRamWarmItem>;
  mcpServers: McpServerStatusItem[];

  setTelemetry: (data: Partial<TelemetryState>) => void;
  setRttLatency: (ms: number) => void;
  setMcpServers: (servers: McpServerStatusItem[]) => void;
}

export const useTelemetryStore = create<TelemetryState>((set) => ({
  vramUsedGb: 14.8,
  vramTotalGb: 16.0,
  vramPercent: 92,
  hostRamUsedGb: 28.4,
  hostRamTotalGb: 128.0,
  hostRamPercent: 22,
  gpuUtilization: 12,
  cpuUtilization: 8,
  rttLatencyMs: 2,
  activeTier: 'high',
  activeModel: 'qwen4-35b-a3b',
  tokensPerSec: 0,
  kvBudgetTokens: 131072,
  lastSwapDurationMs: 0,
  tabbyConnected: true,
  tabbyUrl: 'http://127.0.0.1:8080',
  daemonPort: 3390,
  tabbyPort: 8080,
  lanUrl: 'http://127.0.0.1:3390',
  sysramCache: {
    low: {
      tier: 'low',
      modelName: 'orchestrator-qwen4-35b-a3b',
      state: 'cold',
      bytesWarmed: 0,
      totalBytes: 0,
      filesCount: 0,
      throughputMBps: 0,
      lastWarmedAt: null,
    },
    medium: {
      tier: 'medium',
      modelName: 'orchestrator-qwen4-35b-a3b',
      state: 'cold',
      bytesWarmed: 0,
      totalBytes: 0,
      filesCount: 0,
      throughputMBps: 0,
      lastWarmedAt: null,
    },
    high: {
      tier: 'high',
      modelName: 'qwen4-35b-a3b',
      state: 'vram_active',
      bytesWarmed: 0,
      totalBytes: 0,
      filesCount: 0,
      throughputMBps: 0,
      lastWarmedAt: null,
    },
    inkling: {
      tier: 'inkling',
      modelName: 'inkling-2-mini-sq-10',
      state: 'cold',
      bytesWarmed: 0,
      totalBytes: 0,
      filesCount: 0,
      throughputMBps: 0,
      lastWarmedAt: null,
    },
    inkling_orch: {
      tier: 'inkling_orch',
      modelName: 'orchestrator-inkling-2-mini',
      state: 'cold',
      bytesWarmed: 0,
      totalBytes: 0,
      filesCount: 0,
      throughputMBps: 0,
      lastWarmedAt: null,
    },
    senior_dev: {
      tier: 'senior_dev',
      modelName: 'senior-dev-14b-qwen4',
      state: 'cold',
      bytesWarmed: 0,
      totalBytes: 0,
      filesCount: 0,
      throughputMBps: 0,
      lastWarmedAt: null,
    },
  },
  mcpServers: [
    {
      name: 'local-fetch',
      transport: 'stdio',
      command: 'uvx',
      args: ['mcp-server-fetch'],
      enabled: true,
      status: 'ready',
      toolsCount: 1,
    },
    {
      name: 'filesystem',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
      enabled: true,
      status: 'ready',
      toolsCount: 2,
    },
  ],

  setTelemetry: (data) => set((state) => ({ ...state, ...data })),
  setRttLatency: (ms) => set({ rttLatencyMs: ms }),
  setMcpServers: (servers) => set({ mcpServers: servers }),
}));
