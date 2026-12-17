function completedChatStatus(chat, activeChatId = null) {
  const last = chat.messages?.at(-1)
  if (last?.paused) return 'paused'
  if (last?.stopped || (last?.role === 'quorum' && last.answers?.length && last.answers.every(a => a.stopped || a.failed) && last.answers.some(a => a.stopped))) return 'cancelled'
  if (last?.failed || (last?.role === 'quorum' && last.answers?.length && last.answers.every(a => a.failed))) return 'failed'
  return activeChatId === chat.id ? 'idle' : 'completed-unread'
}

function recoverInterruptedChat(chat) {
  if (!chat || !Array.isArray(chat.messages)) return false
  const pending = chat.messages.some(m => m.pending || m.awaiting || (m.role === 'quorum' && m.pending))
  if (!pending && !['working', 'needs-input', 'multiple-agents'].includes(chat.status)) return false
  chat.status = 'paused'
  for (const message of chat.messages) {
    if (message.pending) { message.pending = false; message.stopped = true; message.paused = true; message.error = 'Interrupted when Quorum closed.' }
    delete message.awaiting
    if (message.compare?.pending) { message.compare.pending = false; message.compare.stopped = true; message.compare.error = 'Interrupted when Quorum closed.' }
    for (const answer of message.answers || []) if (answer.pending) {
      answer.pending = false; answer.stopped = true; answer.paused = true; answer.error = 'Interrupted when Quorum closed.'
    }
  }
  return true
}

class ConversationTaskRegistry extends Map {
  start(chatId, controller = new AbortController()) {
    if (this.has(chatId)) throw new Error('This conversation already has a running task')
    controller.pauseRequested = false
    this.set(chatId, controller)
    return controller
  }
  pause(chatId) {
    const task = this.get(chatId)
    if (!task) return false
    task.pauseRequested = true
    task.abort()
    return true
  }
  isPauseRequested(chatId) {
    return !!this.get(chatId)?.pauseRequested
  }
  stop(chatId) {
    const task = this.get(chatId)
    if (!task) return false
    task.pauseRequested = false
    task.abort()
    return true
  }
  finish(chatId, controller) {
    if (controller && this.get(chatId) !== controller) return false
    return this.delete(chatId)
  }
}

module.exports = { completedChatStatus, recoverInterruptedChat, ConversationTaskRegistry }
