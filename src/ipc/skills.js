// Skills, Word templates and the Python setup.
const { dialog } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const { discoverScientificEnvironment, createProjectVenv } = require('../scientific')

module.exports = (handle, host) => {
  const { cachedSkills, skillsStore, invalidateSkillsCache, templatesStore, TEST, getSettings } = host

  handle('skills:list', () => cachedSkills({ fresh: true }))
  handle('skills:discoverGitHub', ({ owner } = {}) => skillsStore().discoverGitHubSkills({ owner }))
  handle('skills:checkUpdates', () => skillsStore().checkGitHubUpdates())
  handle('skills:importGitHub', ({ repository, ref, skillPath }) => { const r = skillsStore().importGitHub(repository, { ref, skillPath }); invalidateSkillsCache(); return r })
  handle('skills:importLocal', async () => {
    const r = await dialog.showOpenDialog(host.win, { properties: ['openDirectory'] })
    if (r.canceled) return null
    const imported = skillsStore().importDirectory(r.filePaths[0])
    invalidateSkillsCache()
    return imported
  })
  handle('skills:importZip', async () => {
    const r = await dialog.showOpenDialog(host.win, { properties: ['openFile'], filters: [{ name: 'Skill archive', extensions: ['zip'] }] })
    if (r.canceled) return null
    const imported = skillsStore().importZip(r.filePaths[0])
    invalidateSkillsCache()
    return imported
  })
  handle('skills:inspect', id => skillsStore().inspect(id))
  handle('skills:preview', ({ id, path: file }) => skillsStore().previewResource(id, file))
  handle('skills:review', ({ id, version, reviewed }) => { const r = skillsStore().setReviewed(id, version, reviewed); invalidateSkillsCache(); return r })
  handle('skills:enable', ({ id, enabled }) => { const r = skillsStore().setEnabled(id, enabled); invalidateSkillsCache(); return r })
  handle('skills:rollback', id => { const r = skillsStore().rollback(id); invalidateSkillsCache(); return r })
  handle('templates:list', () => templatesStore().list())
  handle('templates:inspect', ({ id, version }) => templatesStore().inspect(id, version))
  handle('templates:update', ({ id, patch }) => templatesStore().updateMetadata(id, patch))
  handle('templates:import', async metadata => {
    const r = await dialog.showOpenDialog(host.win, { properties: ['openFile'], filters: [{ name: 'Documents and templates', extensions: ['docx', 'xlsx', 'pptx', 'md', 'markdown', 'txt', 'csv', 'json'] }] })
    return r.canceled ? null : templatesStore().importFile(r.filePaths[0], metadata || {})
  })
  handle('templates:restore', ({ id, version }) => templatesStore().restore(id, version))
  handle('templates:populate', async ({ id, version, values, allowPartial, defaultDir }) => {
    const tpl = templatesStore().get(id, version)
    if (!tpl) throw new Error('Template not found')
    const ext = tpl.format.replace(/^\./, '')
    const baseName = `${tpl.name.replace(/[\\/:*?"<>|]+/g, '_')}-${new Date().toISOString().slice(0, 10)}.${ext}`
    const r = TEST ? { canceled: false, filePath: path.join(TEST, baseName) } : await dialog.showSaveDialog(host.win, {
      defaultPath: path.join(defaultDir || getSettings().defaultCwd, baseName),
      filters: [{ name: `${ext.toUpperCase()} document`, extensions: [ext] }],
    })
    if (r.canceled || !r.filePath) return null
    return templatesStore().populate(id, r.filePath, values || {}, { version, allowPartial: !!allowPartial })
  })
  handle('science:discover', async ({ workspaceRoot, projectVenv } = {}) => {
    return discoverScientificEnvironment({ python: getSettings().pythonPath || 'python', workspaceRoot: workspaceRoot || getSettings().defaultCwd, projectVenv: projectVenv || null })
  })
  handle('science:createVenv', async ({ workspaceRoot, dirName } = {}) => {
    if (!workspaceRoot || !fs.existsSync(workspaceRoot)) throw new Error('Select an existing project folder first')
    return createProjectVenv(workspaceRoot, { basePython: getSettings().pythonPath || 'python', dirName: dirName || '.venv' })
  })
}
