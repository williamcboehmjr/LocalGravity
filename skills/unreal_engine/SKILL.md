---
name: unreal_engine
description: Drive Unreal Engine 5.8 / 5.9 Preview via the unreal-mcp server (Python Remote Execution), UnrealEditor-Cmd headless CLI, Blueprints, assets, levels, and UnrealBuildTool.
---

# Unreal Engine Skill (UE 5.8 & 5.9 Preview)

## Installed Paths on This Workstation
- **Unreal Engine 5.8:** `E:\Program Files\Epic Games\UE_5.8`
- **Unreal Engine 5.9 Preview:** `E:\Program Files\Epic Games\UE_5.9` (install via Epic Games Launcher -> Unreal Engine -> Library -> Engine Versions `+` -> `5.9.0 Preview`)
- **MCP Server:** `unreal-mcp` (`E:\Github\MCP\unreal-mcp\dist\bin.js`)

## Enabling `unreal-mcp` Live Editor Bridge
`unreal-mcp` uses Unreal's built-in Python Remote Execution protocol (no C++ plugin compile required):
1. Open the project in Unreal Editor (5.8 or 5.9 Preview).
2. Enable **Python Editor Script Plugin** under **Edit -> Plugins** (restart Editor if prompted).
3. Enable **Enable Remote Execution** under **Edit -> Project Settings -> Python** (set multicast bind address to `127.0.0.1` for local use).

## Workflow & Tools
- Use `set_unreal_engine_path` / `set_unreal_project_path` if targeting a specific `.uproject` or engine root (`E:\Program Files\Epic Games\UE_5.9`).
- Use `editor_project_info`, `editor_get_map_info`, and `editor_get_world_outliner` to inspect the active level before modifying actors.
- Use `editor_list_assets`, `editor_search_assets`, `editor_get_asset_info`, and `editor_validate_assets` for asset inspection.
- Use `editor_create_object`, `editor_update_object`, `editor_delete_object`, `editor_console_command`, and `editor_take_screenshot` to manipulate the live viewport and verify visual changes.
- Use `editor_run_python` (via Unreal's `unreal` Python module) for batch Blueprint/material/sequencer automation.

## Headless CLI Reference
- Run Python scripts or commandlets headless:
  `"E:\Program Files\Epic Games\UE_5.9\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" "<Project>.uproject" -run=pythonscript -script="<script.py>" -unattended -nop4`
- Build / cook packages via RunUAT:
  `"E:\Program Files\Epic Games\UE_5.9\Engine\Build\BatchFiles\RunUAT.bat" BuildCookRun -project="<Project>.uproject" -noP4 -platform=Win64 -clientconfig=Development -cook -build -stage -pak`
