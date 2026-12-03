---
name: unity_engine
description: Automate Unity 6+ Editor and projects using the unity-mcp server (MCP for Unity), Unity CLI, UPM packages, C# scripts, scenes, prefabs, and batchmode builds.
---

# Unity Engine Skill

## Installed Paths on This Workstation
- **Unity CLI:** `C:\Users\Sue\AppData\Local\Unity\bin\unity.exe`
- **Unity Hub:** Installed via Microsoft Store / MSIX (`UnityTechnologies.UnityHub`)
- **Unity Editors Directory:** `E:\Unity\Editors` (latest stable release `6000.6.10f1`)
- **MCP Server:** `unity-mcp` (`uvx --from mcpforunityserver mcp-for-unity`)

## Connecting a Unity Project to `unity-mcp`
1. Open the project in Unity Editor.
2. Open **Window -> Package Manager -> `+` -> Install package from git URL...**:
   `https://github.com/CoplayDev/unity-mcp.git?path=/MCPForUnity#main`
3. Open **Window -> MCP for Unity** and start the local bridge so `unity-mcp` detects the active instance (`mcpforunity://instances`).

## Safe MCP Workflow
- Check running instances via `call_mcp_tool(ServerName="unity-mcp", ToolName="read_resource", Arguments={"uri": "mcpforunity://instances"})` (or `ToolName="list_resources"` to discover all `mcpforunity://...` URIs), and call `set_active_instance` if multiple Unity Editors are open.
- Inspect state via `read_resource` (`mcpforunity://editor/state`, `mcpforunity://project/info`) and paged `manage_scene(action="get_hierarchy", page_size=50)` to keep payloads small.
- After editing or creating C# scripts (`Assets/...`), run `read_console` (filter `Error`, `Warning`) and wait for `data.compilation.is_compiling` to finish before referencing new types.
- Use `manage_gameobject`, `manage_material`, `manage_asset`, `execute_code`, `batch_execute`, `manage_editor` (play mode control), and `execute_menu_item`.

## When No Unity Editor Is Running
If `read_resource` (`mcpforunity://instances`) returns no active instances (or `Unity.exe` is not running):
1. Ensure a parent folder exists (e.g., `New-Item -ItemType Directory -Force -Path "C:\Users\Sue\Documents\UnityProjects"`) and create a fresh Unity project cleanly via Unity CLI:
   `"C:\Users\Sue\AppData\Local\Unity\bin\unity.exe" projects create <ProjectName> --output-dir "<parent_dir>" --editor-version 6000.6.10f1`
2. Write a C# Editor script under `<project_dir>\Assets\Editor\BuildScene.cs` (using `UnityEngine`, `UnityEditor`, `UnityEditor.SceneManagement`) that constructs the scene, geometry, URP/Standard materials, lighting, and saves the scene cleanly (`EditorSceneManager.SaveScene`).
3. Execute it autonomously in headless batchmode:
   `"E:\Unity\Editors\6000.6.10f1\Editor\Unity.exe" -batchmode -nographics -quit -projectPath "<project_dir>" -executeMethod <Namespace.Class.Method> -logFile -`
4. Optionally launch the Unity Editor GUI with `-projectPath "<project_dir>"` (`Start-Process`) so the user can see and inspect the finished scene immediately.

## Headless `unity` CLI & Batchmode Reference
- List projects or editors: `unity projects`, `unity editors`
- Check / activate license: `unity license status`, `unity auth login`, `unity license activate`
- Create a project (ensure parent dir exists first): `unity projects create <name> --output-dir "<parent_dir>" --editor-version 6000.6.10f1`
- Batchmode execute / build:
  `"E:\Unity\Editors\6000.6.10f1\Editor\Unity.exe" -batchmode -nographics -quit -projectPath "<dir>" -executeMethod <Namespace.Class.Method> -logFile -`
