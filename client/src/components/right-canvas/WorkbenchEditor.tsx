import React, { useState, useEffect, useRef, useCallback } from 'react';
import Editor, { DiffEditor } from '@monaco-editor/react';
import {
  FileCode2,
  Save,
  RotateCcw,
  Check,
  GitCompare,
  History,
  FolderOpen,
} from 'lucide-react';
import { useArtifactStore } from '../../store/useArtifactStore';
import { useSessionStore } from '../../store/useSessionStore';

export const WorkbenchEditor: React.FC = () => {
  const {
    workspaceFiles,
    setWorkspaceFiles,
    activeFilePath,
    activeFileContent,
    diffOriginalContent,
    setActiveFile,
    checkpoints,
    setCheckpoints,
    activeCheckpoint,
    setActiveCheckpoint,
  } = useArtifactStore();

  const { apiBaseUrl, workspacePath, sessionId } = useSessionStore();
  const [isDiffMode, setIsDiffMode] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const editorRef = useRef<any>(null);
  const revealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flashStatus = useCallback((msg: string, delayMs: number) => {
    setStatusMsg(msg);
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    statusTimerRef.current = setTimeout(() => {
      statusTimerRef.current = null;
      setStatusMsg('');
    }, delayMs);
  }, []);

  useEffect(() => {
    return () => {
      if (revealTimerRef.current) clearTimeout(revealTimerRef.current);
      if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    };
  }, []);

  const revealLineInEditor = useCallback((startLine?: number, endLine?: number) => {
    const ed = editorRef.current;
    if (!ed || !startLine || startLine <= 0) return;
    try {
      const eLine = endLine && endLine >= startLine ? endLine : startLine;
      ed.revealLineInCenter?.(startLine);
      ed.setSelection?.({
        startLineNumber: startLine,
        startColumn: 1,
        endLineNumber: eLine,
        endColumn: 1000,
      });
      ed.focus?.();
    } catch {}
  }, []);

  const consumePendingReveal = useCallback(() => {
    try {
      const raw = sessionStorage.getItem('localgravity:pendingEditorReveal');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed?.startLine) {
        sessionStorage.removeItem('localgravity:pendingEditorReveal');
        revealLineInEditor(Number(parsed.startLine), parsed.endLine ? Number(parsed.endLine) : undefined);
      }
    } catch {}
  }, [revealLineInEditor]);

  useEffect(() => {
    const onRevealEvent = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail?.startLine) {
        setIsDiffMode(false);
        if (revealTimerRef.current) clearTimeout(revealTimerRef.current);
        revealTimerRef.current = setTimeout(() => {
          revealTimerRef.current = null;
          revealLineInEditor(Number(detail.startLine), detail.endLine ? Number(detail.endLine) : undefined);
          try {
            sessionStorage.removeItem('localgravity:pendingEditorReveal');
          } catch {}
        }, 60);
      }
    };
    window.addEventListener('localgravity:reveal-editor-line', onRevealEvent);
    return () => window.removeEventListener('localgravity:reveal-editor-line', onRevealEvent);
  }, [revealLineInEditor]);

  const detectLanguage = (filePath: string): string => {
    const lower = (filePath || '').toLowerCase();
    if (lower.endsWith('.ts') || lower.endsWith('.tsx') || lower.endsWith('.mts') || lower.endsWith('.cts'))
      return 'typescript';
    if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs') || lower.endsWith('.cjs'))
      return 'javascript';
    if (lower.endsWith('.py')) return 'python';
    if (lower.endsWith('.json')) return 'json';
    if (lower.endsWith('.md')) return 'markdown';
    if (lower.endsWith('.css') || lower.endsWith('.scss')) return 'css';
    if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
    if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
    if (lower.endsWith('.rs')) return 'rust';
    if (lower.endsWith('.go')) return 'go';
    if (lower.endsWith('.sh') || lower.endsWith('.bash') || lower.endsWith('.ps1')) return 'shell';
    if (lower.endsWith('.sql')) return 'sql';
    if (lower.endsWith('.toml') || lower.endsWith('.ini')) return 'ini';
    return 'plaintext';
  };

  const loadWorkspaceFiles = async () => {
    try {
      const res = await fetch(
        `${apiBaseUrl}/api/workspace/files?root_path=${encodeURIComponent(workspacePath)}`
      );
      if (res.ok) {
        const data = await res.json();
        if (data.files) {
          setWorkspaceFiles(data.files);
          if (!useArtifactStore.getState().activeFileContent && !useArtifactStore.getState().activeFilePath) {
            const readme = data.files.find(
              (f: any) => f.type === 'file' && /^readme\.md$/i.test(String(f.path || ''))
            );
            const fallbackFile = readme || data.files.find((f: any) => f.type === 'file');
            if (fallbackFile?.path) {
              void loadFile(fallbackFile.path);
            }
          }
        }
      }
    } catch {}
  };

  const loadFile = async (relPath: string) => {
    try {
      const res = await fetch(
        `${apiBaseUrl}/api/workspace/file?path=${encodeURIComponent(
          relPath
        )}&root_path=${encodeURIComponent(workspacePath)}`
      );
      if (res.ok) {
        const data = await res.json();
        setActiveFile(relPath, data.content ?? '', null);
        setActiveCheckpoint(null);
        setIsDiffMode(false);
      }
    } catch {}
  };

  useEffect(() => {
    loadWorkspaceFiles();
    if (!activeFileContent && activeFilePath) {
      loadFile(activeFilePath);
    }
  }, [workspacePath, apiBaseUrl]);

  useEffect(() => {
    if (diffOriginalContent !== null) {
      setIsDiffMode(true);
    }
  }, [diffOriginalContent]);

  const handleSave = async () => {
    try {
      const res = await fetch(`${apiBaseUrl}/api/workspace/file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: activeFilePath,
          content: activeFileContent,
          root_path: workspacePath,
          thread_id: sessionId,
        }),
      });
      if (res.ok) {
        flashStatus('Saved', 2000);
      }
    } catch {}
  };

  const handleRevertCheckpoint = async (checkpointId: string) => {
    try {
      const res = await fetch(`${apiBaseUrl}/api/checkpoints/${checkpointId}/revert`, {
        method: 'POST',
      });
      if (res.ok) {
        const data = await res.json();
        setActiveFile(activeFilePath, data.restoredContent || '', null);
        setCheckpoints(useArtifactStore.getState().checkpoints.filter((c) => c.id !== checkpointId));
        setActiveCheckpoint(null);
        setIsDiffMode(false);
        flashStatus('Checkpoint Reverted', 2500);
      }
    } catch {}
  };

  const onlyFiles = workspaceFiles.filter((f) => f.type === 'file');
  const normActivePath = (activeFilePath || '').replace(/\\/g, '/');
  const matchedFile = onlyFiles.find((f) => {
    const fp = f.path.replace(/\\/g, '/');
    return fp === normActivePath || normActivePath.endsWith(`/${fp}`);
  });
  const selectValue = matchedFile ? matchedFile.path : activeFilePath || '';

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#131314]">
      {/* Editor Toolbar */}
      <div className="p-2 border-b border-[#222226] bg-[#101012] flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <FileCode2 className="w-4 h-4 text-[#8AB4F8] shrink-0" />
          <select
            value={selectValue}
            onChange={(e) => loadFile(e.target.value)}
            className="bg-[#1E1E20] border border-[#2C2C30] focus:border-[#8AB4F8] rounded-lg px-2 py-1 text-xs font-mono text-[#E3E3E3] outline-none truncate max-w-[220px]"
          >
            {!matchedFile && activeFilePath && (
              <option value={activeFilePath}>{activeFilePath}</option>
            )}
            {onlyFiles.length === 0 && !activeFilePath && <option value="">No files loaded</option>}
            {onlyFiles.map((f) => (
              <option key={f.path} value={f.path}>
                {f.path}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={loadWorkspaceFiles}
            className="p-1 rounded hover:bg-[#242427] text-[#9A9A9E] hover:text-[#E3E3E3]"
            title="Refresh file tree"
          >
            <FolderOpen className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {statusMsg && (
            <span className="text-[11px] font-mono text-emerald-400 px-1.5">{statusMsg}</span>
          )}

          <button
            type="button"
            onClick={() => setIsDiffMode(!isDiffMode)}
            className={`px-2 py-1 rounded-lg text-[11px] font-mono flex items-center gap-1 border transition-colors ${
              isDiffMode
                ? 'bg-[#8AB4F8]/20 border-[#8AB4F8]/50 text-[#8AB4F8]'
                : 'bg-[#1E1E20] border-[#2C2C30] text-[#9A9A9E] hover:text-[#E3E3E3]'
            }`}
            title="Toggle Inline Diff View"
          >
            <GitCompare className="w-3 h-3" />
            <span>Diff</span>
          </button>

          {activeCheckpoint && (
            <>
              <button
                type="button"
                onClick={() => {
                  setActiveCheckpoint(null);
                  setIsDiffMode(false);
                }}
                className="px-2 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[11px] font-medium flex items-center gap-1 hover:bg-emerald-500/30"
              >
                <Check className="w-3 h-3" />
                <span>Accept</span>
              </button>
              <button
                type="button"
                onClick={() => handleRevertCheckpoint(activeCheckpoint.id)}
                className="px-2 py-1 rounded-lg bg-[#F28B82]/20 border border-[#F28B82]/40 text-[#F28B82] text-[11px] font-medium flex items-center gap-1 hover:bg-[#F28B82]/30"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Revert Checkpoint</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={handleSave}
            className="px-2.5 py-1 rounded-lg bg-[#242427] hover:bg-[#2E2E32] border border-[#34343A] text-[#E3E3E3] text-[11px] font-medium flex items-center gap-1"
          >
            <Save className="w-3 h-3" />
            <span>Save</span>
          </button>
        </div>
      </div>

      {/* Checkpoint Time-Travel Strip (when checkpoints exist in current thread) */}
      {checkpoints.length > 0 && (
        <div className="px-2.5 py-1.5 bg-[#18181B] border-b border-[#222226] flex items-center gap-2 overflow-x-auto text-[11px]">
          <span className="flex items-center gap-1 text-[#9A9A9E] font-medium shrink-0">
            <History className="w-3 h-3 text-[#C58AF9]" />
            <span>Checkpoints:</span>
          </span>
          {checkpoints.slice(0, 6).map((cp) => {
            const shortFile = cp.file_path.split(/[/\\]/).pop() || cp.file_path;
            const isSelected = activeCheckpoint?.id === cp.id;
            return (
              <button
                key={cp.id}
                type="button"
                onClick={() => {
                  setActiveCheckpoint(cp);
                  setIsDiffMode(true);
                }}
                className={`px-2 py-0.5 rounded font-mono text-[10px] border shrink-0 transition-colors ${
                  isSelected
                    ? 'bg-[#8AB4F8]/20 border-[#8AB4F8] text-[#8AB4F8]'
                    : 'bg-[#101012] border-[#2C2C30] text-[#9A9A9E] hover:text-[#E3E3E3]'
                }`}
              >
                {shortFile}
              </button>
            );
          })}
        </div>
      )}

      {/* Monaco Code / Diff Editor Surface */}
      <div className="flex-1 min-h-0 relative">
        {isDiffMode ? (
          <DiffEditor
            height="100%"
            language={detectLanguage(activeFilePath)}
            theme="vs-dark"
            original={diffOriginalContent ?? activeFileContent}
            modified={activeFileContent}
            options={{
              renderSideBySide: false,
              minimap: { enabled: false },
              fontSize: 12,
              fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
              fontLigatures: true,
              scrollBeyondLastLine: false,
            }}
          />
        ) : (
          <Editor
            height="100%"
            language={detectLanguage(activeFilePath)}
            theme="vs-dark"
            value={activeFileContent}
            onMount={(editor) => {
              editorRef.current = editor;
              consumePendingReveal();
            }}
            onChange={(val) => setActiveFile(activeFilePath, val || '', diffOriginalContent)}
            options={{
              minimap: { enabled: false },
              fontSize: 12,
              fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
              fontLigatures: true,
              scrollBeyondLastLine: false,
              wordWrap: 'on',
              automaticLayout: true,
            }}
          />
        )}
      </div>
    </div>
  );
};
