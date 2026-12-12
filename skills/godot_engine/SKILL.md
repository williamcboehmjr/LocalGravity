---
name: godot_engine
description: Build, run, debug, and author scenes (.tscn), resources (.tres), and GDScript/C# scripts in Godot 4.7.2 via godot-mcp and Godot headless CLI.
---

# Godot Engine Skill (Godot 4.7.2)

## Hard Rule — NEVER Fall Back to HTML/JS Web Games
- When working in a **Godot conversation** or Godot project (`project.godot`, `.tscn`, `.gd`, `res://`), **NEVER** fall back to creating a standalone HTML/Canvas/Three.js browser game!
- Always build real Godot scenes (`.tscn`), resources (`.tres`), and GDScript/C# scripts using `mcp_godot-mcp_*` tools and verify them with Godot 4.7.2 headless CLI (`Godot_v4.7.2-stable_win64_console.exe`).

## Installed Paths on This Workstation
- **Godot 4.7.2 GUI Binary:** `C:\Users\Sue\AppData\Local\Microsoft\WinGet\Packages\GodotEngine.GodotEngine_Microsoft.Winget.Source_8wekyb3d8bbwe\Godot_v4.7.2-stable_win64.exe`
- **Godot 4.7.2 Console Binary (use for CLI/headless!):** `C:\Users\Sue\AppData\Local\Microsoft\WinGet\Packages\GodotEngine.GodotEngine_Microsoft.Winget.Source_8wekyb3d8bbwe\Godot_v4.7.2-stable_win64_console.exe`
- **MCP Server:** `godot-mcp` (`E:\Github\MCP\godot-mcp\build\index.js`, pre-configured with `GODOT_PATH`)

## LocalGravity Native `godot-mcp` Tool Names
In LocalGravity, `godot-mcp` tools are exposed directly with the `mcp_godot-mcp_` prefix (you can also invoke any unlisted tool via `call_mcp_tool`):
- **Discovery & Version:** `mcp_godot-mcp_get_godot_version`, `mcp_godot-mcp_list_projects`, `mcp_godot-mcp_get_project_info`
- **Scenes & Nodes:** `mcp_godot-mcp_create_scene`, `mcp_godot-mcp_add_node`, `mcp_godot-mcp_save_scene`
- **Editor & Play/Debug:** `mcp_godot-mcp_launch_editor`, `mcp_godot-mcp_run_project`, `mcp_godot-mcp_get_debug_output`, `mcp_godot-mcp_stop_project`

### Safe Godot Workflow
1. Discover projects via `mcp_godot-mcp_list_projects` and inspect `project.godot` + `mcp_godot-mcp_get_project_info` (`res://` paths, main scene, input actions).
2. Create scenes & node trees cleanly via `mcp_godot-mcp_create_scene`, `mcp_godot-mcp_add_node`, and `mcp_godot-mcp_save_scene`, and write clean `.gd` scripts with `write_file`.
3. Validate syntax and scene loading via `Godot_v4.7.2-stable_win64_console.exe` headless CLI, or run live via `mcp_godot-mcp_run_project` + `mcp_godot-mcp_get_debug_output`.

## Headless CLI Verification & Gotchas
- **Use the `_console.exe` binary for CLI:** Always invoke `Godot_v4.7.2-stable_win64_console.exe` (not the GUI binary) in `run_terminal` so stdout/stderr errors stream directly and exit cleanly:
  ```powershell
  & "C:\Users\Sue\AppData\Local\Microsoft\WinGet\Packages\GodotEngine.GodotEngine_Microsoft.Winget.Source_8wekyb3d8bbwe\Godot_v4.7.2-stable_win64_console.exe" --headless --path "<project_dir>" --check-only --quit
  ```
- **Run/export timeout:** Pass `timeout_ms: 180000` to `run_terminal` when exporting or importing large 3D assets for the first time (`--import --headless --quit`).
- **Launch GUI cleanly:** When opening the finished game/editor for the user, use `Start-Process` on `Godot_v4.7.2-stable_win64.exe` (or `mcp_godot-mcp_launch_editor` / `mcp_godot-mcp_run_project`) so the terminal call doesn't hang waiting for the GUI window to close.
- **No `powershell.exe -Command` nesting:** `run_terminal` already runs inside PowerShell `-EncodedCommand`. Write PowerShell directly without wrapping in `powershell.exe -Command "..."`.
