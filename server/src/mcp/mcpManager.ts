import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { LlamaMoESidecar } from '../tabby/llamaSidecar.js';

export interface McpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string; // For Streamable HTTP / SSE transport
  headers?: Record<string, string>;
  transport?: 'stdio' | 'sse' | 'http';
  enabled?: boolean;
}

export interface McpToolDefinition {
  name: string;
  serverName: string;
  description: string;
  inputSchema: Record<string, any>;
}

export interface McpServerStatus {
  name: string;
  transport: 'stdio' | 'sse' | 'http';
  command: string;
  args: string[];
  env?: Record<string, string>;
  headers?: Record<string, string>;
  enabled: boolean;
  status: 'connected' | 'ready' | 'disabled' | 'error';
  toolsCount: number;
  tools: McpToolDefinition[];
  instructions?: string;
  lastCheckedAt: string;
}

export interface McpToolCallResult {
  content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
  isError?: boolean;
  outputText: string;
}

interface PersistentMcpSession {
  child: ChildProcessWithoutNullStreams;
  nextId: number;
  initialized: boolean;
  initPromise: Promise<void> | null;
  buffer: string;
  stderrLines: string[];
  pending: Map<number, { resolve: (msg: any) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }>;
}

interface HttpMcpSession {
  sessionId?: string;
  initialized: boolean;
  nextId: number;
}

export class McpClientManager {
  private localConfigPath: string;
  private globalConfigPath: string;
  private toggleStatePath: string;
  private servers = new Map<string, McpServerStatus>();
  private sessions = new Map<string, PersistentMcpSession>();
  private httpSessions = new Map<string, HttpMcpSession>();

  constructor(repoRoot: string) {
    this.localConfigPath = path.join(repoRoot, 'mcp_config.json');
    this.globalConfigPath = path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
    this.toggleStatePath = path.join(repoRoot, '.runtime', 'mcp-toggle-state.json');
    this.loadConfig();
  }

  private readToggleOverrides(): Record<string, boolean> {
    try {
      if (fs.existsSync(this.toggleStatePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.toggleStatePath, 'utf-8'));
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch {}
    return {};
  }

  private writeToggleOverrides(): void {
    try {
      fs.mkdirSync(path.dirname(this.toggleStatePath), { recursive: true });
      const state: Record<string, boolean> = {};
      for (const [name, srv] of this.servers.entries()) {
        state[name] = srv.enabled;
      }
      fs.writeFileSync(this.toggleStatePath, JSON.stringify(state, null, 2));
    } catch (err) {
      console.warn('[McpClientManager] Failed to persist toggle state:', err);
    }
  }

  /**
   * Loads and merges MCP configurations from both workspace and global LocalGravity config.
   */
  public loadConfig(): McpServerStatus[] {
    this.servers.clear();

    const configsToLoad = [
      { path: this.globalConfigPath, source: 'global' },
      { path: this.localConfigPath, source: 'local' },
    ];

    const toggleOverrides = this.readToggleOverrides();

    for (const src of configsToLoad) {
      if (!fs.existsSync(src.path)) continue;

      try {
        const raw = JSON.parse(fs.readFileSync(src.path, 'utf-8'));
        const mcpServers: Record<string, McpServerConfig> = raw.mcpServers || {};

        for (const [name, cfg] of Object.entries(mcpServers)) {
          const transport: 'stdio' | 'sse' | 'http' = cfg.url
            ? cfg.transport === 'sse'
              ? 'sse'
              : 'http'
            : cfg.transport || 'stdio';
          const enabled =
            typeof toggleOverrides[name] === 'boolean'
              ? toggleOverrides[name]
              : cfg.enabled !== false;
          const defaultTools = this.getDefaultToolsForServer(name);

          this.servers.set(name, {
            name,
            transport,
            command: cfg.command || cfg.url || '',
            args: cfg.args || [],
            env: cfg.env,
            headers: cfg.headers,
            enabled,
            status: enabled ? 'ready' : 'disabled',
            toolsCount: defaultTools.length,
            tools: defaultTools,
            lastCheckedAt: new Date().toISOString(),
          });
        }
      } catch (err) {
        console.error(`[McpClientManager] Failed to parse ${src.path}:`, err);
      }
    }

    return this.listServers();
  }

  private getDefaultToolsForServer(serverName: string): McpToolDefinition[] {
    if (serverName.includes('playwright')) {
      return [
        {
          name: 'browser_navigate',
          serverName,
          description: 'Navigate browser to a URL.',
          inputSchema: {
            type: 'object',
            properties: { url: { type: 'string', description: 'Target URL' } },
            required: ['url'],
          },
        },
        {
          name: 'browser_click',
          serverName,
          description: 'Click an element on the page.',
          inputSchema: {
            type: 'object',
            properties: {
              element: { type: 'string', description: 'Human-readable element description' },
              ref: { type: 'string', description: 'Exact target element reference from snapshot' },
            },
            required: ['element', 'ref'],
          },
        },
        {
          name: 'browser_type',
          serverName,
          description: 'Type text into an editable element.',
          inputSchema: {
            type: 'object',
            properties: {
              element: { type: 'string' },
              ref: { type: 'string' },
              text: { type: 'string' },
            },
            required: ['element', 'ref', 'text'],
          },
        },
        {
          name: 'browser_snapshot',
          serverName,
          description: 'Capture accessibility snapshot of the current page.',
          inputSchema: {
            type: 'object',
            properties: {},
          },
        },
        {
          name: 'browser_take_screenshot',
          serverName,
          description: 'Take a screenshot of the current page.',
          inputSchema: {
            type: 'object',
            properties: { filename: { type: 'string' }, fullPage: { type: 'boolean' } },
          },
        },
      ];
    }

    if (serverName.includes('puppeteer')) {
      return [
        {
          name: 'puppeteer_navigate',
          serverName,
          description: 'Navigate headless browser to a URL.',
          inputSchema: {
            type: 'object',
            properties: { url: { type: 'string', description: 'Target URL' } },
            required: ['url'],
          },
        },
        {
          name: 'puppeteer_screenshot',
          serverName,
          description: 'Capture screenshot of current browser viewport.',
          inputSchema: {
            type: 'object',
            properties: { name: { type: 'string' }, selector: { type: 'string' } },
          },
        },
        {
          name: 'puppeteer_click',
          serverName,
          description: 'Click an element matching selector.',
          inputSchema: {
            type: 'object',
            properties: { selector: { type: 'string' } },
            required: ['selector'],
          },
        },
        {
          name: 'puppeteer_fill',
          serverName,
          description: 'Fill an input element.',
          inputSchema: {
            type: 'object',
            properties: { selector: { type: 'string' }, value: { type: 'string' } },
            required: ['selector', 'value'],
          },
        },
        {
          name: 'puppeteer_evaluate',
          serverName,
          description: 'Execute JavaScript code in browser console context.',
          inputSchema: {
            type: 'object',
            properties: { script: { type: 'string' } },
            required: ['script'],
          },
        },
      ];
    }

    if (serverName.includes('comfy')) {
      return [
        {
          name: 'run_workflow',
          serverName,
          description: 'Run a ComfyUI workflow JSON file using workflow_path.',
          inputSchema: {
            type: 'object',
            properties: {
              workflow_path: { type: 'string', description: 'Path to workflow JSON file' },
              wait: { type: 'boolean', description: 'Wait for completion (default true)' },
            },
            required: ['workflow_path'],
          },
        },
        {
          name: 'generate_image',
          serverName,
          description: 'Generate an image with ComfyUI using text prompt.',
          inputSchema: {
            type: 'object',
            properties: { prompt: { type: 'string' }, negative_prompt: { type: 'string' } },
            required: ['prompt'],
          },
        },
        {
          name: 'fetch_outputs',
          serverName,
          description: 'Fetch generated image outputs from ComfyUI.',
          inputSchema: {
            type: 'object',
            properties: { prompt_id: { type: 'string' } },
          },
        },
        {
          name: 'system_stats',
          serverName,
          description: 'Get live ComfyUI GPU/VRAM and system stats.',
          inputSchema: { type: 'object', properties: {} },
        },
      ];
    }

    if (serverName.includes('memory')) {
      return [
        {
          name: 'create_entities',
          serverName,
          description: 'Create multiple new entities in the knowledge graph.',
          inputSchema: {
            type: 'object',
            properties: { entities: { type: 'array', items: { type: 'object' } } },
            required: ['entities'],
          },
        },
        {
          name: 'create_relations',
          serverName,
          description: 'Create relations between entities in the knowledge graph.',
          inputSchema: {
            type: 'object',
            properties: { relations: { type: 'array', items: { type: 'object' } } },
            required: ['relations'],
          },
        },
        {
          name: 'add_observations',
          serverName,
          description: 'Add new observations to existing entities in the knowledge graph.',
          inputSchema: {
            type: 'object',
            properties: {
              observations: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    entityName: { type: 'string' },
                    contents: { type: 'array', items: { type: 'string' } },
                  },
                  required: ['entityName', 'contents'],
                },
              },
            },
            required: ['observations'],
          },
        },
        {
          name: 'read_graph',
          serverName,
          description: 'Read the complete knowledge graph.',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'search_nodes',
          serverName,
          description: 'Search the knowledge graph for entities matching query.',
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
          },
        },
        {
          name: 'open_nodes',
          serverName,
          description: 'Retrieve specific entities by exact name.',
          inputSchema: {
            type: 'object',
            properties: { names: { type: 'array', items: { type: 'string' } } },
            required: ['names'],
          },
        },
      ];
    }

    if (serverName.includes('fetch')) {
      return [
        {
          name: 'fetch',
          serverName,
          description: 'Fetch a web page and convert its content to clean markdown.',
          inputSchema: {
            type: 'object',
            properties: {
              url: { type: 'string', description: 'URL to fetch' },
              max_length: { type: 'number', description: 'Max characters to return' },
              start_index: { type: 'number' },
            },
            required: ['url'],
          },
        },
      ];
    }

    if (serverName.includes('sqlite')) {
      return [
        {
          name: 'read_query',
          serverName,
          description: 'Execute a SELECT SQL query against SQLite database.',
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
          },
        },
        {
          name: 'list_tables',
          serverName,
          description: 'List all tables in SQLite database.',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'describe_table',
          serverName,
          description: 'Get schema for a table in SQLite database.',
          inputSchema: {
            type: 'object',
            properties: { table_name: { type: 'string' } },
            required: ['table_name'],
          },
        },
      ];
    }

    if (serverName.includes('unity')) {
      return [
        {
          name: 'manage_scene',
          serverName,
          description: 'Manage Unity scenes (get_active, get_hierarchy, load, save).',
          inputSchema: {
            type: 'object',
            properties: {
              action: { type: 'string', description: 'get_active, get_hierarchy, load, save' },
              page_size: { type: 'number' },
            },
            required: ['action'],
          },
        },
        {
          name: 'manage_gameobject',
          serverName,
          description: 'Create, modify, delete, duplicate, or move GameObjects.',
          inputSchema: {
            type: 'object',
            properties: {
              action: { type: 'string', description: 'create, modify, delete, duplicate' },
              name: { type: 'string' },
              primitive_type: { type: 'string' },
            },
            required: ['action'],
          },
        },
        {
          name: 'manage_material',
          serverName,
          description: 'Create and modify Unity materials and shader properties.',
          inputSchema: {
            type: 'object',
            properties: { action: { type: 'string' }, material_path: { type: 'string' } },
            required: ['action'],
          },
        },
        {
          name: 'manage_components',
          serverName,
          description: 'Add, remove, or set properties on GameObject components.',
          inputSchema: {
            type: 'object',
            properties: { action: { type: 'string' }, target: { type: 'string' }, component_type: { type: 'string' } },
            required: ['action'],
          },
        },
        {
          name: 'manage_editor',
          serverName,
          description: 'Control or query Unity Editor state (telemetry_status, play, pause, stop).',
          inputSchema: {
            type: 'object',
            properties: { action: { type: 'string' } },
            required: ['action'],
          },
        },
        {
          name: 'manage_asset',
          serverName,
          description: 'Search, create, import, or modify Unity assets.',
          inputSchema: {
            type: 'object',
            properties: { action: { type: 'string' }, path: { type: 'string' } },
            required: ['action'],
          },
        },
        {
          name: 'create_script',
          serverName,
          description: 'Create a C# script at an Assets-relative path.',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' }, contents: { type: 'string' } },
            required: ['path', 'contents'],
          },
        },
        {
          name: 'execute_code',
          serverName,
          description: 'Execute C# code inside the running Unity Editor.',
          inputSchema: {
            type: 'object',
            properties: { code: { type: 'string' } },
            required: ['code'],
          },
        },
        {
          name: 'read_console',
          serverName,
          description: 'Read or clear Unity Editor console logs.',
          inputSchema: {
            type: 'object',
            properties: { action: { type: 'string' }, count: { type: 'number' } },
          },
        },
        {
          name: 'find_gameobjects',
          serverName,
          description: 'Search GameObjects in the active Unity scene.',
          inputSchema: {
            type: 'object',
            properties: { search_term: { type: 'string' }, search_method: { type: 'string' } },
          },
        },
        {
          name: 'set_active_instance',
          serverName,
          description: 'Set the active Unity Editor instance for this session.',
          inputSchema: {
            type: 'object',
            properties: { instance: { type: 'string' } },
            required: ['instance'],
          },
        },
        {
          name: 'read_resource',
          serverName,
          description: 'Read a Unity MCP resource URI (e.g. mcpforunity://instances).',
          inputSchema: {
            type: 'object',
            properties: { uri: { type: 'string', description: 'MCP resource URI' } },
            required: ['uri'],
          },
        },
        {
          name: 'list_resources',
          serverName,
          description: 'List available MCP resource URIs on the server.',
          inputSchema: { type: 'object', properties: {} },
        },
      ];
    }

    if (serverName.includes('godot')) {
      return [
        {
          name: 'get_godot_version',
          serverName,
          description: 'Get the installed Godot Engine version.',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'list_projects',
          serverName,
          description: 'Find Godot projects under a directory.',
          inputSchema: {
            type: 'object',
            properties: { directory: { type: 'string' } },
            required: ['directory'],
          },
        },
        {
          name: 'get_project_info',
          serverName,
          description: 'Inspect structure and settings of a Godot project.',
          inputSchema: {
            type: 'object',
            properties: { projectPath: { type: 'string' } },
            required: ['projectPath'],
          },
        },
        {
          name: 'create_scene',
          serverName,
          description: 'Create a new Godot .tscn scene with a root node type.',
          inputSchema: {
            type: 'object',
            properties: { projectPath: { type: 'string' }, scenePath: { type: 'string' }, rootNodeType: { type: 'string' } },
            required: ['projectPath', 'scenePath'],
          },
        },
        {
          name: 'add_node',
          serverName,
          description: 'Add a node to an existing Godot scene.',
          inputSchema: {
            type: 'object',
            properties: {
              projectPath: { type: 'string' },
              scenePath: { type: 'string' },
              nodeType: { type: 'string' },
              nodeName: { type: 'string' },
            },
            required: ['projectPath', 'scenePath', 'nodeType', 'nodeName'],
          },
        },
        {
          name: 'save_scene',
          serverName,
          description: 'Save changes to a Godot scene file.',
          inputSchema: {
            type: 'object',
            properties: { projectPath: { type: 'string' }, scenePath: { type: 'string' } },
            required: ['projectPath', 'scenePath'],
          },
        },
        {
          name: 'launch_editor',
          serverName,
          description: 'Launch Godot Editor for a project.',
          inputSchema: {
            type: 'object',
            properties: { projectPath: { type: 'string' } },
            required: ['projectPath'],
          },
        },
        {
          name: 'run_project',
          serverName,
          description: 'Run a Godot project and capture output.',
          inputSchema: {
            type: 'object',
            properties: { projectPath: { type: 'string' } },
            required: ['projectPath'],
          },
        },
        {
          name: 'get_debug_output',
          serverName,
          description: 'Fetch captured debug output from the running Godot project.',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'stop_project',
          serverName,
          description: 'Stop the currently running Godot project.',
          inputSchema: { type: 'object', properties: {} },
        },
      ];
    }

    if (serverName.includes('unreal')) {
      return [
        {
          name: 'set_unreal_engine_path',
          serverName,
          description: 'Set the active Unreal Engine installation path.',
          inputSchema: {
            type: 'object',
            properties: { enginePath: { type: 'string' } },
            required: ['enginePath'],
          },
        },
        {
          name: 'set_unreal_project_path',
          serverName,
          description: 'Set the active Unreal .uproject file or directory.',
          inputSchema: {
            type: 'object',
            properties: { projectPath: { type: 'string' } },
            required: ['projectPath'],
          },
        },
        {
          name: 'editor_project_info',
          serverName,
          description: 'Get metadata for the connected Unreal project.',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'editor_get_map_info',
          serverName,
          description: 'Get info about the currently open Unreal level/map.',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'editor_get_world_outliner',
          serverName,
          description: 'List actors in the active Unreal World Outliner.',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'editor_list_assets',
          serverName,
          description: 'List assets in the Unreal project content browser.',
          inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
        },
        {
          name: 'editor_create_object',
          serverName,
          description: 'Spawn or create an object/actor in the Unreal level.',
          inputSchema: {
            type: 'object',
            properties: { object_class: { type: 'string' }, object_name: { type: 'string' }, location: { type: 'object' } },
            required: ['object_class', 'object_name'],
          },
        },
        {
          name: 'editor_update_object',
          serverName,
          description: 'Modify transform or properties of an Unreal actor.',
          inputSchema: {
            type: 'object',
            properties: { actor_name: { type: 'string' }, properties: { type: 'object' } },
            required: ['actor_name'],
          },
        },
        {
          name: 'editor_delete_object',
          serverName,
          description: 'Delete an actor from the active Unreal level.',
          inputSchema: {
            type: 'object',
            properties: { actor_name: { type: 'string' } },
            required: ['actor_name'],
          },
        },
        {
          name: 'editor_run_python',
          serverName,
          description: 'Execute Python code inside the live Unreal Editor.',
          inputSchema: {
            type: 'object',
            properties: { code: { type: 'string' } },
            required: ['code'],
          },
        },
        {
          name: 'editor_console_command',
          serverName,
          description: 'Run an Unreal console command in the Editor.',
          inputSchema: {
            type: 'object',
            properties: { command: { type: 'string' } },
            required: ['command'],
          },
        },
        {
          name: 'editor_take_screenshot',
          serverName,
          description: 'Capture a screenshot from the Unreal Editor viewport.',
          inputSchema: { type: 'object', properties: {} },
        },
      ];
    }

    return [
      {
        name: `mcp_${serverName.replace(/[^a-zA-Z0-9_]/g, '_')}_invoke`,
        serverName,
        description: `Invoke tool on MCP server ${serverName}`,
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string' },
            payload: { type: 'object' },
          },
        },
      },
    ];
  }

  private killChildProcessTree(child: ChildProcessWithoutNullStreams): void {
    try {
      if (process.platform === 'win32' && child.pid) {
        spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], {
          windowsHide: true,
          stdio: 'ignore',
        });
      } else {
        child.kill('SIGTERM');
      }
    } catch {}
  }

  private evictStdioSession(serverName: string, reason = 'Evicted MCP stdio session'): void {
    const sess = this.sessions.get(serverName);
    if (!sess) return;
    this.sessions.delete(serverName);
    for (const [, p] of sess.pending.entries()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    sess.pending.clear();
    this.killChildProcessTree(sess.child);
  }

  public dispose(): void {
    for (const serverName of Array.from(this.sessions.keys())) {
      this.evictStdioSession(serverName, 'McpClientManager disposed');
    }
    this.httpSessions.clear();
  }

  /**
   * Executes an MCP tool via live JSON-RPC 2.0 `tools/call`.
   */
  public async callMcpTool(
    serverName: string,
    toolName: string,
    toolArgs: Record<string, any>,
    timeoutMs = 30000,
    abortSignal?: AbortSignal
  ): Promise<McpToolCallResult> {
    if (abortSignal?.aborted) {
      return {
        content: [],
        isError: true,
        outputText: 'Tool execution aborted by user.',
      };
    }

    let srv = this.servers.get(serverName);

    // If exact name didn't match, attempt normalized fuzzy lookup (e.g. unity_mcp -> unity-mcp)
    if (!srv) {
      const normReq = serverName.toLowerCase().replace(/[-_\s]+/g, '');
      for (const [k, v] of this.servers.entries()) {
        const normKey = k.toLowerCase().replace(/[-_\s]+/g, '');
        if (normKey === normReq || normReq.includes(normKey) || normKey.includes(normReq)) {
          srv = v;
          break;
        }
      }
    }

    if (!srv) {
      return {
        content: [],
        isError: true,
        outputText: `Error: MCP server "${serverName}" is not configured in mcp_config.json. Available: ${Array.from(this.servers.keys()).join(', ')}`,
      };
    }

    if (!srv.enabled) {
      return {
        content: [],
        isError: true,
        outputText: `Error: MCP server "${serverName}" is currently disabled. Toggle it in Settings or via /api/mcp/toggle.`,
      };
    }

    // Strip mcp_<serverName>_ prefix if present (supporting both hyphen and underscore variants)
    const escapedName = srv.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[-_]/g, '[-_]');
    let cleanToolName = toolName
      .replace(new RegExp(`^mcp_${escapedName}_`, 'i'), '')
      .replace(/^mcp_/, '');
    let effectiveToolArgs = toolArgs || {};

    // Unwrap lazy placeholder stub tool calls (e.g. mcp_unity_mcp_invoke({ action: "...", payload: {...} }))
    if (/(?:^|_)invoke$/i.test(cleanToolName)) {
      const delegatedAction = String(
        effectiveToolArgs.action ?? effectiveToolArgs.tool ?? effectiveToolArgs.tool_name ?? ''
      ).trim();
      if (!delegatedAction || /^(?:list[_-]?tools|tools\/list|help)$/i.test(delegatedAction)) {
        cleanToolName = 'list_tools';
      } else {
        cleanToolName = delegatedAction;
        const inner = effectiveToolArgs.payload ?? effectiveToolArgs.arguments ?? effectiveToolArgs.args;
        effectiveToolArgs = inner && typeof inner === 'object' ? inner : {};
      }
    }

    // Intercept LLM discovery calls (list_tools / tools/list / discover_tools) so they never fail with "Unknown tool"
    if (/^(?:list[_-]?tools|tools\/list|get[_-]?tools|discover[_-]?tools)$/i.test(cleanToolName)) {
      if (srv.transport === 'stdio' && srv.command) {
        try {
          await this.getOrCreatePersistentSession(srv, Math.min(timeoutMs, 15000));
        } catch (err: any) {
          return {
            content: [],
            isError: true,
            outputText: `Failed to connect to MCP server "${srv.name}" to list tools: ${err?.message || String(err)}`,
          };
        }
      } else if ((srv.transport === 'http' || srv.transport === 'sse') && srv.command) {
        await this.refreshServerTools(srv.name);
      }
      const lines = srv.tools.map((t) => {
        const desc = (t.description || '').replace(/\s+/g, ' ').trim().slice(0, 140);
        return `- ${t.name}${desc ? `: ${desc}` : ''}`;
      });
      const text =
        lines.length > 0
          ? `Available tools on MCP server "${srv.name}" (${srv.tools.length}):\n${lines.join('\n')}`
          : `MCP server "${srv.name}" reported 0 tools.`;
      return {
        content: [{ type: 'text', text }],
        isError: false,
        outputText: text,
      };
    }

    // Intercept MCP resource discovery (`list_resources` / `resources/list`)
    if (/^(?:list[_-]?resources|resources\/list)$/i.test(cleanToolName)) {
      try {
        const rpcTimeout = Math.min(timeoutMs, 15000);
        let msg: any = null;
        if (srv.transport === 'stdio' && srv.command) {
          msg = await this.executeStdioRpc(srv, 'resources/list', {}, rpcTimeout, abortSignal);
        } else if ((srv.transport === 'http' || srv.transport === 'sse') && srv.command) {
          await this.ensureHttpSessionInitialized(srv, rpcTimeout);
          msg = await this.sendHttpJsonRpc(srv, 'resources/list', {}, rpcTimeout);
        } else {
          return {
            content: [],
            isError: true,
            outputText: `Transport ${srv.transport} for ${srv.name} does not support listing resources.`,
          };
        }
        if (msg?.error) {
          const text = `MCP server "${srv.name}" returned no resources (${msg.error.message || `code ${msg.error.code}`}).`;
          return { content: [{ type: 'text', text }], isError: false, outputText: text };
        }
        const resources = Array.isArray(msg?.result?.resources) ? msg.result.resources : [];
        if (resources.length === 0) {
          const text = `MCP server "${srv.name}" reported 0 resources.`;
          return { content: [{ type: 'text', text }], isError: false, outputText: text };
        }
        const lines = resources.map((r: any) => {
          const desc = String(r.description || '').replace(/\s+/g, ' ').trim().slice(0, 140);
          const namePart = r.name && r.name !== r.uri ? ` (${r.name})` : '';
          return `- ${r.uri}${namePart}${desc ? `: ${desc}` : ''}`;
        });
        const text = `Available resources on MCP server "${srv.name}" (${resources.length}):\n${lines.join('\n')}`;
        return { content: [{ type: 'text', text }], isError: false, outputText: text };
      } catch (err: any) {
        return {
          content: [],
          isError: true,
          outputText: `Failed to list resources on MCP server "${srv.name}": ${err?.message || String(err)}`,
        };
      }
    }

    // Intercept MCP resource reads (`read_resource` / `resources/read` and Unity `list_instances`)
    const isUnityInstanceAlias =
      srv.name.toLowerCase().includes('unity') &&
      /^(?:list[_-]?instances|get[_-]?instances)$/i.test(cleanToolName);
    if (/^(?:read[_-]?resource|resources\/read)$/i.test(cleanToolName) || isUnityInstanceAlias) {
      let uri = String(
        effectiveToolArgs.uri ?? effectiveToolArgs.resource ?? effectiveToolArgs.path ?? ''
      ).trim();
      if (!uri && isUnityInstanceAlias) {
        uri = 'mcpforunity://instances';
      }
      if (!uri) {
        return {
          content: [],
          isError: true,
          outputText:
            'Missing resource uri for read_resource (e.g. {"uri": "mcpforunity://instances"}). Call list_resources to see valid URIs.',
        };
      }
      try {
        const rpcTimeout = Math.min(timeoutMs, 15000);
        let msg: any = null;
        if (srv.transport === 'stdio' && srv.command) {
          msg = await this.executeStdioRpc(srv, 'resources/read', { uri }, rpcTimeout, abortSignal);
        } else if ((srv.transport === 'http' || srv.transport === 'sse') && srv.command) {
          await this.ensureHttpSessionInitialized(srv, rpcTimeout);
          msg = await this.sendHttpJsonRpc(srv, 'resources/read', { uri }, rpcTimeout);
        } else {
          return {
            content: [],
            isError: true,
            outputText: `Transport ${srv.transport} for ${srv.name} does not support reading resources.`,
          };
        }
        if (msg?.error) {
          return {
            content: [],
            isError: true,
            outputText: `MCP Error (${msg.error.code}): ${msg.error.message}`,
          };
        }
        const contents = Array.isArray(msg?.result?.contents) ? msg.result.contents : [];
        const parts: string[] = [];
        for (const item of contents) {
          if (typeof item?.text === 'string' && item.text.trim()) {
            parts.push(item.text);
          } else if (typeof item?.blob === 'string') {
            parts.push(`[Binary resource ${item.mimeType || 'application/octet-stream'} (${item.blob.length} chars base64)]`);
          }
        }
        const text =
          parts.length > 0
            ? parts.join('\n')
            : JSON.stringify(msg?.result ?? { uri, contents: [] }, null, 2);
        return {
          content: [{ type: 'text', text }],
          isError: false,
          outputText: text,
        };
      } catch (err: any) {
        return {
          content: [],
          isError: true,
          outputText: `Failed to read MCP resource "${uri}" on "${srv.name}": ${err?.message || String(err)}`,
        };
      }
    }

    const longRunningTools = new Set([
      'run_workflow',
      'run_template',
      'generate_image',
      'partner_generate',
      'job',
      'download_model',
      'download',
      'install_node',
      'fetch_outputs',
      'launch_comfyui',
      'update_comfyui',
      'switch_comfyui_version',
    ]);
    const effectiveTimeout =
      timeoutMs === 30000 && longRunningTools.has(cleanToolName) ? 300000 : timeoutMs;

    const needsGpuHandoff =
      srv.name.toLowerCase().includes('comfy') &&
      (cleanToolName === 'run_workflow' ||
        cleanToolName === 'run_template' ||
        cleanToolName === 'generate_image');

    const invokeTransport = () => {
      if (srv.transport === 'stdio' && srv.command) {
        return this.executeStdioToolCall(srv, cleanToolName, effectiveToolArgs, effectiveTimeout, abortSignal);
      }
      if ((srv.transport === 'http' || srv.transport === 'sse') && srv.command) {
        return this.executeHttpToolCall(srv, cleanToolName, effectiveToolArgs, effectiveTimeout, abortSignal);
      }
      return Promise.resolve({
        content: [],
        isError: true,
        outputText: `Transport ${srv.transport} for ${serverName} is not configured with a valid command or URL.`,
      });
    };

    if (needsGpuHandoff) {
      const effectiveArgs = { ...effectiveToolArgs, wait: true };
      const sidecar = LlamaMoESidecar.getInstance();
      const prevProfile = sidecar.getActiveProfile();
      const wasStrataActive = await sidecar.isHealthy();
      let isGoogleProvider = false;
      try {
        const providerCfgPath = path.join(path.dirname(this.localConfigPath), '.runtime', 'brain-provider.json');
        if (fs.existsSync(providerCfgPath)) {
          const parsed = JSON.parse(fs.readFileSync(providerCfgPath, 'utf-8'));
          isGoogleProvider = parsed?.provider === 'google_ai_studio';
        }
      } catch {}
      if (wasStrataActive) {
        await sidecar.offloadFromGpu('comfy_mcp');
      }
      try {
        if (srv.transport === 'stdio' && srv.command) {
          return await this.executeStdioToolCall(srv, cleanToolName, effectiveArgs, effectiveTimeout, abortSignal);
        }
        if ((srv.transport === 'http' || srv.transport === 'sse') && srv.command) {
          return await this.executeHttpToolCall(srv, cleanToolName, effectiveArgs, effectiveTimeout, abortSignal);
        }
      } finally {
        try {
          await fetch('http://127.0.0.1:8188/free', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ unload_models: true, free_memory: true }),
            signal: AbortSignal.timeout(5000),
          });
        } catch {}
        if (!isGoogleProvider && wasStrataActive) {
          await sidecar.ensureRunning(prevProfile);
        }
      }
    }

    return invokeTransport();
  }

  private async getOrCreatePersistentSession(srv: McpServerStatus, timeoutMs: number): Promise<PersistentMcpSession> {
    const existing = this.sessions.get(srv.name);
    if (existing) {
      if (!existing.child.killed && existing.child.exitCode === null) {
        if (existing.initPromise) {
          await existing.initPromise;
          if (existing.initialized && this.sessions.get(srv.name) === existing) {
            return existing;
          }
        } else if (existing.initialized) {
          return existing;
        }
      }
      this.evictStdioSession(srv.name, 'Evicting uninitialized or dead MCP session');
    }

    const env = {
      ...process.env,
      ...(srv.env || {}),
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
    };

    let cmd = srv.command;
    const args = [...srv.args];
    const isCmdOrBat = cmd.endsWith('.cmd') || cmd.endsWith('.bat');
    const useShell = process.platform === 'win32' && isCmdOrBat;
    if (useShell && cmd.includes(' ')) {
      cmd = `"${cmd}"`;
    }

    const child = spawn(cmd, args, {
      shell: useShell,
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
      windowsHide: true,
    });

    const session: PersistentMcpSession = {
      child,
      nextId: 1,
      initialized: false,
      initPromise: null,
      buffer: '',
      stderrLines: [],
      pending: new Map(),
    };
    this.sessions.set(srv.name, session);

    const failAllPending = (reason: string) => {
      for (const [, p] of session.pending.entries()) {
        clearTimeout(p.timer);
        p.reject(new Error(reason));
      }
      session.pending.clear();
      if (this.sessions.get(srv.name) === session) {
        this.sessions.delete(srv.name);
      }
    };

    child.stderr?.on('data', (chunk) => {
      const lines = chunk.toString().split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        session.stderrLines.push(trimmed.slice(0, 500));
        if (session.stderrLines.length > 50) {
          session.stderrLines.shift();
        }
      }
    });

    child.stdout.on('data', (chunk) => {
      session.buffer += chunk.toString();
      const lines = session.buffer.split('\n');
      session.buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const msg = JSON.parse(trimmed);
          if (msg.id !== undefined && session.pending.has(msg.id)) {
            const p = session.pending.get(msg.id)!;
            session.pending.delete(msg.id);
            clearTimeout(p.timer);
            p.resolve(msg);
          }
        } catch {}
      }
    });

    child.on('error', (err) => {
      srv.status = 'error';
      failAllPending(`MCP server ${srv.name} error: ${err.message}`);
    });

    child.on('close', (code) => {
      srv.status = !srv.enabled ? 'disabled' : code === 0 ? 'ready' : 'error';
      failAllPending(`MCP server ${srv.name} exited (${code ?? 'null'})`);
    });

    const sendRpc = (method: string, params: any, rpcTimeoutMs: number): Promise<any> => {
      const id = session.nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          session.pending.delete(id);
          reject(new Error(`MCP RPC ${method} timed out after ${rpcTimeoutMs}ms`));
        }, rpcTimeoutMs);
        session.pending.set(id, { resolve, reject, timer });
        try {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        } catch (err: any) {
          session.pending.delete(id);
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    };

    session.initPromise = (async () => {
      try {
        const initMsg = await sendRpc(
          'initialize',
          {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'LocalGravity', version: '2.3.10' },
          },
          Math.min(Math.max(timeoutMs, 1000), 20000)
        );
        if (initMsg?.error) {
          throw new Error(initMsg.error.message || 'MCP initialize error');
        }
        if (typeof initMsg?.result?.instructions === 'string' && initMsg.result.instructions.trim()) {
          srv.instructions = initMsg.result.instructions.trim();
        } else if (!srv.instructions) {
          const diskInstructions = path.join(os.homedir(), '.gemini', 'antigravity', 'mcp', srv.name, 'instructions.md');
          if (fs.existsSync(diskInstructions)) {
            try {
              srv.instructions = fs.readFileSync(diskInstructions, 'utf-8').trim();
            } catch {}
          }
        }
        try {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
        } catch {}
        session.initialized = true;
        srv.status = 'connected';
        srv.lastCheckedAt = new Date().toISOString();

        // Dynamic tools/list discovery (non-fatal; retains legacy default tools if unavailable)
        try {
          const listMsg = await sendRpc('tools/list', {}, Math.min(timeoutMs, 4000));
          const discovered = Array.isArray(listMsg?.result?.tools) ? listMsg.result.tools : [];
          if (discovered.length > 0) {
            srv.tools = discovered.map((t: any) => ({
              name: String(t.name),
              serverName: srv.name,
              description: String(t.description || ''),
              inputSchema: t.inputSchema || { type: 'object', properties: {} },
            }));
            srv.toolsCount = srv.tools.length;
          }
        } catch {}
      } catch (err: any) {
        srv.status = 'error';
        failAllPending(err?.message || `MCP initialize failed for ${srv.name}`);
        this.killChildProcessTree(child);
        throw err;
      }
    })();

    try {
      await session.initPromise;
    } finally {
      session.initPromise = null;
    }
    return session;
  }

  /**
   * Sends a JSON-RPC 2.0 request over a persistent stdio MCP session with abort and timeout handling.
   */
  private async executeStdioRpc(
    srv: McpServerStatus,
    method: string,
    params: Record<string, any>,
    timeoutMs: number,
    abortSignal?: AbortSignal
  ): Promise<any> {
    if (abortSignal?.aborted) {
      throw new Error('Tool execution aborted by user.');
    }
    const label = method === 'tools/call' && params?.name ? `${srv.name}:${params.name}` : `${srv.name}:${method}`;
    const session = await this.getOrCreatePersistentSession(srv, timeoutMs);
    const id = session.nextId++;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        session.pending.delete(id);
        clearTimeout(timer);
        this.evictStdioSession(srv.name, `MCP call ${label} aborted`);
        reject(new Error(`MCP call execution aborted for ${label}`));
      };
      if (abortSignal?.aborted) {
        onAbort();
        return;
      }
      abortSignal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        session.pending.delete(id);
        abortSignal?.removeEventListener('abort', onAbort);
        this.evictStdioSession(srv.name, `MCP call ${label} timed out`);
        reject(new Error(`MCP call timed out after ${timeoutMs}ms for ${label}`));
      }, timeoutMs);

      session.pending.set(id, {
        resolve: (res) => {
          abortSignal?.removeEventListener('abort', onAbort);
          resolve(res);
        },
        reject: (err) => {
          abortSignal?.removeEventListener('abort', onAbort);
          reject(err);
        },
        timer,
      });
      try {
        session.child.stdin.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            method,
            params,
          }) + '\n'
        );
      } catch (err: any) {
        session.pending.delete(id);
        clearTimeout(timer);
        abortSignal?.removeEventListener('abort', onAbort);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private async executeStdioToolCall(
    srv: McpServerStatus,
    toolName: string,
    toolArgs: Record<string, any>,
    timeoutMs: number,
    abortSignal?: AbortSignal
  ): Promise<McpToolCallResult> {
    try {
      const msg = await this.executeStdioRpc(
        srv,
        'tools/call',
        { name: toolName, arguments: toolArgs || {} },
        timeoutMs,
        abortSignal
      );

      if (msg.error) {
        return {
          content: [],
          isError: true,
          outputText: `MCP Error (${msg.error.code}): ${msg.error.message}`,
        };
      }

      const result = msg.result || {};
      return this.formatMcpToolResult(srv, toolName, result);
    } catch (err: any) {
      return {
        content: [],
        isError: true,
        outputText: err?.message || `Failed MCP call ${srv.name}:${toolName}`,
      };
    }
  }

  private async sendHttpJsonRpc(
    srv: McpServerStatus,
    method: string,
    params: Record<string, any> | undefined,
    timeoutMs: number,
    isNotification = false
  ): Promise<any> {
    let sess = this.httpSessions.get(srv.name);
    if (!sess) {
      sess = { initialized: false, nextId: 1 };
      this.httpSessions.set(srv.name, sess);
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(srv.headers || {}),
    };
    if (sess.sessionId) {
      headers['Mcp-Session-Id'] = sess.sessionId;
    }

    const id = isNotification ? undefined : sess.nextId++;
    const bodyPayload: Record<string, any> = {
      jsonrpc: '2.0',
      method,
    };
    if (id !== undefined) bodyPayload.id = id;
    if (params !== undefined) bodyPayload.params = params;

    const resp = await fetch(srv.command, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyPayload),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const newSessionId = resp.headers.get('mcp-session-id');
    if (newSessionId) {
      sess.sessionId = newSessionId;
    }

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`HTTP ${resp.status} from ${srv.name}: ${errText.slice(0, 300)}`);
    }

    if (isNotification || resp.status === 202 || resp.status === 204) {
      return null;
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    const rawText = await resp.text();
    if (!rawText.trim()) return null;

    if (contentType.includes('text/event-stream')) {
      // Parse SSE frames and return the JSON-RPC message matching id (or last data payload)
      let lastParsed: any = null;
      for (const line of rawText.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const jsonPart = trimmed.slice(5).trim();
        if (!jsonPart || jsonPart === '[DONE]') continue;
        try {
          const parsed = JSON.parse(jsonPart);
          lastParsed = parsed;
          if (id !== undefined && parsed.id === id) {
            return parsed;
          }
        } catch {}
      }
      return lastParsed;
    }

    return JSON.parse(rawText);
  }

  private async ensureHttpSessionInitialized(srv: McpServerStatus, timeoutMs: number): Promise<void> {
    const existing = this.httpSessions.get(srv.name);
    if (existing?.initialized) return;

    const initMsg = await this.sendHttpJsonRpc(
      srv,
      'initialize',
      {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'localgravity-brain', version: '2.3.12' },
      },
      Math.min(timeoutMs, 15000)
    );

    if (initMsg?.error) {
      throw new Error(`MCP initialize error for ${srv.name}: ${initMsg.error.message}`);
    }

    const sess = this.httpSessions.get(srv.name);
    if (sess) sess.initialized = true;

    if (typeof initMsg?.result?.instructions === 'string' && initMsg.result.instructions.trim()) {
      srv.instructions = initMsg.result.instructions.trim();
    }

    try {
      await this.sendHttpJsonRpc(srv, 'notifications/initialized', {}, 5000, true);
    } catch {
      // Non-fatal if remote server ignores notification
    }
  }

  public async refreshServerTools(serverName: string): Promise<McpServerStatus | undefined> {
    const srv = this.servers.get(serverName);
    if (!srv || !srv.enabled) return srv;
    if ((srv.transport !== 'http' && srv.transport !== 'sse') || !srv.command) return srv;

    try {
      await this.ensureHttpSessionInitialized(srv, 15000);
      const msg = await this.sendHttpJsonRpc(srv, 'tools/list', {}, 15000);
      if (msg?.result?.tools && Array.isArray(msg.result.tools)) {
        srv.tools = msg.result.tools.map((t: any) => ({
          name: String(t.name),
          serverName: srv.name,
          description: String(t.description || ''),
          inputSchema: t.inputSchema || { type: 'object', properties: {} },
        }));
        srv.toolsCount = srv.tools.length;
        srv.status = 'connected';
        srv.lastCheckedAt = new Date().toISOString();
      }
    } catch (err: any) {
      console.warn(`[McpClientManager] Failed to refresh tools for ${srv.name}:`, err?.message || err);
      srv.status = 'error';
      srv.lastCheckedAt = new Date().toISOString();
    }
    return srv;
  }

  private async executeHttpToolCall(
    srv: McpServerStatus,
    toolName: string,
    toolArgs: Record<string, any>,
    timeoutMs: number,
    abortSignal?: AbortSignal
  ): Promise<McpToolCallResult> {
    try {
      if (abortSignal?.aborted) {
        return {
          content: [],
          isError: true,
          outputText: 'Tool execution aborted by user.',
        };
      }
      await this.ensureHttpSessionInitialized(srv, timeoutMs);
      const msg = await this.sendHttpJsonRpc(
        srv,
        'tools/call',
        { name: toolName, arguments: toolArgs || {} },
        timeoutMs
      );

      if (msg?.error) {
        return {
          content: [],
          isError: true,
          outputText: `MCP Error (${msg.error.code}): ${msg.error.message}`,
        };
      }

      srv.status = 'connected';
      srv.lastCheckedAt = new Date().toISOString();
      return this.formatMcpToolResult(srv, toolName, msg?.result || {});
    } catch (err: any) {
      // Reset session on transport error so next call re-initializes cleanly
      this.httpSessions.delete(srv.name);
      return {
        content: [],
        isError: true,
        outputText: err?.message || `Failed HTTP MCP call ${srv.name}:${toolName}`,
      };
    }
  }

  private formatMcpToolResult(
    srv: McpServerStatus,
    toolName: string,
    result: Record<string, any>
  ): McpToolCallResult {
    const contentList = Array.isArray(result.content) ? result.content : [];
    const textParts: string[] = [];
    const outDir = path.join(path.dirname(this.localConfigPath), '.runtime', 'mcp-outputs');
    for (const c of contentList) {
      if (c?.type === 'image' && typeof c.data === 'string' && c.data.length > 0) {
        try {
          fs.mkdirSync(outDir, { recursive: true });
          const ext = String(c.mimeType || 'image/png').includes('jpeg')
            ? 'jpg'
            : String(c.mimeType || 'image/png').includes('webp')
            ? 'webp'
            : 'png';
          const fileName = `${srv.name}-${toolName}-${Date.now()}.${ext}`;
          const outFile = path.join(outDir, fileName);
          fs.writeFileSync(outFile, Buffer.from(c.data, 'base64'));
          textParts.push(`[MCP Image saved to: ${outFile}](/api/mcp-outputs/${fileName})`);
        } catch {
          textParts.push('[MCP Image returned]');
        }
      } else if (typeof c?.text === 'string') {
        textParts.push(c.text);
      } else {
        textParts.push(JSON.stringify(c));
      }
    }
    let combinedText = textParts.join('\n');
    if (!combinedText && result) {
      combinedText = JSON.stringify(result, null, 2);
    }

    // Mirror any generated local image paths returned in text/JSON so UI can render them inline
    const imgPathRegex =
      /(?:[A-Za-z]:\\|\/)[^"\s<>|?*\r\n]+\.(?:png|jpg|jpeg|webp|gif)/gi;
    const seenPaths = new Set<string>();
    const matches = combinedText.match(imgPathRegex) || [];
    for (const matchedPath of matches) {
      if (seenPaths.has(matchedPath)) continue;
      seenPaths.add(matchedPath);
      const normalized = matchedPath.replace(/\\/g, '/');
      if (normalized.includes('/.runtime/mcp-outputs/')) continue;
      try {
        if (fs.existsSync(matchedPath) && fs.statSync(matchedPath).isFile()) {
          fs.mkdirSync(outDir, { recursive: true });
          const ext = path.extname(matchedPath) || '.png';
          const base = path.basename(matchedPath, ext).replace(/[^a-zA-Z0-9._-]/g, '_');
          const copyName = `${srv.name}-${base}-${Date.now()}${ext}`;
          fs.copyFileSync(matchedPath, path.join(outDir, copyName));
          combinedText += `\n[MCP Image saved to: ${matchedPath}](/api/mcp-outputs/${copyName})`;
        }
      } catch {}
    }
    return {
      content: contentList,
      isError: result.isError || false,
      outputText: combinedText,
    };
  }

  public toggleServer(serverName: string, enabled?: boolean): McpServerStatus | undefined {
    const srv = this.servers.get(serverName);
    if (!srv) return undefined;
    srv.enabled = enabled !== undefined ? enabled : !srv.enabled;
    srv.status = srv.enabled ? 'ready' : 'disabled';
    srv.lastCheckedAt = new Date().toISOString();
    if (!srv.enabled) {
      this.evictStdioSession(serverName, `MCP server ${serverName} disabled`);
      this.httpSessions.delete(serverName);
    }
    this.writeToggleOverrides();
    return srv;
  }

  public listServers(): McpServerStatus[] {
    return Array.from(this.servers.values());
  }

  public listActiveTools(): McpToolDefinition[] {
    const tools: McpToolDefinition[] = [];
    for (const srv of this.servers.values()) {
      if (srv.enabled) {
        tools.push(...srv.tools);
      }
    }
    return tools;
  }

  /**
   * Formats active MCP tools into OpenAI function schema so the LLM can call them directly.
   */
  public exportOpenAiTools(): Array<{
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, any> };
  }> {
    const out: Array<{
      type: 'function';
      function: { name: string; description: string; parameters: Record<string, any> };
    }> = [];

    const compactSchema = (node: any, depth = 0): any => {
      if (!node || typeof node !== 'object') return node;
      if (Array.isArray(node)) return node.slice(0, 20).map((v) => compactSchema(v, depth + 1));
      if (depth > 5) return { type: node.type || 'object' };
      const res: Record<string, any> = {};
      for (const [k, v] of Object.entries(node)) {
        if (k === 'examples' || k === '$schema' || k === 'title') continue;
        if (k === 'description' && typeof v === 'string') {
          const clean = v.replace(/\s+/g, ' ').trim();
          res[k] = clean.length > 140 ? `${clean.slice(0, 137)}...` : clean;
        } else {
          res[k] = compactSchema(v, depth + 1);
        }
      }
      return res;
    };

    // 1. Add direct tool entries for each active MCP server
    for (const srv of this.servers.values()) {
      if (!srv.enabled) continue;
      for (const t of srv.tools) {
        const canonicalName = t.name.startsWith('mcp_') ? t.name : `mcp_${srv.name}_${t.name}`;
        const rawDesc = String(t.description || '').replace(/\s+/g, ' ').trim();
        const shortDesc = rawDesc.length > 220 ? `${rawDesc.slice(0, 217)}...` : rawDesc;
        out.push({
          type: 'function',
          function: {
            name: canonicalName,
            description: `[MCP: ${srv.name}] ${shortDesc}`,
            parameters: compactSchema(t.inputSchema || { type: 'object', properties: {} }),
          },
        });
      }
    }

    // 2. Add universal lazy call_mcp_tool meta-tool (matches LocalGravity!)
    out.push({
      type: 'function',
      function: {
        name: 'call_mcp_tool',
        description:
          'Universal MCP invocation tool (LocalGravity standard). Call any tool from an active MCP server.',
        parameters: {
          type: 'object',
          properties: {
            ServerName: {
              type: 'string',
              description: `Name of the MCP server. Available: ${Array.from(this.servers.keys()).join(', ')}`,
            },
            ToolName: {
              type: 'string',
              description: 'Name of the tool to call on that server.',
            },
            Arguments: {
              type: 'object',
              description: 'Arguments to pass to the MCP tool.',
            },
          },
          required: ['ServerName', 'ToolName', 'Arguments'],
        },
      },
    });

    return out;
  }

  /**
   * Returns active MCP server instructions (from MCP initialize or disk instructions.md)
   * so the agent follows canonical tool workflows (e.g., comfy-mcp template/workflow flows).
   */
  public getServerInstructionsBlock(): string {
    const blocks: string[] = [];
    for (const srv of this.servers.values()) {
      if (!srv.enabled) continue;
      let instr = srv.instructions;
      if (!instr) {
        const diskPath = path.join(
          os.homedir(),
          '.gemini',
          'antigravity',
          'mcp',
          srv.name,
          'instructions.md'
        );
        if (fs.existsSync(diskPath)) {
          try {
            instr = fs.readFileSync(diskPath, 'utf-8').trim();
            srv.instructions = instr;
          } catch {}
        }
      }
      if (instr) {
        const capped = instr.length > 6000 ? `${instr.slice(0, 6000)}\n...[truncated]` : instr;
        blocks.push(`--- MCP Server: ${srv.name} ---\n${capped}`);
      }
    }
    if (blocks.length === 0) return '';
    return `=== ACTIVE MCP SERVER INSTRUCTIONS ===\n${blocks.join('\n\n')}`;
  }
}
