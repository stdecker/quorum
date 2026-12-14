const test = require('node:test')
const assert = require('node:assert/strict')
const { completedChatStatus, recoverInterruptedChat, ConversationTaskRegistry } = require('../src/conversation_state')

test('conversation completion is unread until opened and classifies failures/cancellation', () => {
  const chat = { id: 'c1', messages: [{ role: 'assistant', text: 'done' }] }
  assert.equal(completedChatStatus(chat), 'completed-unread')
  assert.equal(completedChatStatus(chat, 'c1'), 'idle')
  chat.messages[0].failed = true
  assert.equal(completedChatStatus(chat), 'failed')
  chat.messages[0].stopped = true
  assert.equal(completedChatStatus(chat), 'cancelled')
  assert.equal(completedChatStatus({ id: 'c2', messages: [{ role: 'quorum', answers: [{ stopped: true }, { stopped: true }] }] }), 'cancelled')
})

test('interrupted concurrent chat state is persisted as paused and pending work is stopped', () => {
  const chat = { status: 'multiple-agents', messages: [{ pending: true }, { role: 'quorum', answers: [{ pending: true }] }] }
  assert.equal(recoverInterruptedChat(chat), true)
  assert.equal(chat.status, 'paused')
  assert.equal(chat.messages[0].pending, false)
  assert.equal(chat.messages[0].stopped, true)
  assert.equal(chat.messages[1].answers[0].stopped, true)
  assert.equal(recoverInterruptedChat(chat), false)
})

test('parallel conversation controllers remain isolated when one chat is cancelled', async () => {
  const registry = new ConversationTaskRegistry()
  const a = registry.start('chat-a'), b = registry.start('chat-b')
  const aStopped = new Promise(resolve => a.signal.addEventListener('abort', () => resolve(true), { once: true }))
  assert.equal(registry.stop('chat-a'), true)
  assert.equal(await aStopped, true)
  assert.equal(b.signal.aborted, false)
  assert.equal(registry.has('chat-b'), true)
  assert.throws(() => registry.start('chat-b'), /already has a running task/)
  registry.finish('chat-a', a)
  registry.finish('chat-b', b)
  assert.equal(registry.size, 0)
})
