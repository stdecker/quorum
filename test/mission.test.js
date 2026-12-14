const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const MissionEngine = require('../missions/mission_engine');
test('mission resolves named outputs and preserves skill metadata', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const engine = new MissionEngine(root, async (step, prompt) => {
    if (step.modelId === 'first') { assert.match(prompt, /original/); assert.equal(step.skill, 'draft'); return { text: 'draft text' }; }
    assert.match(prompt, /Review draft text/); return { text: 'audit' };
  });
  fs.writeFileSync(path.join(root, 'missions', 'demo.json'), JSON.stringify({steps: [{model:'first', prompt:'Draft {{input}}', skill:'draft', outputKey:'draft'}, {modelId:'second', instruction:'Review {{draft}}'}]}));
  assert.equal((await engine.runMission('demo', 'original')).finalOutput, 'audit');
});

test('mission records collaborating agent steps, skills, routing reason, usage, tools, artifacts and validation', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-agent-mission-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = []
  const engine = new MissionEngine(root, async (step, prompt) => {
    calls.push({ agent: step.agent, model: step.modelId, skills: step.skills, prompt })
    return { text: step.agent === 'clinical-development' ? 'synthetic draft' : 'independent review passed', modelId: step.agent === 'clinical-development' ? 'ollama:local' : 'claude-haiku', modelReason: 'local first; review escalated for independent verification', agent: step.agent, skills: step.skills, resources: [{ path: 'references/rules.md' }], usage: { promptTokens: 140, completionTokens: 40, providerReported: true }, tools: ['Wrote consent.docx'], artifacts: ['consent.docx'], validation: { docxZip: true } }
  })
  fs.writeFileSync(path.join(root, 'missions', 'consent.json'), JSON.stringify({ steps: [
    { agent: 'clinical-development', model: 'auto', skills: ['irb-consent', 'beep-boop-not'], prompt: 'Draft consent for {{input}}', outputKey: 'draft' },
    { agent: 'quality-reviewer', model: 'auto', skills: ['irb-consent'], prompt: 'Review {{draft}} independently', outputKey: 'review' },
  ] }))
  const result = await engine.runMission('consent', 'synthetic wearable study')
  const run = engine.getRun(result.runId)
  assert.equal(calls.length, 2)
  assert.equal(run.history[0].agent, 'clinical-development')
  assert.deepEqual(run.history[0].skills, ['irb-consent', 'beep-boop-not'])
  assert.equal(run.history[1].model, 'claude-haiku')
  assert.equal(run.history[1].modelReason, 'local first; review escalated for independent verification')
  assert.equal(run.history[1].usage.providerReported, true)
  assert.equal(run.history[1].artifacts[0], 'consent.docx')
  assert.equal(run.history[1].validation.docxZip, true)
})

test('mission run state persists and resumes from the failed step', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-resume-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let calls = 0;
  const engine = new MissionEngine(root, async (_step, prompt) => {
    calls++;
    if (calls === 2) throw new Error('temporary provider failure');
    return { text: prompt.includes('draft output') ? 'audit output' : 'draft output' };
  });
  fs.writeFileSync(path.join(root, 'missions', 'resume.json'), JSON.stringify({steps:[
    {model:'first', prompt:'Draft {{input}}', outputKey:'draft'},
    {model:'second', prompt:'Review {{draft}}', outputKey:'audit'}
  ]}));
  let runId;
  await assert.rejects(engine.runMission('resume', 'source text', { onProgress: p => { runId = p.runId; } }), /temporary provider failure/);
  assert.equal(engine.getRun(runId).status, 'failed');
  assert.equal(engine.getRun(runId).outputs.draft, 'draft output');
  const resumed = await engine.resumeMission(runId);
  assert.equal(resumed.finalOutput, 'audit output');
  assert.equal(engine.getRun(runId).status, 'completed');
  assert.equal(resumed.history.length, 2);
});

test('mission cancellation is recorded as resumable pause', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-cancel-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const engine = new MissionEngine(root, async (_step, _prompt, context) => new Promise((resolve, reject) => {
    context.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { name:'AbortError' })), { once:true });
  }));
  fs.writeFileSync(path.join(root, 'missions', 'wait.json'), JSON.stringify({steps:[{model:'slow', prompt:'Wait'}]}));
  let runId;
  const running = engine.runMission('wait', '', { onProgress: p => { runId = p.runId; } });
  while (!runId) await new Promise(resolve => setImmediate(resolve));
  assert.equal(engine.cancelMission(runId), true);
  await assert.rejects(running, /cancelled/);
  assert.equal(engine.getRun(runId).status, 'paused');
  assert.equal(engine.listRuns()[0].id, runId);
});
