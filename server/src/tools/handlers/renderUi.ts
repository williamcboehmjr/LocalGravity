import { ArtifactManager } from '../artifactManager.js';
import type { BuiltinToolHandler } from './types.js';

export const name = 'render_ui';

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface DeclarativeUiBlock {
  type: 'kpi' | 'table' | 'bar_chart' | 'kv' | 'callout' | 'checklist' | 'markdown' | string;
  title?: string;
  label?: string;
  items?: any[];
  rows?: any[];
  columns?: string[];
  tone?: 'info' | 'success' | 'warning' | 'error';
  text?: string;
  content?: string;
  unit?: string;
}

export interface DeclarativeUiSpec {
  subtitle?: string;
  blocks?: DeclarativeUiBlock[];
}

const AUTO_RESIZE_SCRIPT = `<script>
(function() {
  function reportHeight() {
    try {
      var h = Math.max(document.documentElement.scrollHeight || 0, document.body ? document.body.scrollHeight : 0);
      if (h > 0 && window.parent) {
        window.parent.postMessage({ embedHeight: h + 12 }, '*');
      }
    } catch (e) {}
  }
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(reportHeight).observe(document.documentElement);
  }
  window.addEventListener('load', reportHeight);
  setTimeout(reportHeight, 60);
})();
</script>`;

export function compileDeclarativeUiHtml(title: string, spec: DeclarativeUiSpec): string {
  const blocks = Array.isArray(spec?.blocks) ? spec.blocks : [];
  const blockHtml = blocks
    .map((block) => {
      const bType = String(block?.type || 'callout').toLowerCase();
      const bTitle = block?.title ? `<div class="blk-title">${escapeHtml(block.title)}</div>` : '';

      if (bType === 'kpi') {
        const items = Array.isArray(block.items) ? block.items : [];
        const cards = items
          .map(
            (it: any) => `<div class="kpi-card">
              <div class="kpi-label">${escapeHtml(it?.label ?? it?.name ?? '')}</div>
              <div class="kpi-val">${escapeHtml(it?.value ?? '')}</div>
              ${it?.delta ? `<div class="kpi-delta">${escapeHtml(it.delta)}</div>` : ''}
            </div>`
          )
          .join('');
        return `<section class="blk">${bTitle}<div class="kpi-grid">${cards}</div></section>`;
      }

      if (bType === 'kv') {
        const items = Array.isArray(block.items) ? block.items : [];
        const rows = items
          .map(
            (it: any) => `<div class="kv-row">
              <span class="kv-k">${escapeHtml(it?.key ?? it?.label ?? '')}</span>
              <span class="kv-v">${escapeHtml(it?.value ?? '')}</span>
            </div>`
          )
          .join('');
        return `<section class="blk">${bTitle}<div class="kv-list">${rows}</div></section>`;
      }

      if (bType === 'table') {
        const cols = Array.isArray(block.columns) ? block.columns : [];
        const rows = Array.isArray(block.rows) ? block.rows : [];
        const ths = cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('');
        const trs = rows
          .map((row) => {
            const cells = Array.isArray(row)
              ? row
              : cols.map((c) => (row && typeof row === 'object' ? row[c] : ''));
            return `<tr>${cells.map((v: any) => `<td>${escapeHtml(v)}</td>`).join('')}</tr>`;
          })
          .join('');
        return `<section class="blk">${bTitle}<div class="tbl-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div></section>`;
      }

      if (bType === 'bar_chart') {
        const items = Array.isArray(block.items) ? block.items : [];
        const maxVal = Math.max(
          1,
          ...items.map((it: any) => (Number.isFinite(Number(it?.value)) ? Number(it.value) : 0))
        );
        const bars = items
          .map((it: any) => {
            const num = Number.isFinite(Number(it?.value)) ? Number(it.value) : 0;
            const pct = Math.max(2, Math.min(100, Math.round((num / maxVal) * 100)));
            const suffix = block.unit ? ` ${escapeHtml(block.unit)}` : '';
            return `<div class="bar-row">
              <div class="bar-label">${escapeHtml(it?.label ?? '')}</div>
              <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
              <div class="bar-val">${escapeHtml(num)}${suffix}</div>
            </div>`;
          })
          .join('');
        return `<section class="blk">${bTitle}<div class="bars">${bars}</div></section>`;
      }

      if (bType === 'checklist') {
        const items = Array.isArray(block.items) ? block.items : [];
        const lis = items
          .map((it: any) => {
            const done = Boolean(it?.done ?? it?.checked);
            const txt = typeof it === 'string' ? it : it?.label ?? it?.text ?? '';
            return `<label class="chk-row"><input type="checkbox" ${done ? 'checked' : ''} /><span>${escapeHtml(txt)}</span></label>`;
          })
          .join('');
        return `<section class="blk">${bTitle}<div class="chk-list">${lis}</div></section>`;
      }

      const tone = ['info', 'success', 'warning', 'error'].includes(String(block?.tone || ''))
        ? String(block.tone)
        : 'info';
      const bodyTxt = block?.text ?? block?.content ?? '';
      return `<section class="blk callout callout-${tone}">${bTitle}<div class="callout-body">${escapeHtml(bodyTxt).replace(/\n/g, '<br/>')}</div></section>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 14px; background: #0f1115; color: #e8eaed; font-family: system-ui, -apple-system, Segoe UI, sans-serif; font-size: 13px; line-height: 1.5; }
  .hdr { margin-bottom: 12px; }
  .hdr h1 { margin: 0; font-size: 15px; font-weight: 600; color: #fff; }
  .hdr p { margin: 2px 0 0; font-size: 12px; color: #9aa0a6; }
  .blk { margin-bottom: 12px; }
  .blk:last-child { margin-bottom: 0; }
  .blk-title { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: #9aa0a6; margin-bottom: 6px; }
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; }
  .kpi-card { background: #181a20; border: 1px solid #2b2e36; border-radius: 10px; padding: 10px; }
  .kpi-label { font-size: 11px; color: #9aa0a6; }
  .kpi-val { font-size: 18px; font-weight: 700; color: #fff; margin-top: 2px; }
  .kpi-delta { font-size: 11px; color: #34d399; margin-top: 2px; }
  .kv-list { background: #181a20; border: 1px solid #2b2e36; border-radius: 10px; overflow: hidden; }
  .kv-row { display: flex; justify-content: space-between; gap: 12px; padding: 7px 10px; border-bottom: 1px solid #23262d; }
  .kv-row:last-child { border-bottom: none; }
  .kv-k { color: #9aa0a6; }
  .kv-v { color: #e8eaed; font-family: ui-monospace, SFMono-Regular, monospace; text-align: right; }
  .tbl-wrap { overflow-x: auto; border: 1px solid #2b2e36; border-radius: 10px; background: #181a20; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #9aa0a6; background: #1d2028; padding: 8px 10px; border-bottom: 1px solid #2b2e36; }
  td { padding: 7px 10px; border-bottom: 1px solid #23262d; color: #e8eaed; }
  tr:last-child td { border-bottom: none; }
  .bars { display: flex; flex-direction: column; gap: 7px; background: #181a20; border: 1px solid #2b2e36; border-radius: 10px; padding: 10px; }
  .bar-row { display: grid; grid-template-columns: minmax(90px, 1fr) 2fr auto; align-items: center; gap: 10px; font-size: 12px; }
  .bar-track { height: 8px; background: #262932; border-radius: 999px; overflow: hidden; }
  .bar-fill { height: 100%; background: linear-gradient(90deg, #60a5fa, #34d399); border-radius: 999px; }
  .bar-val { font-family: ui-monospace, monospace; color: #d1d5db; }
  .chk-list { display: flex; flex-direction: column; gap: 6px; background: #181a20; border: 1px solid #2b2e36; border-radius: 10px; padding: 10px; }
  .chk-row { display: flex; align-items: center; gap: 8px; cursor: pointer; }
  .callout { border-radius: 10px; padding: 10px 12px; border: 1px solid #2b2e36; background: #181a20; }
  .callout-info { border-color: rgba(96,165,250,0.35); background: rgba(59,130,246,0.08); }
  .callout-success { border-color: rgba(52,211,153,0.35); background: rgba(16,185,129,0.08); }
  .callout-warning { border-color: rgba(251,191,36,0.35); background: rgba(245,158,11,0.08); }
  .callout-error { border-color: rgba(248,113,113,0.35); background: rgba(239,68,68,0.08); }
</style>
</head>
<body>
  <div class="hdr">
    <h1>${escapeHtml(title)}</h1>
    ${spec?.subtitle ? `<p>${escapeHtml(spec.subtitle)}</p>` : ''}
  </div>
  ${blockHtml || '<div class="callout callout-info">No blocks supplied.</div>'}
  ${AUTO_RESIZE_SCRIPT}
</body>
</html>`;
}

export const execute: BuiltinToolHandler = async (args, ctx) => {
  const startMs = performance.now();
  const title = String(args?.title || 'Interactive View').trim() || 'Interactive View';
  const mode = String(args?.mode || (args?.html ? 'html' : 'json')).toLowerCase();

  let html = '';
  if (mode === 'html') {
    const rawHtml = String(args?.html ?? args?.content ?? '').trim();
    if (!rawHtml) {
      return {
        stdout: '',
        stderr: 'render_ui(mode="html") requires non-empty "html" content.',
        exitCode: 1,
        durationMs: Math.round(performance.now() - startMs),
      };
    }
    html = rawHtml.includes('</body>')
      ? rawHtml.replace('</body>', `${AUTO_RESIZE_SCRIPT}</body>`)
      : `${rawHtml}\n${AUTO_RESIZE_SCRIPT}`;
  } else {
    const rawSpec = args?.spec ?? args?.ui ?? args;
    if (!rawSpec || typeof rawSpec !== 'object') {
      return {
        stdout: '',
        stderr: 'render_ui(mode="json") requires a "spec" object with a "blocks" array.',
        exitCode: 1,
        durationMs: Math.round(performance.now() - startMs),
      };
    }
    html = compileDeclarativeUiHtml(title, rawSpec as DeclarativeUiSpec);
  }

  const slugId = `ui-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 36) || 'card'}-${Date.now().toString(36)}`;
  const saved = ArtifactManager.getInstance().upsertArtifact({
    id: slugId,
    threadId: ctx.threadId,
    title,
    type: 'html',
    content: html,
    summary: `Inline Generative UI: ${title}`,
    userFacing: true,
    requestFeedback: false,
  });

  const embedTag = `<agent-embed src="artifact://${saved.id}">${escapeHtml(title)}</agent-embed>`;
  return {
    stdout: `${embedTag}\nRendered interactive UI "${saved.title}" inline (${saved.id}). Include ${embedTag} if you also reference it in prose.`,
    stderr: '',
    exitCode: 0,
    durationMs: Math.round(performance.now() - startMs),
  };
};
