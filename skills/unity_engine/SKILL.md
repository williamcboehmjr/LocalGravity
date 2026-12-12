---
name: unity_engine
description: Automate Unity 6+ Editor and projects using the unity-mcp server (MCP for Unity), Unity CLI, UPM packages, C# scripts, scenes, prefabs, and batchmode builds.
---

# Unity Engine Skill

## Hard Rule — NEVER Fall Back to HTML/JS Web Games
- When working in a **Unity conversation** or a **Unity project** (any folder containing `Assets/` and `ProjectSettings/`, such as `Horse3D` or `RoomWithBall`), **NEVER** fall back to creating a standalone HTML/Canvas/Three.js browser game!
- Always build real Unity scenes, C# scripts (`Assets/Scripts/...`), materials, and prefabs using either:
  1. **Live `unity-mcp` tools** (`mcp_unity-mcp_*`) when a Unity Editor instance is open, OR
  2. **Unity CLI + Headless Batchmode** (`E:\Unity\Editors\6000.6.10f1\Editor\Unity.exe -batchmode -nographics -quit ...`) when no Unity Editor is currently open.

## Installed Paths on This Workstation
- **Unity CLI:** `C:\Users\Sue\AppData\Local\Unity\bin\unity.exe`
- **Unity Hub:** Installed via Microsoft Store / MSIX (`UnityTechnologies.UnityHub`)
- **Unity Editors Directory:** `E:\Unity\Editors` (latest stable release `6000.6.10f1`)
- **MCP Server:** `unity-mcp` (`uvx --from mcpforunityserver mcp-for-unity`)

## Connecting a Unity Project to `unity-mcp`
1. Open the project in Unity Editor.
2. Open **Window -> Package Manager -> `+` -> Install package from git URL...**:
   `https://github.com/CoplayDev/unity-mcp.git?path=/MCPForUnity#main`
3. Open **Window -> MCP for Unity** and start the local bridge so `unity-mcp` detects the active instance.

## LocalGravity Native `unity-mcp` Tool Names
In LocalGravity, `unity-mcp` tools are exposed directly with the `mcp_unity-mcp_` prefix (you can also call any unlisted `unity-mcp` tool via `call_mcp_tool`):
- **Scene & Hierarchy:** `mcp_unity-mcp_manage_scene` (use `action="get_hierarchy", page_size=50` to inspect cleanly, or `action="create"` / `action="save"`), `mcp_unity-mcp_find_gameobjects`
- **Objects & Components:** `mcp_unity-mcp_manage_gameobject`, `mcp_unity-mcp_manage_components`, `mcp_unity-mcp_manage_prefabs`, `mcp_unity-mcp_manage_material`, `mcp_unity-mcp_manage_asset`
- **C# Scripting:** `mcp_unity-mcp_create_script`, `mcp_unity-mcp_manage_script`, `mcp_unity-mcp_apply_text_edits`, `mcp_unity-mcp_validate_script`
- **Editor, Console & Execution:** `mcp_unity-mcp_read_console` (always check after creating/editing `.cs` scripts!), `mcp_unity-mcp_manage_editor` (play/stop/pause), `mcp_unity-mcp_execute_code`, `mcp_unity-mcp_batch_execute`, `mcp_unity-mcp_execute_menu_item`, `mcp_unity-mcp_refresh_unity`
- **Multi-Instance Selection:** `mcp_unity-mcp_set_active_instance` (if multiple Unity Editors are open)

### Safe Live-Editor Workflow
1. Inspect the active scene with `mcp_unity-mcp_manage_scene(action="get_hierarchy", page_size=50)` or check active instances.
2. Create/edit C# scripts under `Assets/Scripts/...` with `mcp_unity-mcp_create_script` / `mcp_unity-mcp_manage_script`.
3. Call `mcp_unity-mcp_refresh_unity` and `mcp_unity-mcp_read_console` (filter `Error`, `Warning`) to verify zero compile errors before attaching scripts or entering Play Mode.
4. Build geometry, lighting, materials, and camera rigs via `mcp_unity-mcp_manage_gameobject`, `mcp_unity-mcp_manage_components`, and `mcp_unity-mcp_manage_material` (or `mcp_unity-mcp_batch_execute` for fast multi-step builds).
5. Save the scene (`mcp_unity-mcp_manage_scene(action="save")`) and test in Play Mode via `mcp_unity-mcp_manage_editor`.

## When No Unity Editor Is Running
If `mcp_unity-mcp_*` reports no active Unity Editor instance (or `Unity.exe` is not running):
1. Check existing projects with `unity projects`, or create a fresh Unity project cleanly via Unity CLI:
   `"C:\Users\Sue\AppData\Local\Unity\bin\unity.exe" projects create <ProjectName> --output-dir "<parent_dir>" --editor-version 6000.6.10f1`
2. Write a C# Editor builder script under `<project_dir>\Assets\Editor\BuildScene.cs` (using `UnityEngine`, `UnityEditor`, `UnityEditor.SceneManagement`) plus runtime gameplay scripts under `<project_dir>\Assets\Scripts\...`.
3. Execute the builder autonomously in headless batchmode:
   `"E:\Unity\Editors\6000.6.10f1\Editor\Unity.exe" -batchmode -nographics -quit -projectPath "<project_dir>" -executeMethod <Namespace.Class.Method> -logFile -`
4. Optionally launch the Unity Editor GUI with `-projectPath "<project_dir>"` (`Start-Process`) so the user can see and play the finished scene immediately.

## Headless `unity` CLI & Batchmode Reference
- List projects or editors: `unity projects`, `unity editors`
- Check / activate license: `unity license status`, `unity auth login`, `unity license activate`
- Create a project (ensure parent dir exists first): `unity projects create <name> --output-dir "<parent_dir>" --editor-version 6000.6.10f1`
- Batchmode execute / build:
  `"E:\Unity\Editors\6000.6.10f1\Editor\Unity.exe" -batchmode -nographics -quit -projectPath "<dir>" -executeMethod <Namespace.Class.Method> -logFile -`

## Unity 6 Critical Gotchas (Lessons Learned)
- **Wait cleanly for `Unity.exe` in PowerShell:** Never invoke `& "E:\Unity\Editors\6000.6.10f1\Editor\Unity.exe"` bare in PowerShell — GUI subsystems return immediately before batchmode starts. Always use:
  ```powershell
  $p = Start-Process -FilePath "E:\Unity\Editors\6000.6.10f1\Editor\Unity.exe" -ArgumentList @("-batchmode", "-quit", "-projectPath", "<dir>", "-executeMethod", "<Class.Method>", "-logFile", "<log>") -Wait -PassThru
  ```
  and pass `timeout_ms: 300000` (5 minutes) to `run_terminal`!
- **Clear orphaned lockfiles before batchmode:** If a previous `Unity.exe` timed out and left `Temp\UnityLockfile` locked, check `Get-Process Unity*`, stop any orphaned headless `Unity.exe` processes (`MainWindowTitle -eq ''`), and verify `Temp\UnityLockfile` is clear before starting batchmode.
- **No `powershell.exe -Command` nesting:** `run_terminal` already runs inside PowerShell `-EncodedCommand`. Run PowerShell directly without wrapping in `powershell.exe -Command "..."`.
- **Unity 6 Built-in Font (`Arial.ttf` removed):** ALWAYS use `Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf")` (with `Font.CreateDynamicFontFromOSFont("Segoe UI", 24)` fallback). Never use `"Arial.ttf"`!
- **Unity 6 Input System default:** New URP projects set `activeInputHandler: 1` (New Input System only). Set `activeInputHandler: 2` (Both) in `ProjectSettings/ProjectSettings.asset` or read `UnityEngine.InputSystem.Keyboard.current`.
- **Main Camera tag:** Always tag the main camera `"MainCamera"` (never `"Main"`).
- **No invalid UPM packages:** Never add `"com.unity.pipeline"` to `Packages/manifest.json`.
- **DirectX 12 configuration in C#:** Configure Windows DX12 cleanly via:
  ```csharp
  PlayerSettings.SetUseDefaultGraphicsAPIs(BuildTarget.StandaloneWindows64, false);
  PlayerSettings.SetGraphicsAPIs(BuildTarget.StandaloneWindows64, new[] { GraphicsDeviceType.Direct3D12 });
  ```
