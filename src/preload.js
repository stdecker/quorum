// The only bridge between the window and the main process.
const { contextBridge, ipcRenderer, webUtils } = require('electron')

const invoke = (ch, arg) => ipcRenderer.invoke(ch, arg)
const listen = (ch, fn) => {
  const h = (_e, payload) => fn(payload)
  ipcRenderer.on(ch, h)
  return () => ipcRenderer.removeListener(ch, h)
}

contextBridge.exposeInMainWorld('hub', {
  models: opts => invoke('models:list', opts),
  settings: () => invoke('settings:get'),
  setSettings: patch => invoke('settings:set', patch),
  projects: () => invoke('projects:list'),
  saveProject: p => invoke('project:save', p),
  deleteProject: id => invoke('project:delete', id),
  listChats: () => invoke('chats:list'),
  getChat: id => invoke('chat:get', id),
  createChat: arg => invoke('chat:create', arg),
  deleteChat: id => invoke('chat:delete', id),
  updateChat: (id, patch) => invoke('chat:update', { id, patch }),
  editFrom: (chatId, msgId) => invoke('chat:editFrom', { chatId, msgId }),
  send: arg => invoke('chat:send', arg),
  stop: id => invoke('chat:stop', id),
  check: (chatId, msgId) => invoke('chat:check', { chatId, msgId }),
  stronger: (chatId, msgId) => invoke('chat:stronger', { chatId, msgId }),
  approve: (msgId, choice) => invoke('auto:approve', { msgId, choice }),
  compare: (chatId, msgId) => invoke('chat:compare', { chatId, msgId }),
  exportChat: arg => invoke('chat:export', arg),
  usage: () => invoke('usage:summary'),
  skills: () => invoke('skills:list'),
  connectors: fresh => invoke('connectors:list', fresh),
  sources: () => invoke('sources:status'),
  githubSignIn: () => invoke('sources:githubSignIn'),
  deckInfo: () => invoke('deck:info'),
  addTemplate: arg => invoke('deck:addTemplate', arg),
  buildDeck: (chatId, msgId) => invoke('deck:build', { chatId, msgId }),
  reviewDeck: (chatId, msgId) => invoke('deck:review', { chatId, msgId }),
  pickTemplate: () => invoke('dialog:pickTemplate'),
  settingsDefaults: () => invoke('settings:defaults'),
  pullModel: name => invoke('ollama:pull', name),
  cancelPull: name => invoke('ollama:cancelPull', name),
  deleteModel: name => invoke('ollama:delete', name),
  openFile: p => invoke('file:open', p),
  revealFile: p => invoke('file:reveal', p),
  pickFiles: () => invoke('dialog:pickFiles'),
  pickFolder: () => invoke('dialog:pickFolder'),
  toolStatus: () => invoke('tools:status'),
  openExternal: url => invoke('shell:open', url),
  pathOf: file => webUtils.getPathForFile(file),
  onStream: fn => listen('chat:stream', fn),
  onChanged: fn => listen('chat:changed', fn),
  onError: fn => listen('app:error', fn),
  onPull: fn => listen('ollama:progress', fn),
  onTheme: fn => listen('theme:changed', fn),
})
