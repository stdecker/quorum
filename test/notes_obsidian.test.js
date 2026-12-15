const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Notes = require('../src/notes')

test('saveObsidianNote writes YAML frontmatter, wikilinks, prevents overwrites, and blocks vault escapes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-obs-'))
  const vault = path.join(tmp, 'Vault')
  fs.mkdirSync(path.join(vault, '.obsidian'), { recursive: true })

  const fixedDate = new Date('2026-12-14T20:00:00Z')
  const first = Notes.saveObsidianNote(vault, {
    subfolder: 'Quorum Notes',
    title: 'Protocol Steering Call',
    body: '> [!summary]\n> Agreed on 14-day nocturnal wear duration.\n\n## Action Items\n- [ ] Update ICF draft',
    tags: ['clinical', 'protocol'],
    project: 'Wearable Validation',
    links: ['IRB Amendment Checklist', 'Biol 2420'],
    date: fixedDate,
  })
  assert.equal(first.verified, true)
  assert.equal(first.rel, 'Quorum Notes/2026-12-14 Protocol Steering Call.md')
  const content = fs.readFileSync(first.path, 'utf8')
  assert.match(content, /^---\ntitle: "Protocol Steering Call"/)
  assert.match(content, /"clinical"/)
  assert.match(content, /\[\[IRB Amendment Checklist\]\]/)

  // Collision-safe second note with same title does not overwrite first.
  const second = Notes.saveObsidianNote(vault, {
    subfolder: 'Quorum Notes',
    title: 'Protocol Steering Call',
    body: 'Follow-up note.',
    date: fixedDate,
  })
  assert.notEqual(second.path, first.path)
  assert.match(second.rel, /\(2\)\.md$/)

  // Traversal blocked.
  assert.throws(
    () => Notes.saveObsidianNote(vault, { subfolder: '../../outside', title: 'Escape', body: 'no' }),
    /escapes the Obsidian vault/i,
  )

  // Local audio saving works without network.
  const audio = Notes.saveRecordedAudio(path.join(tmp, 'rec'), {
    base64: 'data:audio/webm;base64,' + Buffer.from('mock-audio-bytes').toString('base64'),
    mimeType: 'audio/webm',
    title: 'Lab Debrief',
  })
  assert.ok(fs.existsSync(audio.path))
  assert.equal(path.extname(audio.path), '.webm')

  fs.rmSync(tmp, { recursive: true, force: true })
})
