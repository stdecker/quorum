// The Workbench: files, edits, comparisons and scripts.
const { dialog } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { editDocx, editDocxStructure, applyDocxRedlines, addDocxComments } = require('../docx_edit')
const { runScientificScript } = require('../scientific')
const Workbench = require('../workbench')

module.exports = (handle, host) => {
  const { loadChat, effective, getProject, getSettings, workbenchExtraRoots, extractText } = host

  const workbenchRuns = new Map()
  const workbenchContext = ({ chatId, projectId, folder } = {}) => {
    const c = chatId ? loadChat(chatId) : null
    const eff = c ? effective(c) : null
    const p = eff?.project || getProject(projectId)
    const chatCwd = eff?.cwd || p?.cwd || getSettings().defaultCwd
    const activeDir = (folder && fs.existsSync(folder)) ? folder : chatCwd
    const attachedFiles = []
    if (c) {
      for (const m of c.messages || []) {
        for (const f of m.files || []) if (f?.path && fs.existsSync(f.path)) attachedFiles.push(f.path)
        for (const f of m.outputs || []) if (typeof f === 'string' && fs.existsSync(f)) attachedFiles.push(f)
        for (const a of m.answers || []) for (const f of a.outputs || []) if (typeof f === 'string' && fs.existsSync(f)) attachedFiles.push(f)
      }
    }
    const roots = [activeDir, chatCwd, ...workbenchExtraRoots, ...attachedFiles]
    return { cwd: activeDir, chatCwd, roots, attachedFiles: [...new Set(attachedFiles)], project: p, pythonVenv: eff?.pythonVenv || p?.pythonVenv || null }
  }
  handle('workbench:list', arg => {
    const { cwd, chatCwd, attachedFiles } = workbenchContext(arg)
    const attached = attachedFiles.map(file => {
      try {
        const st = fs.statSync(file)
        return { path: file, rel: path.basename(file), name: path.basename(file), ext: path.extname(file).toLowerCase(), kind: Workbench.classifyKind(file), bytes: st.size, mtimeMs: st.mtimeMs, attached: true }
      } catch { return null }
    }).filter(Boolean)
    return { cwd, chatCwd, files: Workbench.listWorkspaceFiles(cwd), attached }
  })
  handle('workbench:pickFolder', async () => {
    const r = await dialog.showOpenDialog(host.win, { properties: ['openDirectory'] })
    if (r.canceled || !r.filePaths[0]) return null
    const folder = r.filePaths[0]
    workbenchExtraRoots.add(folder)
    return { folder, files: Workbench.listWorkspaceFiles(folder) }
  })
  handle('workbench:pickFile', async arg => {
    const ctx = workbenchContext(arg)
    const r = await dialog.showOpenDialog(host.win, {
      defaultPath: fs.existsSync(ctx.cwd) ? ctx.cwd : os.homedir(),
      properties: ['openFile'],
      filters: [
        { name: 'Scripts, Data, Docs, Slides & PDFs', extensions: ['py', 'r', 'R', 'js', 'ts', 'md', 'txt', 'json', 'yaml', 'yml', 'sql', 'csv', 'tsv', 'xlsx', 'docx', 'pptx', 'pdf', 'png', 'jpg', 'jpeg', 'svg', 'webp'] },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (r.canceled || !r.filePaths[0]) return null
    const file = r.filePaths[0]
    workbenchExtraRoots.add(file)
    workbenchExtraRoots.add(path.dirname(file))
    return Workbench.readWorkbenchFile([...ctx.roots, file, path.dirname(file)], file)
  })
  handle('workbench:openExternalPath', arg => {
    const file = String(arg?.file || '')
    if (!file || !path.isAbsolute(file) || !fs.existsSync(file)) throw new Error('File not found')
    const st = fs.lstatSync(file)
    if (!st.isFile() || st.isSymbolicLink()) throw new Error('Select a regular file')
    workbenchExtraRoots.add(file)
    workbenchExtraRoots.add(path.dirname(file))
    const ctx = workbenchContext(arg)
    return Workbench.readWorkbenchFile([...ctx.roots, file, path.dirname(file)], file)
  })
  handle('workbench:read', arg => {
    const { roots } = workbenchContext(arg)
    return Workbench.readWorkbenchFile(roots, arg.file)
  })
  handle('workbench:pdfText', async arg => {
    const { roots } = workbenchContext(arg)
    const { abs } = Workbench.resolveWorkspaceFile(roots, arg.file, { mustExist: true })
    return { path: abs, text: await extractText(abs) }
  })
  handle('workbench:save', arg => {
    const { roots } = workbenchContext(arg)
    return Workbench.saveWorkbenchFile(roots, arg.file, arg.content, { expectedSha256: arg.expectedSha256 || null, force: !!arg.force })
  })
  handle('workbench:create', arg => {
    const { cwd } = workbenchContext(arg)
    workbenchExtraRoots.add(cwd)
    return Workbench.createWorkbenchFile(cwd, arg.relPath, arg.initialContent || '')
  })
  handle('workbench:editDocx', arg => {
    const { roots } = workbenchContext(arg)
    const { abs } = Workbench.resolveWorkspaceFile(roots, arg.file, { mustExist: true })
    const results = {}
    if (Array.isArray(arg.replacements) && arg.replacements.length) results.replacements = editDocx(abs, arg.replacements)
    if (Array.isArray(arg.operations) && arg.operations.length) results.structure = editDocxStructure(abs, arg.operations)
    return { ...results, doc: Workbench.readWorkbenchFile(roots, abs) }
  })
  handle('workbench:redlineDocx', arg => {
    const { roots } = workbenchContext(arg)
    const { abs } = Workbench.resolveWorkspaceFile(roots, arg.file, { mustExist: true })
    const res = applyDocxRedlines(abs, arg.edits, { author: arg.author || getSettings().displayName || 'Quorum' })
    return { ...res, doc: Workbench.readWorkbenchFile(roots, abs) }
  })
  handle('workbench:commentDocx', arg => {
    const { roots } = workbenchContext(arg)
    const { abs } = Workbench.resolveWorkspaceFile(roots, arg.file, { mustExist: true })
    const author = arg.author || getSettings().displayName || 'Quorum'
    const res = addDocxComments(abs, arg.comments, { author, initials: author.slice(0, 2).toUpperCase() })
    return { ...res, doc: Workbench.readWorkbenchFile(roots, abs) }
  })
  handle('workbench:diff', arg => {
    const { roots } = workbenchContext(arg)
    return Workbench.getFileDiff(roots, arg.file, arg.backupPath || null)
  })
  handle('workbench:revert', arg => {
    const { roots } = workbenchContext(arg)
    return Workbench.revertFileToBackup(roots, arg.file, arg.backupPath || null)
  })
  handle('workbench:saveXlsx', arg => {
    const { roots } = workbenchContext(arg)
    return Workbench.saveXlsxEdits(roots, arg.file, arg.sheetIndex || 0, arg.cellUpdates || [])
  })
  handle('workbench:tableStats', arg => {
    return Workbench.summarizeTable(arg.headers || [], arg.rows || [])
  })
  handle('workbench:runScript', async arg => {
    const { roots, pythonVenv } = workbenchContext(arg)
    const { abs, root } = Workbench.resolveWorkspaceFile(roots, arg.file, { mustExist: true })
    const key = arg.chatId || 'default'
    if (workbenchRuns.has(key)) throw new Error('A workbench script is already running. Cancel it first.')
    const ac = new AbortController()
    workbenchRuns.set(key, ac)
    try {
      return await runScientificScript({
        scriptPath: abs,
        workspaceRoot: root,
        projectVenv: pythonVenv,
        inputs: Array.isArray(arg.inputs) ? arg.inputs : [],
        python: getSettings().pythonPath || 'python',
        signal: ac.signal,
      })
    } finally { workbenchRuns.delete(key) }
  })
  handle('workbench:cancelScript', ({ chatId } = {}) => {
    const ac = workbenchRuns.get(chatId || 'default')
    if (!ac) return false
    ac.abort()
    return true
  })
}
