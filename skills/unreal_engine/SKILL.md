---
name: unreal_engine
description: Drive Unreal Engine 5.8 / 5.9 Preview via the unreal-mcp server (Python Remote Execution), UnrealEditor-Cmd headless CLI, Blueprints, assets, levels, and UnrealBuildTool.
---

# Unreal Engine Skill (UE 5.8 & 5.9 Preview)

## Hard Rule — NEVER Fall Back to HTML/JS Web Games
- When working in an **Unreal Engine conversation** or Unreal project (`.uproject`, `Content/`, `Source/`), **NEVER** fall back to creating a standalone HTML/Canvas/Three.js browser game!
- Always build real Unreal levels, Blueprints, Actors, Materials, or C++ modules using either:
  1. **Live `unreal-mcp` tools** (`mcp_unreal-mcp_*`) when Unreal Editor is open with Remote Execution enabled, OR
  2. **Unreal Headless CLI (`UnrealEditor-Cmd.exe` / `RunUAT.bat`)** when no Unreal Editor is running.

## Installed Paths on This Workstation
- **Unreal Engine 5.8:** `E:\Program Files\Epic Games\UE_5.8`
- **Unreal Engine 5.9 Preview:** `E:\Program Files\Epic Games\UE_5.9`
- **MCP Server:** `unreal-mcp` (`E:\Github\MCP\unreal-mcp\dist\bin.js`)

## Enabling `unreal-mcp` Live Editor Bridge
`unreal-mcp` uses Unreal's built-in Python Remote Execution protocol (no C++ plugin compile required):
1. Open the project in Unreal Editor (5.8 or 5.9 Preview).
2. Enable **Python Editor Script Plugin** under **Edit -> Plugins** (restart Editor if prompted).
3. Enable **Enable Remote Execution** under **Edit -> Project Settings -> Python** (set multicast bind address to `127.0.0.1` for local use).

## LocalGravity Native `unreal-mcp` Tool Names
In LocalGravity, `unreal-mcp` tools are exposed directly with the `mcp_unreal-mcp_` prefix (you can also invoke any unlisted tool via `call_mcp_tool`):
- **Project & Scene Inspection:** `mcp_unreal-mcp_editor_project_info`, `mcp_unreal-mcp_editor_get_map_info`, `mcp_unreal-mcp_editor_get_world_outliner`, `mcp_unreal-mcp_set_unreal_project_path`
- **Assets:** `mcp_unreal-mcp_editor_list_assets`, `mcp_unreal-mcp_editor_search_assets`, `mcp_unreal-mcp_editor_get_asset_info`, `mcp_unreal-mcp_editor_validate_assets`
- **Live Manipulation & Verification:** `mcp_unreal-mcp_editor_create_object`, `mcp_unreal-mcp_editor_update_object`, `mcp_unreal-mcp_editor_delete_object`, `mcp_unreal-mcp_editor_run_python`, `mcp_unreal-mcp_editor_console_command`, `mcp_unreal-mcp_editor_take_screenshot`

### Safe Live-Editor Workflow
1. Verify editor connectivity via `mcp_unreal-mcp_editor_project_info` and inspect `mcp_unreal-mcp_editor_get_map_info` + `mcp_unreal-mcp_editor_get_world_outliner`.
2. Batch Blueprint, material, lighting, and level placement cleanly via `mcp_unreal-mcp_editor_run_python` (using Unreal's `unreal` Python API) or create/update actors via `mcp_unreal-mcp_editor_create_object` / `mcp_unreal-mcp_editor_update_object`.
3. Capture viewport proof with `mcp_unreal-mcp_editor_take_screenshot` or run `mcp_unreal-mcp_editor_validate_assets`.

## When No Unreal Editor Is Running (Headless CLI)
If `mcp_unreal-mcp_*` reports no active Unreal Editor connection:
1. Run Python automation scripts headless with `Start-Process -Wait -PassThru` and `run_terminal` `timeout_ms: 300000`:
   ```powershell
   $p = Start-Process -FilePath "E:\Program Files\Epic Games\UE_5.9\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" -ArgumentList @("<Project>.uproject", "-run=pythonscript", "-script=<script.py>", "-unattended", "-nop4") -Wait -PassThru
   ```
2. Build / cook Windows packages via `RunUAT.bat` (`timeout_ms: 600000`):
   `"E:\Program Files\Epic Games\UE_5.9\Engine\Build\BatchFiles\RunUAT.bat" BuildCookRun -project="<Project>.uproject" -noP4 -platform=Win64 -clientconfig=Development -cook -build -stage -pak`

## Unreal Windows & Headless Critical Gotchas
- **Wait cleanly in PowerShell + increase timeout:** Never invoke `UnrealEditor-Cmd.exe` without waiting or on a 30s timeout — use `Start-Process -Wait -PassThru` and pass `timeout_ms: 300000` (or `600000` for `RunUAT.bat` cooks).
- **Clear stale Unreal processes:** Before running headless cooks/scripts on a `.uproject`, check `Get-Process UnrealEditor*` so two processes don't fight over the same project files.
- **No `powershell.exe -Command` nesting:** `run_terminal` already runs inside PowerShell `-EncodedCommand`. Write PowerShell directly without wrapping in `powershell.exe -Command "..."`.
