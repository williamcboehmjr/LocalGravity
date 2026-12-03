---
name: godot_engine
description: Build, run, debug, and author scenes (.tscn), resources (.tres), and GDScript/C# scripts in Godot 4.7.2 via godot-mcp and Godot headless CLI.
---

# Godot Engine Skill (Godot 4.7.2)

## Installed Paths on This Workstation
- **Godot 4.7.2 Binary:** `C:\Users\Sue\AppData\Local\Microsoft\WinGet\Packages\GodotEngine.GodotEngine_Microsoft.Winget.Source_8wekyb3d8bbwe\Godot_v4.7.2-stable_win64.exe`
- **Godot Console Binary:** `C:\Users\Sue\AppData\Local\Microsoft\WinGet\Packages\GodotEngine.GodotEngine_Microsoft.Winget.Source_8wekyb3d8bbwe\Godot_v4.7.2-stable_win64_console.exe`
- **MCP Server:** `godot-mcp` (`E:\Github\MCP\godot-mcp\build\index.js`, pre-configured with `GODOT_PATH`)

## Workflow & Tools (`godot-mcp`)
- Discover existing Godot projects in a workspace and launch the editor or run a project (`run_project`) with captured debug/console output (`get_debug_output`, `stop_project`).
- Author and inspect scenes cleanly using `.tscn` / `.tres` manipulation tools (`create_scene`, `add_node`, `load_sprite`, `save_scene`, `export_mesh_library`) rather than guessing binary resource formats.
- Check Godot project structure (`project.godot`, `res://` relative paths, autoloads, and input map actions) before editing `.gd` scripts.

## Headless CLI Verification
- Validate GDScript syntax and project load cleanly from terminal:
  `"C:\Users\Sue\AppData\Local\Microsoft\WinGet\Packages\GodotEngine.GodotEngine_Microsoft.Winget.Source_8wekyb3d8bbwe\Godot_v4.7.2-stable_win64_console.exe" --headless --path "<project_dir>" --check-only --quit`
- Export / run automated tests headless:
  `Godot_v4.7.2-stable_win64_console.exe --headless --path "<project_dir>" --quit`
