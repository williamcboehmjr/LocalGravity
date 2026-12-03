import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { SpillStore } from '../tools/spillStore.js';
import { RepeatCallTracker, withToolDeadline } from '../tools/toolGuards.js';
import { offloadStaleImages } from '../utils/autoCompactor.js';
import { buildTurnSystemDirective, buildVolatileTurnContext } from '../agent/systemPrompt.js';
import { compileDeclarativeUiHtml, execute as renderUiExecute } from '../tools/handlers/renderUi.js';
import { captureWorkspaceSnapshot, computeWorkspaceTurnDiff } from '../tools/workspaceChanges.js';
import { execute as presentDeliverableExecute } from '../tools/handlers/presentDeliverable.js';
import { LocalGravityDB } from '../db/database.js';
import { Harness2Manager } from '../harness/harnessManager.js';

async function runDeepseekHarnessUpgradeTests() {
  console.log('Running DeepSeek Harness Upgrade Suites (Batches 1-3)...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lg-dsh-test-'));

  try {
    // 1. SpillStore: small pass-through, large spill to disk + cleanup
    const spill = new SpillStore(tmpRoot);
    const smallRes = spill.maybeSpillToolOutput('thread-a', 'run_terminal', 'hello world', 100);
    assert.equal(smallRes.spilled, false);
    assert.equal(smallRes.previewText, 'hello world');

    const largeText = Array.from({ length: 400 }, (_, i) => `line ${i + 1}: 0123456789abcdef0123456789`).join('\n');
    const largeRes = spill.maybeSpillToolOutput('thread-a', 'run_terminal', largeText, 200);
    assert.equal(largeRes.spilled, true);
    assert.ok(largeRes.filePath && fs.existsSync(largeRes.filePath), 'Spill file must exist on disk');
    assert.ok(largeRes.previewText.includes('[TOOL OUTPUT SPILLED TO DISK]'));
    assert.ok(largeRes.previewText.includes('read_file(path='));
    assert.equal(spill.cleanupThreadSpills('thread-a'), true);
    assert.equal(fs.existsSync(spill.getSpillsDirForThread('thread-a')), false);

    // 2. RepeatCallTracker + withToolDeadline
    const tracker = new RepeatCallTracker();
    const first = tracker.recordAndCheck('read_file', { path: 'a.ts', start_line: 1 });
    assert.equal(first.advisory, null);
    const second = tracker.recordAndCheck('read_file', { start_line: 1, path: 'a.ts' });
    assert.ok(second.advisory && second.advisory.includes('[Loop Guard Advisory]'));

    const timedOut = await withToolDeadline(
      () => new Promise((resolve) => setTimeout(() => resolve('late'), 500)),
      25,
      'slow_tool'
    );
    assert.equal(timedOut.timedOut, true);
    assert.ok(timedOut.errorMessage?.includes('timed out'));

    // 3. offloadStaleImages keeps newest 2 images and replaces older ones
    const fakeImg = 'data:image/png;base64,' + 'A'.repeat(256);
    const msgs = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: [{ type: 'text', text: 'img 1' }, { type: 'image_url', image_url: { url: fakeImg } }] },
      { role: 'user', content: [{ type: 'text', text: 'img 2' }, { type: 'image_url', image_url: { url: fakeImg } }] },
      { role: 'user', content: [{ type: 'text', text: 'img 3' }, { type: 'image_url', image_url: { url: fakeImg } }] },
    ];
    const offloadRes = offloadStaleImages(msgs, 2);
    assert.equal(offloadRes.offloadedCount, 1);
    assert.equal(offloadRes.messages[1].content[1].type, 'text');
    assert.ok(offloadRes.messages[1].content[1].text.includes('omitted'));
    assert.equal(offloadRes.messages[2].content[1].type, 'image_url');
    assert.equal(offloadRes.messages[3].content[1].type, 'image_url');

    // 4. Prefix-cache invariant: system prompt is identical across volatile prompt flags
    const baseSysArgs = {
      projectName: 'Demo',
      projectRoot: tmpRoot,
      gitBranch: 'main',
      remoteHostNote: '',
      slashCommand: null,
      modeDirective: '',
      compiledHarness: 'harness',
      skillsSection: '',
      mcpInstructions: '',
      brainProvider: 'strata' as const,
      resolvedModelDisplayName: 'Inkling 2 Mini',
      isComfyStudio: false,
      promptStr: 'fix @git-diff and @session:unity',
    };
    const sys1 = buildTurnSystemDirective(baseSysArgs);
    const sys2 = buildTurnSystemDirective({ ...baseSysArgs, promptStr: 'check @problems' });
    assert.equal(sys1, sys2, 'System prompt must stay byte-identical for KV prefix cache');

    const volatile = buildVolatileTurnContext({
      promptStr: 'recall @session:horse please',
      projectRoot: tmpRoot,
      searchSessions: (q) => [{ thread_title: 'Past Horse', thread_id: 't0', role: 'assistant', snippet: `hit for ${q}` }],
    });
    assert.ok(volatile.includes('Past Horse'));

    // 5. render_ui JSON + HTML compilation & artifact persistence
    const htmlCard = compileDeclarativeUiHtml('Telemetry <Test>', {
      subtitle: 'Live Check',
      blocks: [
        { type: 'kpi', items: [{ label: 'Speed', value: '68 t/s', delta: '+12%' }] },
        { type: 'bar_chart', title: 'Steps', items: [{ label: 'Step 1', value: 120 }], unit: 'ms' },
        { type: 'table', columns: ['Col'], rows: [['Val & <safe>']] },
      ],
    });
    assert.ok(htmlCard.includes('Telemetry &lt;Test&gt;'));
    assert.ok(htmlCard.includes('Val &amp; &lt;safe&gt;'));
    assert.ok(!htmlCard.includes('Telemetry <Test></h1>'));

    const uiRes = await renderUiExecute(
      {
        title: 'Bench UI',
        mode: 'json',
        spec: { blocks: [{ type: 'callout', tone: 'success', text: 'All green' }] },
      },
      { threadId: 't-ui', messageId: 'm-ui', workspaceRoot: tmpRoot },
      {} as any
    );
    assert.equal(uiRes.exitCode, 0);
    assert.ok(uiRes.stdout.includes('<agent-embed src="artifact://'));

    // 6. workspaceChanges git snapshot + present_deliverable
    const gitDir = path.join(tmpRoot, 'gitrepo');
    fs.mkdirSync(gitDir, { recursive: true });
    execSync('git init', { cwd: gitDir, stdio: 'ignore' });
    execSync('git config user.email "test@localgravity.dev"', { cwd: gitDir, stdio: 'ignore' });
    execSync('git config user.name "Test"', { cwd: gitDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(gitDir, 'hello.txt'), 'line1\n', 'utf-8');
    execSync('git add . && git commit -m init', { cwd: gitDir, stdio: 'ignore' });

    const beforeSnap = captureWorkspaceSnapshot(gitDir);
    fs.writeFileSync(path.join(gitDir, 'hello.txt'), 'line1\nline2\nline3\n', 'utf-8');
    fs.writeFileSync(path.join(gitDir, 'extra.txt'), 'brand new\nfile\n', 'utf-8');
    const afterSnap = captureWorkspaceSnapshot(gitDir);
    const diffSummary = computeWorkspaceTurnDiff(beforeSnap, afterSnap);
    assert.equal(diffSummary.isGitRepo, true);
    assert.ok(diffSummary.files.some((f) => f.path === 'hello.txt' && f.added >= 2));
    assert.ok(diffSummary.files.some((f) => f.path === 'extra.txt' && f.status === 'added'));

    const presRes = await presentDeliverableExecute(
      { paths: ['hello.txt', 'missing.txt'] },
      { threadId: 't-pres', messageId: 'm-pres', workspaceRoot: gitDir },
      {
        resolveSafePath: (w: string, p?: string) => path.resolve(w, p || ''),
      } as any
    );
    assert.equal(presRes.exitCode, 0);
    assert.ok(presRes.stdout.includes('hello.txt'));
    assert.ok(presRes.stdout.includes('Missing paths skipped'));

    // 7. SQLite FTS5 Cross-Session Search
    const dbPath = path.join(tmpRoot, 'fts-test.sqlite');
    const db = new LocalGravityDB(dbPath);
    const proj = db.ensureDefaultProject(tmpRoot);
    const t1 = db.createThread({ project_id: proj.id, title: 'Unity Horse Session' });
    db.createMessage({
      thread_id: t1.id,
      role: 'assistant',
      content: 'Created wooden room with chrome metallic sphere via unity-mcp execute_code.',
    });
    const t2 = db.createThread({ project_id: proj.id, title: 'Current Session' });
    const hits = db.searchSessionHistory('chrome metallic', 5, t2.id);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].thread_id, t1.id);
    db.close();

    // 8. Harness2Manager presets + crash-safe plugin quarantine
    const harness = new Harness2Manager(tmpRoot);
    assert.equal(harness.getActivePreset(), 'standard');
    assert.equal(harness.setActivePreset('creator'), 'creator');
    assert.equal(harness.getActivePreset(), 'creator');
    assert.ok(harness.getPresetDirective('creator').includes('CREATOR MODE'));

    const pluginsDir = path.join(tmpRoot, '.localgravity', 'harness', 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.writeFileSync(
      path.join(pluginsDir, 'good-plugin.json'),
      JSON.stringify({ id: 'good-plugin', name: 'Good Plugin', slot: 'prompt', directive: 'Use fast checks.' })
    );
    fs.writeFileSync(path.join(pluginsDir, 'broken-plugin.json'), '{ invalid json');

    const plugins = harness.listPlugins(tmpRoot);
    assert.equal(plugins.length, 2);
    const good = plugins.find((p) => p.id === 'good-plugin');
    const broken = plugins.find((p) => p.id === 'broken-plugin');
    assert.equal(good?.status, 'active');
    assert.equal(broken?.status, 'quarantined');
    assert.ok(harness.compileActivePluginDirectives(tmpRoot).includes('Use fast checks.'));

    harness.togglePlugin(tmpRoot, 'good-plugin', false);
    assert.equal(harness.listPlugins(tmpRoot).find((p) => p.id === 'good-plugin')?.status, 'disabled');

    console.log('✅ DeepSeek Harness Upgrade Suites PASSED (Batches 1-3, 8/8 checks)');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runDeepseekHarnessUpgradeTests().catch((err) => {
  console.error('❌ DeepSeek Harness Upgrade Suites FAILED:', err);
  process.exit(1);
});
