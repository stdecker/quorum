const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')

const DEFAULT_PACKAGES = ['numpy', 'pandas', 'scipy', 'statsmodels', 'matplotlib', 'seaborn', 'sklearn', 'pptx', 'yaml']
const PYTHON_PROBE = `import importlib.util,importlib.metadata,importlib,json,sys; names=${JSON.stringify(DEFAULT_PACKAGES)}; aliases={'sklearn':'scikit-learn','pptx':'python-pptx','yaml':'PyYAML'}; probes={'statsmodels':'statsmodels.formula.api'}; packages={}; versions={}; errors={};\nfor n in names:\n try:\n  if not importlib.util.find_spec(n): packages[n]=False; continue\n  importlib.import_module(probes.get(n,n)); packages[n]=True; versions[n]=importlib.metadata.version(aliases.get(n,n))\n except Exception as e: packages[n]=False; errors[n]=type(e).__name__+': '+str(e)\nprint(json.dumps({'version':sys.version,'executable':sys.executable,'packages':packages,'packageVersions':versions,'packageErrors':errors}))`
const R_PROBE = `pkgs <- c('stats','lme4','ggplot2','dplyr','readr','broom','lmerTest','emmeans'); cat(as.character(getRversion()), '\\n'); for (p in pkgs) cat(p, '\\t', if (requireNamespace(p, quietly=TRUE)) as.character(packageVersion(p)) else '', '\\n', sep='')`
const hashFile = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const under = (root, file) => { const rel = path.relative(root, file); return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel) }

function execute(program, args, { cwd, signal, timeoutMs = 30_000, maxOutput = 1_000_000, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd, env: { ...env, PYTHONIOENCODING: 'utf-8', MPLBACKEND: 'Agg' }, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = '', timedOut = false, aborted = false, settled = false
    const collect = (which, chunk) => { const next = which + chunk.toString(); return next.length > maxOutput ? next.slice(-maxOutput) : next }
    child.stdout.on('data', chunk => { stdout = collect(stdout, chunk) })
    child.stderr.on('data', chunk => { stderr = collect(stderr, chunk) })
    const kill = () => {
      try {
        if (process.platform === 'win32' && child.pid) {
          const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, shell: false, stdio: 'ignore' })
          killer.on('error', () => { try { child.kill() } catch {} })
          killer.on('close', code => { if (code !== 0) { try { child.kill() } catch {} } })
        } else child.kill('SIGTERM')
      } catch { try { child.kill() } catch {} }
    }
    const timer = setTimeout(() => { timedOut = true; kill() }, Math.max(1000, timeoutMs))
    const onAbort = () => { aborted = true; kill() }
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    child.on('error', error => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(error) })
    child.on('close', code => {
      if (settled) return
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort)
      resolve({ code, stdout, stderr, timedOut, aborted })
    })
  })
}

function venvPythonFrom(dirOrExe) {
  if (!dirOrExe || typeof dirOrExe !== 'string') return null
  const abs = path.resolve(dirOrExe)
  try {
    const st = fs.statSync(abs)
    if (st.isFile()) return { executable: abs, venvDir: path.dirname(path.dirname(abs)) }
    if (st.isDirectory()) {
      const candidates = process.platform === 'win32'
        ? [path.join(abs, 'Scripts', 'python.exe'), path.join(abs, 'python.exe')]
        : [path.join(abs, 'bin', 'python3'), path.join(abs, 'bin', 'python')]
      for (const exe of candidates) if (fs.existsSync(exe)) return { executable: exe, venvDir: abs }
    }
  } catch {}
  return null
}

function resolvePythonExecutable({ workspaceRoot = null, projectVenv = null, configuredPython = 'python' } = {}) {
  if (projectVenv) {
    const explicit = venvPythonFrom(projectVenv)
    if (explicit) return { ...explicit, source: 'project-venv' }
  }
  if (workspaceRoot && fs.existsSync(workspaceRoot)) {
    for (const name of ['.venv', 'venv']) {
      const found = venvPythonFrom(path.join(workspaceRoot, name))
      if (found) return { ...found, source: 'workspace-venv' }
    }
  }
  return { executable: configuredPython || 'python', venvDir: null, source: 'configured' }
}

async function createProjectVenv(workspaceRoot, { basePython = 'python', dirName = '.venv', signal } = {}) {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) throw new Error('Workspace folder does not exist')
  if (!/^[A-Za-z0-9._-]+$/.test(dirName) || dirName === '.' || dirName === '..') throw new Error('Invalid virtual environment folder name')
  const root = fs.realpathSync(workspaceRoot)
  const targetDir = path.resolve(root, dirName)
  if (!under(root, targetDir)) throw new Error('Virtual environment must stay inside the authorized workspace')
  const existing = venvPythonFrom(targetDir)
  if (existing) {
    const probe = await discoverScientificEnvironment({ python: existing.executable, signal })
    return { created: false, venvDir: targetDir, executable: existing.executable, environment: probe }
  }
  if (fs.existsSync(targetDir)) throw new Error(`Folder ${dirName} already exists and does not contain a Python virtual environment`)
  const proc = await execute(basePython, ['-m', 'venv', targetDir], { cwd: root, signal, timeoutMs: 120_000 })
  if (proc.code !== 0) throw new Error(`Could not create Python venv: ${(proc.stderr || proc.stdout).slice(-500)}`)
  const created = venvPythonFrom(targetDir)
  if (!created) throw new Error('Virtual environment finished without creating a Python executable')
  const probe = await discoverScientificEnvironment({ python: created.executable, signal })
  return { created: true, venvDir: targetDir, executable: created.executable, environment: probe }
}

async function discoverScientificEnvironment({ python = 'python', rscript = 'Rscript', workspaceRoot = null, projectVenv = null, signal } = {}) {
  const resolved = resolvePythonExecutable({ workspaceRoot, projectVenv, configuredPython: python })
  const result = { python: { available: false, executable: resolved.executable, source: resolved.source, venvDir: resolved.venvDir, packages: {}, packageVersions: {}, packageErrors: {}, guidance: 'Install Python 3 and select its executable in Quorum Settings.' }, R: { available: false, executable: rscript, packages: {}, packageVersions: {}, guidance: 'Install R, ensure Rscript is on PATH, and install required packages with install.packages().' } }
  const probePython = async () => {
    try {
      const p = await execute(resolved.executable, ['-c', PYTHON_PROBE], { timeoutMs: 15_000, signal })
      if (p.code === 0) { const parsed = JSON.parse(p.stdout); Object.assign(result.python, { available: true, version: parsed.version.trim(), executable: parsed.executable, packages: parsed.packages, packageVersions: parsed.packageVersions, packageErrors: parsed.packageErrors }); const broken = Object.entries(parsed.packageErrors).map(([name, error]) => `${name}: ${error}`); if (broken.length) result.python.guidance = `Python is available, but some scientific packages fail to import. Create or select a project .venv with compatible versions; ${broken.join('; ')}` }
      else result.python.guidance = `Python probe failed: ${p.stderr.slice(-500)}`
    } catch (e) { result.python.guidance = `Python unavailable (${e.message}). Install Python 3 or set Quorum's Python path.` }
  }
  const probeR = async () => {
    try {
      const r = await execute(rscript, ['-e', R_PROBE], { timeoutMs: 15_000, signal })
      if (r.code === 0) {
        const [version, ...lines] = r.stdout.trim().split(/\r?\n/)
        const packageVersions = Object.fromEntries(lines.map(line => { const [name, installedVersion] = line.split('\t'); return [name, installedVersion || null] }))
        Object.assign(result.R, { available: true, version, packages: Object.fromEntries(Object.entries(packageVersions).map(([name, version]) => [name, !!version])), packageVersions })
      } else result.R.guidance = `Rscript probe failed: ${r.stderr.slice(-500)}`
    } catch (e) { result.R.guidance = `Rscript unavailable (${e.message}). Install R from CRAN and restart Quorum so PATH is refreshed.` }
  }
  await Promise.all([probePython(), probeR()])
  return result
}

function manifestFiles(root) {
  return ['requirements.txt', 'pyproject.toml', 'environment.yml', 'environment.yaml', 'renv.lock', 'DESCRIPTION'].filter(name => fs.existsSync(path.join(root, name))).map(name => ({ path: name, bytes: fs.statSync(path.join(root, name)).size, sha256: hashFile(path.join(root, name)) }))
}

function snapshotFileMetadata(root, out = {}, base = root) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name === '.quorum' || entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.venv' || entry.name === 'venv') continue
    const file = path.join(root, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) snapshotFileMetadata(file, out, base)
    else if (entry.isFile()) {
      const st = fs.statSync(file)
      const rel = path.relative(base, file).split(path.sep).join('/')
      out[rel] = { bytes: st.size, mtimeMs: st.mtimeMs }
    }
  }
  return out
}

function snapshotFiles(root, out = {}, base = root) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name === '.quorum' || entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.venv' || entry.name === 'venv') continue
    const file = path.join(root, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) snapshotFiles(file, out, base)
    else if (entry.isFile()) { const rel = path.relative(base, file).split(path.sep).join('/'); out[rel] = { sha256: hashFile(file), bytes: fs.statSync(file).size } }
  }
  return out
}

async function runScientificScript({ runtime, scriptPath, workspaceRoot, projectVenv = null, inputs = [], timeoutMs = 10 * 60_000, signal, python = 'python', rscript = 'Rscript', onActivity = () => {} }) {
  const root = fs.realpathSync(workspaceRoot)
  const script = path.resolve(root, scriptPath)
  if (!under(root, script)) throw new Error('Scientific script must be inside the authorized project workspace')
  const actual = fs.realpathSync(script)
  if (!under(root, actual) || !fs.statSync(actual).isFile()) throw new Error('Scientific script cannot escape the authorized workspace')
  if (fs.statSync(actual).size > 10 * 1024 * 1024) throw new Error('Scientific script exceeds the 10 MB limit')
  const ext = path.extname(actual).toLowerCase()
  const chosen = runtime || (ext === '.r' ? 'Rscript' : ext === '.py' ? 'python' : '')
  if (!['python', 'Rscript'].includes(chosen) || (chosen === 'python' && ext !== '.py') || (chosen === 'Rscript' && ext !== '.r')) throw new Error('Choose a matching Python (.py) or R (.R) script')
  const resolvedPython = chosen === 'python' ? resolvePythonExecutable({ workspaceRoot: root, projectVenv, configuredPython: python }) : null
  const executable = chosen === 'python' ? resolvedPython.executable : rscript
  const entry = path.relative(root, actual).split(path.sep).join('/')
  const runId = `${Date.now()}-${randomUUID()}`
  const manifestDir = path.join(root, '.quorum', 'analysis')
  fs.mkdirSync(manifestDir, { recursive: true })
  const startedMs = Date.now()
  const startedAt = new Date(startedMs).toISOString()
  const before = snapshotFileMetadata(root)
  const inputFiles = inputs.map(rel => {
    const file = path.resolve(root, rel)
    if (!under(root, file) || !fs.existsSync(file) || !fs.statSync(file).isFile() || !under(root, fs.realpathSync(file))) throw new Error(`Analysis input escapes the workspace or does not exist: ${rel}`)
    return { path: path.relative(root, file).split(path.sep).join('/'), bytes: fs.statSync(file).size, sha256: hashFile(file) }
  })
  const input = { runtime: chosen, executable, pythonSource: resolvedPython?.source || null, venvDir: resolvedPython?.venvDir || null, script: entry, scriptSha256: hashFile(actual), inputs: inputFiles, dependencies: manifestFiles(root), startedAt, timeoutMs }
  onActivity(`Running ${chosen} script ${entry} in the authorized project workspace`)
  const proc = await execute(executable, chosen === 'python' ? ['-u', actual] : [actual], { cwd: root, signal, timeoutMs, maxOutput: 2_000_000 })
  const after = snapshotFileMetadata(root)
  const artifacts = Object.entries(after)
    .filter(([name, value]) => name !== entry && (!before[name] || before[name].bytes !== value.bytes || before[name].mtimeMs !== value.mtimeMs))
    .map(([name, value]) => {
      const full = path.join(root, ...name.split('/'))
      return { path: full, bytes: value.bytes, sha256: hashFile(full) }
    })
  const status = proc.aborted ? 'cancelled' : proc.timedOut ? 'timed-out' : proc.code === 0 ? 'completed' : 'failed'
  const record = { id: runId, ...input, finishedAt: new Date().toISOString(), status, exitCode: proc.code, stdout: proc.stdout, stderr: proc.stderr, artifacts }
  const recordPath = path.join(manifestDir, `${runId}.json`)
  const temp = `${recordPath}.tmp`
  fs.writeFileSync(temp, JSON.stringify(record, null, 2), { flag: 'wx' })
  fs.renameSync(temp, recordPath)
  if (status !== 'completed') throw Object.assign(new Error(proc.timedOut ? `Scientific script timed out after ${timeoutMs} ms` : proc.aborted ? 'Scientific script was cancelled' : `Scientific script exited with code ${proc.code}: ${proc.stderr.slice(-500)}`), { record, recordPath })
  return { ...record, recordPath, verified: fs.existsSync(recordPath) && JSON.parse(fs.readFileSync(recordPath, 'utf8')).scriptSha256 === input.scriptSha256 }
}

module.exports = { discoverScientificEnvironment, runScientificScript, resolvePythonExecutable, createProjectVenv, venvPythonFrom, manifestFiles, snapshotFiles, snapshotFileMetadata, execute }
