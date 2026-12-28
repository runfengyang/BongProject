const assert = require('node:assert/strict')
const fs = require('node:fs')
const zlib = require('node:zlib')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { DatabaseService } = require('../electron/services/database-service')
const { AssetService } = require('../electron/services/asset-service')
const { ChatService } = require('../electron/services/chat-service')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-chat-'))
const home = path.join(tmp, 'home')
const sourceDir = path.join(tmp, 'source')
fs.mkdirSync(sourceDir, { recursive: true })
fs.writeFileSync(path.join(sourceDir, 'chapter.pdf'), 'paper')
const sessionDir = path.join(home, '.kimi-code', 'sessions', 'wm_check', 'session_check')
const agentDir = path.join(sessionDir, 'agents', 'main')
const mediaDir = path.join(sessionDir, 'media')
fs.mkdirSync(agentDir, { recursive: true })
fs.mkdirSync(mediaDir, { recursive: true })
fs.writeFileSync(path.join(mediaDir, 'f_check.png'), Buffer.from('not-decoded-by-the-indexer'))
const wire = path.join(agentDir, 'wire.jsonl')
fs.writeFileSync(path.join(sessionDir, 'state.json'), JSON.stringify({
  title: '中文问题 \\(x=\\frac{1}{2}\\)',
  cwd: sourceDir,
  createdAt: 100,
  updatedAt: 200,
  agents: {
    main: { type: 'main' },
    'agent-1': { type: 'sub', labels: { profileName: 'coder' } }
  }
}))

const append = (role, kind, text, extra = {}) => ({
  type: 'context.append_message',
  message: {
    role,
    origin: kind ? { kind } : undefined,
    content: [{ type: 'text', text }],
    ...extra
  },
  time: 110
})
const loop = event => ({ type: 'context.append_loop_event', event, time: 160 })
const records = [
  { type: 'metadata', created_at: 100 },
  { type: 'profile.bind', modelAlias: 'check-model' },
  { type: 'turn.prompt', turnId: '0' },
  append('user', 'user', '中文问题 \\(x=\\frac{1}{2}\\)', {
    content: [
      { type: 'text', text: '中文问题 \\(x=\\frac{1}{2}\\)' },
      { type: 'image_url', imageUrl: { url: 'kimi-file://f_check', name: 'demo.png' } }
    ]
  }),
  append('system', 'injection', 'SECRET SYSTEM PROMPT'),
  append('user', 'injection', '<system-reminder>DO NOT SHOW</system-reminder>'),
  append('user', 'skill_activation', '<skill-loaded>HIDDEN SKILL</skill-loaded>'),
  append('user', 'user', '东京风格', {
    origin: {
      kind: 'user',
      attachments: [{ name: '东京风格.epub', mediaType: 'application/epub+zip', size: 10, path: '/tmp/东京风格.epub' }],
      clientMetadata: [{ kimi_code_composer: { attachments: [{ name: '东京风格.epub', kind: 'file', mediaType: 'application/epub+zip', fileId: 'f_book', mediaOrdinal: 1 }] } }]
    },
    content: [
      { type: 'text', text: '东京风格.epub' },
      { type: 'text', text: 'Attached file "东京风格.epub" (application/epub+zip, 10 bytes): /tmp/东京风格.epub — open it with the Read tool' }
    ]
  }),
  append('user', 'user', 'User activated the skill "demo-skill".', {
    origin: { kind: 'skill_activation', trigger: 'user-slash', skillName: 'demo-skill', skillArgs: '画一只猫' },
    content: [{ type: 'text', text: 'User activated the skill "demo-skill".\n\n<skill-loaded>HIDDEN SKILL BODY</skill-loaded>' }]
  }),
  append('user', 'skill_activation', '<skill-loaded>HIDDEN MODEL SKILL</skill-loaded>', {
    origin: { kind: 'skill_activation', trigger: 'model-tool', skillName: 'ai-tool-skill', skillArgs: 'AI SHOULD NOT SHOW' },
    content: [{ type: 'text', text: 'Skill tool loaded instructions for this request.\n\n<skill-loaded>HIDDEN MODEL SKILL BODY</skill-loaded>' }]
  }),
  append('user', 'skill_activation', '<skill-loaded>HIDDEN NESTED SKILL</skill-loaded>', {
    origin: { kind: 'skill_activation', trigger: 'nested-skill', skillName: 'nested-skill', skillArgs: '' },
    content: [{ type: 'text', text: 'Skill tool loaded instructions for this request.\n\n<skill-loaded>HIDDEN NESTED SKILL BODY</skill-loaded>' }]
  }),
  append('user', 'compaction_summary', 'HIDDEN COMPACTION'),
  append('assistant', null, 'DUPLICATE ASSISTANT APPEND'),
  loop({ type: 'step.begin', uuid: 'step-1', turnId: '0', step: 1 }),
  loop({ type: 'content.part', uuid: 'think-1', turnId: '0', step: 1, block: 0, startedAt: 120, durationMs: 1500, part: { type: 'think', think: '思考中文' } }),
  loop({ type: 'tool.call', uuid: 'call-event-1', turnId: '0', step: 1, toolCallId: 'call-1', name: 'Bash', args: { command: 'printf ok' }, display: { kind: 'bash', command: 'printf ok' } }),
  loop({ type: 'tool.result', toolCallId: 'call-1', result: { output: 'ok', isError: false, durationMs: 25 } }),
  loop({ type: 'content.part', uuid: 'text-1', turnId: '0', step: 1, block: 1, startedAt: 150, durationMs: 500, part: { type: 'text', text: '回答 **加粗** 与 \\(1+\\frac12\\)' } }),
  { type: 'turn.ended', turnId: '0' }
]
fs.writeFileSync(wire, records.map(record => JSON.stringify(record)).join('\n'))
const subAgentDir = path.join(sessionDir, 'agents', 'agent-1')
fs.mkdirSync(subAgentDir, { recursive: true })
const subWire = path.join(subAgentDir, 'wire.jsonl')
fs.writeFileSync(subWire, [
  append('user', 'task', '完成子任务'),
  append('user', 'injection', 'SUBAGENT INTERNAL HIDDEN'),
  loop({ type: 'content.part', uuid: 'sub-text-1', turnId: '0', step: 1, block: 0, part: { type: 'text', text: '子任务回答' } })
].map(record => JSON.stringify(record)).join('\n'))

const dbPath = path.join(tmp, 'chat.db')
const database = new DatabaseService(dbPath)
;(async () => {
  const { renderChatMarkdownSource } = await import('../src/utils/chat-markdown.mjs')
  const { buildChatTranscript, countConversationMessages, mergeChatMessages, selectChatRange, selectMessageWindow } = await import('../src/utils/chat-transcript.mjs')
  const inlineMath = renderChatMarkdownSource('公式 \\(1+\\frac12\\) 与 $x^2$')
  assert.ok((inlineMath.match(/class="katex"/g) || []).length >= 2)
  assert.ok(inlineMath.includes('katex-html'))
  const displayMath = renderChatMarkdownSource('\\[\ny=\\frac{1}{x}\n\\]')
  assert.ok(inlineMath.includes('katex-html'))
  assert.ok(displayMath.includes('katex-display'))
  const fencedCode = renderChatMarkdownSource('```tex\n\\(x=\\frac12\\)\n```')
  assert.equal(fencedCode.includes('class="katex"'), false)
  assert.ok(fencedCode.includes('hljs'))
  assert.ok(fencedCode.includes('\\(x=\\frac12\\)'))
  const inlineCode = renderChatMarkdownSource('`\\(x\\)`')
  assert.equal(inlineCode.includes('class="katex"'), false)
  const cjkInline = renderChatMarkdownSource('结论（$t+1$）与，$R^2$。')
  assert.equal((cjkInline.match(/class="katex"/g) || []).length, 2)
  assert.equal(cjkInline.includes('$'), false)
  const unknownMacro = renderChatMarkdownSource('$F_t(T)=E_t^{\\mathbb Q}[\\VIX_T]$')
  assert.ok(unknownMacro.includes('class="katex"'))
  assert.equal(unknownMacro.includes('#cc0000'), false)
  assert.equal(unknownMacro.includes('cc0000'), false)
  const unknownDisplay = renderChatMarkdownSource('\\[\n\\VIX_t^2 = E[\\mathrm{RV}]\n\\]')
  assert.ok(unknownDisplay.includes('katex-display'))
  assert.equal(unknownDisplay.includes('cc0000'), false)
  const currency = renderChatMarkdownSource('价格 $5 和 $10 不一样')
  assert.equal(currency.includes('class="katex"'), false)
  const grouped = buildChatTranscript([
    { seq: 0, role: 'tool', tool_name: 'Read', content: '{}', metadata: { turnId: '1', step: 2, status: 'done', result: 'ok' } },
    { seq: 1, role: 'tool', tool_name: 'Edit', content: '{}', metadata: { turnId: '1', step: 2, status: 'error', result: 'bad' } },
    { seq: 2, role: 'assistant', content: '正文', metadata: {} }
  ])
  assert.equal(grouped.length, 2)
  assert.equal(grouped[0].type, 'activity')
  assert.equal(grouped[0].items.length, 2)
  assert.equal(grouped[0].summary, '读取了 1 个文件 · 编辑了 1 处（1 失败）')
  assert.equal(grouped[1].type, 'assistant')
  assert.equal(
    buildChatTranscript([
      { seq: 0, role: 'assistant', content: '\u200B' },
      { seq: 1, role: 'assistant', content: '\u200B\n' },
      { seq: 2, role: 'assistant', content: '正文' }
    ]).length,
    1,
    '仅含零宽空格的占位消息不应渲染'
  )
  const blankReasoning = buildChatTranscript([
    { seq: 0, role: 'reasoning', content: '\u200B', metadata: { turnId: '1' } },
    { seq: 1, role: 'reasoning', content: '思考', metadata: { turnId: '1' } }
  ])
  assert.equal(blankReasoning.length, 1, '空的 reasoning 占位不应生成分组')
  assert.equal(blankReasoning[0].items.length, 1, '分组只应统计有内容的 thinking 段')
  const skillTranscript = buildChatTranscript([
    { seq: 0, role: 'user', content: '写一首诗', metadata: { skills: [{ id: 'writing_style_english', name: 'writing-style-english' }] } }
  ])
  assert.equal(skillTranscript.length, 1, '技能应与所属用户消息一起渲染为胶囊')
  assert.equal(skillTranscript[0].type, 'user')
  assert.equal(skillTranscript[0].message.metadata.skills[0].name, 'writing-style-english')
  const { turnsToMessages, withdrawnUserText, lastAssistantContent } = await import('../src/utils/kimi-live-transcript.mjs')
  assert.equal(withdrawnUserText({ turn_id: 't9', items: [{ type: 'user_message', item_id: 'u9', text: '撤回前发出的信息', origin: { kind: 'user' } }, { type: 'assistant_message', item_id: 'a9', text: '回答' }] }), '撤回前发出的信息', '撤回后应把该轮用户消息放回输入框')
  assert.equal(withdrawnUserText({ turn_id: 't10', items: [] }), '')
  assert.equal(withdrawnUserText(null), '')
  assert.equal(lastAssistantContent([
    { type: 'user', message: { content: '第一问' } },
    { type: 'assistant', message: { content: '第一条回答' } },
    { type: 'user', message: { content: '第二问' } },
    { type: 'assistant', message: { content: '  最后一条回答  ' } }
  ]), '最后一条回答', '底部复制按钮应只取最后一条助手消息')
  assert.equal(lastAssistantContent([{ type: 'assistant', message: { content: '有内容' } }, { type: 'user', message: { content: '尾用户消息' } }]), '有内容')
  assert.equal(lastAssistantContent([]), '')
  assert.equal(lastAssistantContent(null), '')
  const liveAttachmentMessages = turnsToMessages([{
    turn_id: 't1',
    ordinal: 1,
    items: [
      { type: 'user_message', item_id: 'u1', text: '《东京风格》.epub', attachments: [{ kind: 'file', file_id: 'f_book', name: '《东京风格》.epub', media_type: 'application/epub+zip', ordinal: 1 }], origin: { kind: 'user' } },
      { type: 'user_message', item_id: 'u2', text: 'User activated the skill "ascii-art".\n\n<skill-loaded>HIDDEN</skill-loaded>', attachments: [], skills: [], origin: { kind: 'skill', name: 'ascii-art', args: '' } },
      { type: 'user_message', item_id: 'u3', text: 'Skill tool loaded instructions', attachments: [], skills: [], origin: { kind: 'skill_activation', trigger: 'model-tool', skillName: 'hidden-live-skill', skillArgs: 'AI LIVE HIDDEN' } }
    ]
  }])
  assert.equal(liveAttachmentMessages.length, 2, '模型自己调用的技能不应显示为用户消息')
  assert.equal(liveAttachmentMessages[0].content, '', 'Kimi 仅附件消息应只显示文件胶囊')
  assert.equal(liveAttachmentMessages[0].metadata.attachments[0].name, '《东京风格》.epub')
  assert.equal(liveAttachmentMessages[0].metadata.images.length, 0)
  assert.equal(liveAttachmentMessages[1].content, '', 'Kimi 技能激活不应显示 skill-loaded 正文')
  assert.equal(liveAttachmentMessages[1].metadata.skills[0].name, 'ascii-art')
  const slashSkill = await import('../src/utils/slash-skill.mjs')
  assert.deepEqual(slashSkill.slashTokenAt('帮我看看 /asc', 9), { start: 5, end: 9, query: 'asc' })
  assert.equal(slashSkill.slashTokenAt('请看 https://a.com/', 18), null)
  assert.equal(slashSkill.slashTokenAt('@file/path', 10), null)
  assert.deepEqual(slashSkill.slashTokenAt('请帮我/', 4), { start: 3, end: 4, query: '' })
  const replaced = slashSkill.replaceSlashToken('请用 /asc 画猫', slashSkill.slashTokenAt('请用 /asc 画猫', 7), 'ascii-art')
  assert.equal(replaced.value, '请用 /ascii-art 画猫')
  assert.equal(replaced.caret, 13)
  const moved = slashSkill.replaceSlashToken('/asc请帮我', slashSkill.slashTokenAt('/asc请帮我', 4), 'ascii-art')
  assert.equal(moved.value, '/ascii-art 请帮我')
  const extracted = slashSkill.extractSkillInvocation('帮我 /ascii-art 画一只猫', [{ name: 'ascii-art' }])
  assert.deepEqual(extracted.skill, { name: 'ascii-art', args: '帮我 画一只猫' })
  assert.equal(extracted.text, '帮我 画一只猫')
  assert.equal(slashSkill.extractSkillInvocation('https://a.com/ascii-art', [{ name: 'ascii-art' }]), null)
  assert.equal(slashSkill.extractSkillInvocation('路径 /Volumes/ascii-art/x', [{ name: 'ascii-art' }]), null)
  const splitInline = slashSkill.splitSkillTokens('帮我 /ascii-art 画一只猫', [{ id: 'ascii-art', name: 'ascii-art' }])
  assert.deepEqual(splitInline.segments, [
    { type: 'text', text: '帮我 ' },
    { type: 'skill', skill: { id: 'ascii-art', name: 'ascii-art' } },
    { type: 'text', text: ' 画一只猫' }
  ])
  assert.deepEqual(splitInline.unmatched, [])
  assert.deepEqual(
    slashSkill.splitSkillTokens('没有标记的文字', [{ id: 'plot-style', name: 'plot-style' }]),
    { segments: [{ type: 'text', text: '没有标记的文字' }], unmatched: [{ id: 'plot-style', name: 'plot-style' }] }
  )
  const windowedTurns = [
    { seq: 0, role: 'user', content: '第一轮' },
    { seq: 1, role: 'reasoning', content: '思考片段', metadata: { turnId: '1' } },
    { seq: 2, role: 'reasoning', content: '更多思考', metadata: { turnId: '1' } },
    { seq: 3, role: 'tool', content: '{}', metadata: { turnId: '1', step: 1 } },
    { seq: 4, role: 'tool_result', content: 'ok', metadata: { turnId: '1' } },
    { seq: 5, role: 'assistant', content: '回答一', metadata: { turnId: '1' } },
    { seq: 6, role: 'user', content: '第二轮' },
    { seq: 7, role: 'reasoning', content: '第三段思考', metadata: { turnId: '2' } },
    { seq: 8, role: 'assistant', content: '回答二', metadata: { turnId: '2' } },
    { seq: 9, role: 'user', content: '第三轮' },
    { seq: 10, role: 'assistant', content: '回答三', metadata: { turnId: '3' } },
    { seq: 11, role: 'assistant', content: '过程更新', metadata: { turnId: '3', phase: 'commentary' } }
  ]
  assert.equal(countConversationMessages(windowedTurns), 6, '思考、工具与过程更新不应计入对话消息数')
  const smallWindow = selectMessageWindow(windowedTurns, { budget: 2 })
  assert.deepEqual(smallWindow.messages.map(message => message.content), ['第三轮', '回答三', '过程更新'], '窗口应按完整回合从末尾切分')
  assert.equal(smallWindow.hiddenCount, 4, '隐藏计数只统计用户与助手正文')
  const widerWindow = selectMessageWindow(windowedTurns, { budget: 4 })
  assert.deepEqual(widerWindow.messages.map(message => message.content), ['第二轮', '第三段思考', '回答二', '第三轮', '回答三', '过程更新'])
  assert.equal(widerWindow.hiddenCount, 2)
  const pinnedWindow = selectMessageWindow([...windowedTurns, { seq: 100, role: 'assistant', content: '实时回答', metadata: { turnId: '3' } }], { budget: 2, pinned: 1 })
  assert.deepEqual(pinnedWindow.messages.map(message => message.content), ['第三轮', '回答三', '过程更新', '实时回答'], '实时消息不应挤出历史窗口')
  assert.equal(pinnedWindow.hiddenCount, 4)
  assert.equal(selectMessageWindow(windowedTurns, { budget: 99 }).hiddenCount, 0)
  assert.deepEqual(selectChatRange(['a', 'b', 'c', 'd'], 'b', 'd'), ['b', 'c', 'd'])
  assert.deepEqual(selectChatRange(['a', 'b', 'c', 'd'], 'd', 'b'), ['b', 'c', 'd'])
  assert.deepEqual(selectChatRange(['a', 'b'], 'missing', 'b'), ['b'])
  const historyTurn = [
    { seq: 0, role: 'user', content: '搜索可以，基于搜索', metadata: { turnId: '4' } },
    { seq: 1, role: 'reasoning', content: '思考', metadata: { turnId: '4' } }
  ]
  const liveTurn = [
    { seq: 100, role: 'user', content: '搜索可以，基于搜索', metadata: { turnId: '4' } },
    { seq: 101, role: 'assistant', content: '回答', metadata: { turnId: '4' } }
  ]
  assert.deepEqual(
    mergeChatMessages(historyTurn, liveTurn).map(message => message.content),
    ['搜索可以，基于搜索', '思考', '回答'],
    'running turn 不应把已落库的用户消息再显示一次'
  )
  assert.deepEqual(
    mergeChatMessages([], liveTurn).map(message => message.content),
    ['搜索可以，基于搜索', '回答'],
    '没有历史时实时用户消息必须保留'
  )
  assert.equal(
    mergeChatMessages(
      [{ role: 'user', content: '继续', metadata: { turnId: '1' } }],
      [{ role: 'user', content: '继续', metadata: { turnId: '2' } }]
    ).length,
    2,
    '不同 turn 的相同文本必须保留'
  )
  const indexedPrefix = [
    { seq: 0, role: 'user', content: '跑回测', metadata: { turnId: '46' } },
    { seq: 1, role: 'reasoning', content: '先核对口径', metadata: { turnId: '46', step: 1 } },
    { seq: 2, role: 'tool', tool_name: 'Bash', content: '{"command":"ls"}', metadata: { turnId: '46', step: 1 } },
    { seq: 3, role: 'assistant', content: '我会复用现有框架', metadata: { turnId: '46', step: 2 } }
  ]
  const liveSameTurn = [
    { seq: 100, role: 'user', content: '跑回测', metadata: { turnId: 't_abc', ordinal: 46 } },
    { seq: 101, role: 'reasoning', content: '先核对口径', metadata: { turnId: 't_abc', ordinal: 46, step: 1 } },
    { seq: 102, role: 'tool', tool_name: 'Bash', content: '{"command":"ls"}', metadata: { turnId: 't_abc', ordinal: 46, step: 1 } },
    { seq: 103, role: 'assistant', content: '我会复用现有框架', metadata: { turnId: 't_abc', ordinal: 46, step: 2 } },
    { seq: 104, role: 'assistant', content: '两个因子口径都找到了', metadata: { turnId: 't_abc', ordinal: 46, step: 3 } }
  ]
  assert.deepEqual(
    mergeChatMessages(indexedPrefix, liveSameTurn).map(message => message.content),
    ['跑回测', '先核对口径', '{"command":"ls"}', '我会复用现有框架', '两个因子口径都找到了'],
    '同一回合已落库的部分不能在实时流里重复显示，未落库的新步骤仍要保留'
  )
  const indexedOffset = [
    { seq: 0, role: 'user', content: '基于 carbon tail risk 那篇文章，把 carbon 改成我们自己的 AI risk，你梳理下我们现在的设定', metadata: { turnId: '109' } },
    { seq: 1, role: 'reasoning', content: '我梳理现有设定并更新 TeX，先核对项目设定与文献', metadata: { turnId: '109', step: 3 } },
    { seq: 2, role: 'assistant', content: '可以。核心设定应从“AI 风险事件是否影响期权风险”改成 Carbon Tail Risk 的替换版，先只整理识别和变量。', metadata: { turnId: '109', step: 4 } }
  ]
  const liveOffset = [
    { seq: 100, role: 'user', content: '基于 carbon tail risk 那篇文章，把 carbon 改成我们自己的 AI risk，你梳理下我们现在的设定', metadata: { turnId: 't_abc', ordinal: 105 } },
    { seq: 101, role: 'reasoning', content: '我梳理现有设定并更新 TeX，先核对项目设定与文献', metadata: { turnId: 't_abc', ordinal: 105, step: 3 } },
    { seq: 102, role: 'assistant', content: '可以。核心设定应从“AI 风险事件是否影响期权风险”改成 Carbon Tail Risk 的替换版，先只整理识别和变量。', metadata: { turnId: 't_abc', ordinal: 105, step: 4 } },
    { seq: 103, role: 'assistant', content: '这一步是索引还没落库的新步骤，需要显示出来。', metadata: { turnId: 't_abc', ordinal: 105, step: 5 } }
  ]
  assert.deepEqual(
    mergeChatMessages(indexedOffset, liveOffset).map(message => message.content),
    [
      '基于 carbon tail risk 那篇文章，把 carbon 改成我们自己的 AI risk，你梳理下我们现在的设定',
      '我梳理现有设定并更新 TeX，先核对项目设定与文献',
      '可以。核心设定应从“AI 风险事件是否影响期权风险”改成 Carbon Tail Risk 的替换版，先只整理识别和变量。',
      '这一步是索引还没落库的新步骤，需要显示出来。'
    ],
    '撤回后本地索引的 turnId 与服务端 ordinal 错位时，已落库内容也不能重复显示'
  )
  const service = new ChatService(database, { home })
  assert.equal(await service.indexKimi(wire), true)
  const project = database.saveProject({ name: 'Chat check', status: '进行中' })
  const assets = new AssetService(database)
  await assets.link(project.id, sourceDir, 'directory')
  fs.writeFileSync(path.join(sourceDir, 'new-delivery.pdf'), 'delivered after indexing')
  const relativeDelivery = await assets.resolveFilePath(project.id, 'new-delivery.pdf', sourceDir)
  assert.equal(relativeDelivery.type, 'asset')
  assert.equal(relativeDelivery.name, 'new-delivery.pdf')
  assert.equal(relativeDelivery.path, 'new-delivery.pdf')
  const absoluteDelivery = await assets.resolveFilePath(project.id, pathToFileURL(path.join(sourceDir, 'chapter.pdf')).href)
  assert.equal(absoluteDelivery.name, 'chapter.pdf')
  const outside = path.join(tmp, 'outside.pdf')
  fs.writeFileSync(outside, 'outside')
  await assert.rejects(() => assets.resolveFilePath(project.id, outside), /已关联/)
  service.db.prepare('UPDATE chat_sessions SET project_id = ? WHERE id = ?').run(project.id, 'kimi:session_check')
  const session = service.getSession(project.id, 'kimi:session_check')
  assert.equal(session.title, '中文问题 \\(x=\\frac{1}{2}\\)')
  const users = session.messages.filter(message => message.role === 'user')
  assert.equal(users.length, 3)
  assert.match(users[0].content, /中文问题/)
  assert.equal(users[0].metadata.images.length, 1)
  assert.equal(users[0].metadata.images[0].name, 'demo.png')
  assert.match(users[0].metadata.images[0].src, /^file:\/\/.*f_check\.png$/)
  const book = users.find(message => message.metadata.attachments?.some(item => item.name === '东京风格.epub'))
  assert.ok(book, '文件附件应生成附件元数据')
  assert.equal(book.content, '', '仅包含附件的消息不应重复显示附件文件名与注入说明')
  assert.equal(book.metadata.attachments.find(item => item.name === '东京风格.epub').fileId, 'f_book')
  const skillUser = users.find(message => message.metadata.skills?.length)
  assert.ok(skillUser, '技能激活应记录在用户消息元数据中')
  assert.equal(skillUser.content, '画一只猫', '技能激活消息只应显示用户参数，不显示 skill-loaded 正文')
  assert.equal(skillUser.metadata.skills[0].name, 'demo-skill')
  assert.equal(session.messages.some(message => message.role === 'user' && (message.metadata.skills || []).some(skill => skill.name === 'ai-tool-skill')), false, '模型自己调用的 Skill 不应成为用户消息')
  assert.equal(session.messages.some(message => message.role === 'user' && /AI SHOULD NOT SHOW/.test(message.content)), false, '模型 Skill 参数不应出现在对话中')
  const visible = session.messages.map(message => `${message.content}\n${message.metadata.result || ''}`).join('\n')
  for (const forbidden of ['SECRET SYSTEM PROMPT', 'DO NOT SHOW', 'HIDDEN SKILL', 'HIDDEN SKILL BODY', 'HIDDEN MODEL SKILL', 'HIDDEN NESTED SKILL', 'AI SHOULD NOT SHOW', 'Attached file', 'HIDDEN COMPACTION', 'DUPLICATE ASSISTANT APPEND']) {
    assert.equal(visible.includes(forbidden), false)
  }
  assert.equal(session.messages.filter(message => message.role === 'assistant').length, 1)
  const reasoning = session.messages.find(message => message.role === 'reasoning')
  assert.equal(reasoning.content, '思考中文')
  assert.equal(reasoning.metadata.durationMs, 1500)
  assert.equal(reasoning.metadata.turnId, '0')
  const tool = session.messages.find(message => message.role === 'tool')
  assert.equal(tool.metadata.toolCallId, 'call-1')
  assert.equal(tool.metadata.result, 'ok')
  assert.equal(tool.metadata.status, 'done')
  assert.equal(tool.metadata.display.kind, 'bash')
  assert.equal(session.messages.some(message => message.role === 'tool_result'), false)
  service.db.prepare('UPDATE chat_sessions SET parser_version = 0 WHERE id = ?').run('kimi:session_check')
  service.db.prepare('INSERT INTO chat_messages (session_id, seq, role, content) VALUES (?, 999, ?, ?)').run('kimi:session_check', 'user', 'LEGACY INTERNAL PROMPT')
  assert.deepEqual(service.listSessions(project.id, 'LEGACY INTERNAL PROMPT'), [], 'legacy context must not appear in search while rebuilding')
  assert.throws(() => service.getSession(project.id, 'kimi:session_check'), /对话/, 'legacy context must not open while rebuilding')
  assert.equal(await service.indexKimi(wire), true, 'parser upgrades must reindex unchanged files')
  assert.equal(await service.indexKimi(subWire), true)
  service.db.prepare('UPDATE chat_sessions SET project_id = ? WHERE id = ?').run(project.id, 'kimi:session_check:agent-1')
  const subSession = service.getSession(project.id, 'kimi:session_check:agent-1')
  assert.equal(subSession.title, 'coder · agent-1')
  assert.deepEqual(subSession.messages.filter(message => message.role === 'user').map(message => message.content), ['完成子任务'])
  assert.equal(subSession.messages.some(message => message.content.includes('SUBAGENT INTERNAL HIDDEN')), false)
  assert.equal(subSession.messages.find(message => message.role === 'assistant').content, '子任务回答')

  const opencodeId = 'opencode:oc-check'
  const kimiId = 'kimi:session_check'
  const ocStamp = new Date(Date.now() + 60000).toISOString()
  const today = new Date()
  const usageDayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  service.upsertOpenCodeSession({ id: 'oc-check', title: 'OpenCode 会话', cwd: sourceDir, created_at: new Date().toISOString(), updated_at: ocStamp, archived: false }, [
    { role: 'user', content: 'OpenCode 问题', createdAt: Date.now(), metadata: { turnId: 'm1' } },
    { role: 'assistant', content: 'OpenCode 回答', createdAt: Date.now() + 1000, metadata: { turnId: 'm1' } }
  ], [
    { day: usageDayKey, model: 'deepseek/deepseek-flash', input: 100, output: 20, cacheRead: 30, cacheWrite: 0 }
  ])
  service.db.prepare('UPDATE chat_sessions SET project_id = ? WHERE id = ?').run(project.id, opencodeId)
  assert.deepEqual(service.getSession(project.id, opencodeId).messages.map(message => message.content), ['OpenCode 问题', 'OpenCode 回答'])
  const opencodeUsage = service.tokenUsage(project.id)
  assert.equal(opencodeUsage.total, 150, 'OpenCode 会话的 token 用量应计入统计')
  assert.equal(opencodeUsage.today, 150)
  assert.ok(opencodeUsage.models.some(model => model.model === 'deepseek/deepseek-flash' && model.tokens === 150))
  // 主页 AI 对话（is_hub = 1）的用量单独通过 tokenUsage(0) 统计，不应混进项目统计。
  service.upsertOpenCodeSession({ id: 'oc-hub-check', title: '主页 AI 对话', cwd: sourceDir, created_at: new Date().toISOString(), updated_at: ocStamp, archived: false, metadata: { bongproject: { hub: true } } }, [
    { role: 'user', content: '主页问题', createdAt: Date.now(), metadata: { turnId: 'h1' } },
    { role: 'assistant', content: '主页回答', createdAt: Date.now() + 1000, metadata: { turnId: 'h1' } }
  ], [
    { day: usageDayKey, model: 'deepseek/deepseek-flash', input: 40, output: 10, cacheRead: 0, cacheWrite: 0 }
  ])
  const hubUsage = service.tokenUsage(0)
  assert.equal(hubUsage.today, 50, '主页 AI 对话的今日用量应可通过 tokenUsage(0) 读取')
  assert.equal(hubUsage.total, 50)
  assert.equal(service.tokenUsage(project.id).today, 150, '主页 AI 对话不应计入项目统计')
  service.db.prepare('DELETE FROM chat_sessions WHERE id = ?').run('opencode:oc-hub-check')
  assert.equal(service.listSessions(project.id)[0].id, opencodeId)
  assert.equal(service.projectForSource('oc-check'), project.id)
  assert.equal(service.needsOpenCodeSync('oc-check', Date.parse(ocStamp)), false)
  assert.equal(service.needsOpenCodeSync('oc-check', Date.parse(ocStamp) + 1), true)
  // 旧版 compaction 元数据检查只应作为一次性迁移：结果缓存并写入 chat_meta 后不再扫描消息
  service.db.prepare("INSERT INTO chat_messages (session_id, seq, role, content, metadata_json) VALUES (?, 999, 'compaction', 'old', '{}')").run(opencodeId)
  service.legacyCompactionClean = null
  service.forgetLegacyCompaction(opencodeId)
  assert.equal(service.needsOpenCodeSync('oc-check', Date.parse(ocStamp)), true, 'legacy compaction metadata should force resync')
  assert.equal(service.needsOpenCodeSync('oc-check', Date.parse(ocStamp)), true, 'legacy hit should be cached')
  service.db.prepare("DELETE FROM chat_messages WHERE session_id = ? AND seq = 999").run(opencodeId)
  service.forgetLegacyCompaction(opencodeId)
  assert.equal(service.needsOpenCodeSync('oc-check', Date.parse(ocStamp)), false)
  service.markLegacyCompactionClean()
  assert.equal(service.needsOpenCodeSync('oc-check', Date.parse(ocStamp)), false)

  const originalWire = fs.readFileSync(wire, 'utf8')
  service.updateSession(project.id, kimiId, { title: '  归档示例  ' })
  assert.equal(service.getSession(project.id, kimiId).title, '归档示例')
  assert.deepEqual(service.listSessions(project.id, '归档示例').map(item => item.id), [kimiId])
  service.updateSession(project.id, kimiId, { is_pinned: true })
  assert.equal(service.listSessions(project.id)[0].id, kimiId, '置顶的旧会话应排在最新会话前面')
  service.updateSession(project.id, kimiId, { is_archived: true })
  assert.deepEqual(service.listSessions(project.id).filter(item => item.is_archived).map(item => item.id), [kimiId, 'kimi:session_check:agent-1'])
  assert.throws(() => service.updateSession(project.id + 1, kimiId, { title: '其他项目' }), /没有找到这条对话/)
  assert.throws(() => service.updateSession(project.id, kimiId, { title: '  ' }), /标题/)
  assert.throws(() => service.updateSession(project.id, kimiId, { is_pinned: 'true' }), /置顶/)
  assert.throws(() => service.updateSession(project.id, kimiId, { cwd: '/other' }), /无效/)
  service.updateSession(project.id, kimiId, { emoji: 'wechat:14' })
  assert.equal(service.getSession(project.id, kimiId).emoji, 'wechat:14')
  assert.equal(service.listSessions(project.id).find(item => item.id === kimiId).emoji, 'wechat:14')
  service.updateSession(project.id, kimiId, { emoji: '' })
  assert.equal(service.getSession(project.id, kimiId).emoji, '')
  assert.throws(() => service.updateSession(project.id, kimiId, { emoji: 'x'.repeat(40) }), /Emoji/)
  assert.throws(() => service.updateSession(project.id, kimiId, { emoji: 'bad value' }), /Emoji/)
  service.updateSession(project.id, kimiId, { emoji: 'wechat:81' })

  service.db.prepare('UPDATE chat_sessions SET parser_version = 0 WHERE id = ?').run(kimiId)
  assert.equal(await service.indexKimi(wire), true)
  const reopened = new DatabaseService(dbPath)
  try {
    const afterRestart = new ChatService(reopened, { home })
    const indexed = afterRestart.getSession(project.id, kimiId)
    assert.equal(indexed.title, '归档示例')
    assert.equal(indexed.is_pinned, 1)
    assert.equal(indexed.is_archived, 1)
    assert.equal(indexed.emoji, 'wechat:81', '重扫与重启应保留对话 Emoji')
    assert.equal(afterRestart.needsOpenCodeSync('oc-check', Date.parse(ocStamp)), false, '一次性 compaction 迁移标记应持久化')
    afterRestart.updateSession(project.id, kimiId, { is_archived: false })
    assert.equal(afterRestart.getSession(project.id, kimiId).is_archived, 0)
    assert.equal(afterRestart.listSessions(project.id)[0].id, kimiId, '从归档恢复应保留置顶')
    afterRestart.updateSession(project.id, kimiId, { is_pinned: false })
    assert.equal(afterRestart.listSessions(project.id)[0].id, opencodeId)
    const pinnedBatch = afterRestart.updateSessions(project.id, [kimiId, opencodeId], { is_pinned: true })
    assert.deepEqual(pinnedBatch.map(item => item.id).sort(), [opencodeId, kimiId].sort())
    assert.deepEqual(afterRestart.listSessions(project.id).filter(item => item.is_pinned).map(item => item.id).sort(), [opencodeId, kimiId].sort())
    const archivedBatch = afterRestart.updateSessions(project.id, [kimiId, opencodeId], { is_archived: true })
    assert.ok(archivedBatch.every(item => item.is_archived === 1))
    assert.ok(afterRestart.updateSessions(project.id, [kimiId, opencodeId], { is_archived: false }).every(item => item.is_archived === 0))
    assert.ok(afterRestart.updateSessions(project.id, [kimiId, opencodeId], { emoji: 'wechat:105' }).every(item => item.emoji === 'wechat:105'))
    assert.ok(afterRestart.listSessions(project.id).filter(item => [kimiId, opencodeId].includes(item.id)).every(item => item.emoji === 'wechat:105'))
    assert.throws(() => afterRestart.updateSessions(project.id, [], { is_pinned: true }), /对话/)
    assert.throws(() => afterRestart.updateSessions(project.id, ['missing'], { is_pinned: true }), /没有找到/)
    assert.throws(() => afterRestart.updateSessions(project.id, [kimiId], { cwd: '/other' }), /无效/)
  } finally {
    reopened.db.close()
  }
  assert.equal(fs.readFileSync(wire, 'utf8'), originalWire, '管理操作不能改动原始会话')
  const { formatCommentMessage, parseCommentSegments, commentQuoteExcerpt } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'chat-comment.mjs')).href)
  const commentRaw = formatCommentMessage('把时间聚类从日改成月，仍不显著（p=.131）。', '啥意思，用月度数据也不显著吗')
  assert.equal(commentRaw, '> 把时间聚类从日改成月，仍不显著（p=.131）。\n\n评论：啥意思，用月度数据也不显著吗')
  assert.deepEqual(parseCommentSegments(commentRaw), [{ type: 'comment', quote: '把时间聚类从日改成月，仍不显著（p=.131）。', comment: '啥意思，用月度数据也不显著吗' }])
  const mixed = parseCommentSegments(`前言\n${formatCommentMessage('第一行\n第二行', '评论内容')}`)
  assert.equal(mixed[0].type, 'text')
  assert.equal(mixed[0].text, '前言')
  assert.equal(mixed[1].quote, '第一行\n第二行')
  assert.equal(mixed[1].comment, '评论内容')
  const plainQuote = parseCommentSegments('普通消息\n\n> 只是引用')
  assert.equal(plainQuote.length, 1)
  assert.equal(plainQuote[0].type, 'text')
  assert.equal(commentQuoteExcerpt('把时间聚类从日改成月，仍不显著（p=.131）。', 12), '把时间聚类从日改成月，仍…')
  const chatViewSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'views', 'AiChatView.vue'), 'utf8')
  const hubLandingLine = chatViewSrc.split('\n').find(l => l.includes('const hubLanding = computed(')) || ''
  assert.ok(hubLandingLine.includes('!draftSessionOwned.value'), 'hub landing must yield to thread as soon as draft session is spawned')
  const promoteFn = chatViewSrc.slice(chatViewSrc.indexOf('async function promoteDraftToSession('), chatViewSrc.indexOf('function onComposerSent('))
  assert.ok(promoteFn.includes('openSession(row.id') && promoteFn.includes('statusFilter.value ='), 'promoteDraftToSession binds indexed session row and matching status tab')
  const sentFn = chatViewSrc.slice(chatViewSrc.indexOf('function onComposerSent('), chatViewSrc.indexOf('function scheduleSettle('))
  assert.ok(sentFn.includes('promoteDraftToSession('), 'first message send must immediately promote draft to created session instead of waiting for turn end')
  assert.ok(chatViewSrc.includes('.bp-dialog[aria-labelledby="chat-delete-title"] .bp-chat-fork-hint { margin: 0; color: var(--bm-text-secondary, #4b5563); font: 400 14px/1.6'), 'delete confirmation body text stays 14px readable')
  assert.ok(!chatViewSrc.includes('同时从本地会话存储中删除'), 'delete confirmation drops mechanism explanation filler')
  console.log('chat check passed')
})().catch(failure => {
  console.error(failure)
  process.exitCode = 1
}).finally(() => {
  database.db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})
