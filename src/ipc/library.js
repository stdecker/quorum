// The document library, literature lookups, the note recorder and Obsidian.
const { dialog } = require('electron')
const path = require('node:path')
const B = require('../backends')
const { effectivePrivacyPolicy } = require('../orchestration')
const Citations = require('../citations')
const Notes = require('../notes')

module.exports = (handle, host) => {
  const { libraryStore, run, findPdftotext, send, loadChat, effective, getProject, getSettings, USER, models, autoRouterId, modelInfo } = host

  handle('rag:list', () => libraryStore().listCollections())
  handle('rag:add', async ({ name, folder } = {}) => {
    let dir = folder
    if (!dir) {
      const r = await dialog.showOpenDialog(host.win, { properties: ['openDirectory'] })
      if (r.canceled || !r.filePaths[0]) return null
      dir = r.filePaths[0]
    }
    return libraryStore().addCollection({ name, folder: dir })
  })
  handle('rag:remove', id => libraryStore().removeCollection(id))
  handle('rag:index', async ({ id } = {}) => libraryStore().indexCollection(id, {
    extractPdf: file => run(findPdftotext(), ['-layout', file, '-']),
    onProgress: p => send('rag:progress', p),
  }))
  handle('rag:search', async ({ query, collectionIds, topK } = {}) => libraryStore().search(query, { collectionIds, topK }))
  handle('citations:verify', async ({ text, chatId, projectId } = {}) => {
    const c = chatId ? loadChat(chatId) : null
    const eff = c ? effective(c) : null
    const proj = eff?.project || getProject(projectId)
    const privacy = effectivePrivacyPolicy(proj, getSettings())
    return Citations.verifyCitationsInText(text, { privacyPolicy: privacy })
  })

  handle('notes:detectWhisper', ({ projectId } = {}) => {
    const p = getProject(projectId)
    return Notes.detectLocalWhisper({ python: getSettings().pythonPath || 'python', projectVenv: p?.pythonVenv || null, workspaceRoot: p?.cwd || getSettings().defaultCwd })
  })
  handle('notes:transcribeAudio', async ({ base64, mimeType, title, model = 'base', projectId } = {}) => {
    const p = getProject(projectId)
    const saved = Notes.saveRecordedAudio(path.join(USER(), 'recordings'), { base64, mimeType, title })
    const result = await Notes.transcribeAudioLocal(saved.path, { python: getSettings().pythonPath || 'python', projectVenv: p?.pythonVenv || null, workspaceRoot: p?.cwd || getSettings().defaultCwd, model })
    return { ...result, audioPath: saved.path }
  })
  handle('notes:summarizeAndSave', async ({ title, transcript, mode = 'meeting', tags = [], links = [], project = '', saveToObsidian = true, subfolder = null, modelId = null } = {}) => {
    await models()
    const chosenId = modelId || autoRouterId()
    const info = modelInfo(chosenId)
    let summary = String(transcript || '').trim()
    if (info && info.kind === 'ollama' && summary) {
      const prompt = Notes.buildNoteSummaryPrompt({ title, transcript: summary, mode })
      const r = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], ctx: Math.max(info.ctx || 0, 16384), think: false, onText: () => {} })
      if (r.text?.trim()) summary = `${r.text.trim()}\n\n<details><summary>Raw Transcript</summary>\n\n${String(transcript || '').trim()}\n\n</details>`
    }
    let obsidian = null
    if (saveToObsidian) {
      const s = getSettings()
      const vault = s.obsidianVault || Notes.detectDefaultObsidianVault()
      obsidian = Notes.saveObsidianNote(vault, {
        subfolder: subfolder || s.obsidianSubfolder || 'Quorum Notes',
        title: title || 'Recorded Note',
        body: summary,
        tags: ['voice-note', mode, ...(tags || [])],
        project,
        source: 'quorum-recorder',
        links,
      })
    }
    return { summary, obsidian }
  })
  handle('obsidian:saveNote', ({ title, body, tags = [], links = [], project = '', source = 'quorum', subfolder = null } = {}) => {
    const s = getSettings()
    const vault = s.obsidianVault || Notes.detectDefaultObsidianVault()
    return Notes.saveObsidianNote(vault, { subfolder: subfolder || s.obsidianSubfolder || 'Quorum Notes', title, body, tags, project, source, links })
  })
}
