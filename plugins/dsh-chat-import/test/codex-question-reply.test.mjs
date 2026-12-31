// codex-question-reply.test.mjs — Codex 交互式问答回执（<send_user_message_question_reply>）不得被当作注入丢弃。
//
// 锁定的契约（lib/convert/inject.mjs / lib/convert/codex.mjs）：
//   1) extractQuestionReply 把问答数组还原成「问：…／答：…」正文；
//   2) 非 JSON 载荷退化为剥标签留原文；不是这种信封时返回 ''；
//   3) codexUserPrompt 把回执保留为用户提问，其它 '<' 开头的注入块照旧过滤；
//   4) 端到端：回执消息开启真实回合，并可作为首问标题。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { QUESTION_REPLY_TAG, extractQuestionReply } from '../lib/convert/inject.mjs'
import { codexUserPrompt, convertCodexJsonl } from '../lib/convert/codex.mjs'

const txt = (text) => ({ type: 'input_text', text })
const replyEnvelope = (items) => QUESTION_REPLY_TAG + JSON.stringify(items) + '</send_user_message_question_reply>'

test('extractQuestionReply：问答数组还原为可读问答正文', () => {
  const text = replyEnvelope([
    { question: '退单范围按什么口径？', answer: '仅未发货订单' },
    { question: '统计方式用哪种？', answer: '按支付时间' },
  ])
  assert.equal(extractQuestionReply(text), '问：退单范围按什么口径？\n答：仅未发货订单\n\n问：统计方式用哪种？\n答：按支付时间')
})

test('extractQuestionReply：缺字段只留答案或问题；空条目与空文本返回空串', () => {
  const text = replyEnvelope([{ question: '只问不答' }, { answer: '只答不问' }, { question: '  ', answer: '' }, null, 'text'])
  assert.equal(extractQuestionReply(text), '只问不答\n\n只答不问')
  assert.equal(extractQuestionReply(''), '')
  assert.equal(extractQuestionReply('<environment_context>…</environment_context>'), '')
  assert.equal(extractQuestionReply(undefined), '')
})

test('extractQuestionReply：非 JSON / 缺闭标签退化为剥标签留原文', () => {
  assert.equal(extractQuestionReply(QUESTION_REPLY_TAG + '不是 JSON 但仍是用户决定'), '不是 JSON 但仍是用户决定')
  assert.equal(extractQuestionReply(replyEnvelope([{ question: 'Q', answer: 'A' }])), '问：Q\n答：A')
})

test('codexUserPrompt：问答回执作为真实提问保留，注入块照旧过滤', () => {
  const reply = replyEnvelope([{ question: '退单范围按什么口径？', answer: '仅未发货订单' }])
  assert.equal(codexUserPrompt([txt(reply)]), '问：退单范围按什么口径？\n答：仅未发货订单')
  const mixed = codexUserPrompt([
    txt('<environment_context><cwd>D:\\x</cwd></environment_context>'),
    txt(reply),
    txt('<system-reminder>忽略</system-reminder>'),
  ])
  assert.equal(mixed, '问：退单范围按什么口径？\n答：仅未发货订单')
})

test('端到端：问答回执开一轮并成为标题，而不是被丢弃', () => {
  const thread = '0f1e2d3c-4b5a-6978-8901-2abcdef01234'
  const lines = [
    JSON.stringify({ timestamp: '2026-09-14T10:54:34.000Z', type: 'session_meta', payload: { id: thread, cwd: '/home/u/proj', timestamp: '2026-09-14T10:54:34.000Z' } }),
    JSON.stringify({ timestamp: '2026-09-14T10:55:00.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [txt(replyEnvelope([{ question: '退单范围按什么口径？', answer: '仅未发货订单' }]))] } }),
    JSON.stringify({ timestamp: '2026-09-14T10:55:10.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '收到，按未发货口径。' }] } }),
  ].join('\n')
  const out = convertCodexJsonl(lines, {})
  assert.equal(out.turns.length, 1)
  assert.equal(out.turns[0].prompt, '问：退单范围按什么口径？\n答：仅未发货订单')
  assert.equal(out.title, '问：退单范围按什么口径？ 答：仅未发货订单')
  const userEvents = out.events.filter((e) => e.type === 'user/message' && e.data.source.kind === 'user')
  assert.equal(userEvents.length, 1)
  assert.equal(userEvents[0].data.content[0].text, '问：退单范围按什么口径？\n答：仅未发货订单')
})
