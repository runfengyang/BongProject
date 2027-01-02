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

  const { withdrawnUserDraft } = await import('../src/utils/kimi-live-transcript.mjs')
  const { markersToEditorText, expandEditorTokens, splitPluginMarkers, stripExternalPluginChars } = await import('../src/utils/plugin-inline.mjs')
  const inlineMap = new Map()
  const allocChar = label => {
    const ch = String.fromCharCode(0xe000 + inlineMap.size)
    inlineMap.set(ch, { label })
    return ch
  }
  const wireSample = '这样调用插件 {{plugin:PDF}} ，你看看\n第二行 {{plugin:Excel}} 继续'
  const converted = markersToEditorText(wireSample, allocChar)
  assert.equal(converted.entries.length, 2)
  assert.equal(converted.value.length, wireSample.length - '{{plugin:PDF}}'.length - '{{plugin:Excel}}'.length + 2, '每个插件在编辑器模型里只占一个字符')
  assert.equal(expandEditorTokens(converted.value, ch => inlineMap.get(ch)?.label), wireSample, '行内 token 展开后保持句子中的原位置与换行')
  assert.equal(expandEditorTokens(`a${String.fromCharCode(0xe0ff)}b`, () => ''), 'ab', '孤立 PUA 字符展开时清掉')
  assert.equal(stripExternalPluginChars(converted.value), '这样调用插件  ，你看看\n第二行  继续')
  assert.ok(!/[\uE000-\uE1FF]/.test(stripExternalPluginChars(converted.value)))
  const inlineSegs = splitPluginMarkers('这样调用插件 {{plugin:PDF}} ，你看看')
  assert.deepEqual(inlineSegs.map(s => s.type), ['text', 'plugin', 'text'])
  assert.equal(inlineSegs[0].text, '这样调用插件 ')
  assert.equal(inlineSegs[1].plugin.label, 'PDF')
  assert.equal(inlineSegs[2].text, ' ，你看看')

  const withdrawnRich = withdrawnUserDraft({
    turn_id: 't-undo-rich',
    items: [
      {
        type: 'user_message',
        item_id: 'u-rich',
        text: '这样调用插件 {{plugin:PDF}} ，你看看',
        plugin: { packageName: 'pdf', label: 'PDF', icon: '' },
        attachments: [
          { name: '截图.png', file_id: 'f_img9', kind: 'image', media_type: 'image/png' },
          { name: '合同.pdf', file_id: 'f_doc8', kind: 'file', media_type: 'application/pdf' }
        ],
        origin: { kind: 'user' }
      }
    ]
  })
  assert.equal(withdrawnRich.text, '这样调用插件 {{plugin:PDF}} ，你看看')
  assert.equal(withdrawnRich.attachments.length, 2)
  assert.deepEqual(withdrawnRich.attachments.map(a => a.fileId), ['f_img9', 'f_doc8'], '撤回草稿恢复附件 fileId 供再次直接发送')
  assert.equal(withdrawnRich.plugin.label, 'PDF')
  const withdrawnOnlyFile = withdrawnUserDraft({
    turn_id: 't-only-file',
    items: [{ type: 'user_message', item_id: 'u-file', text: '合同.pdf', attachments: [{ name: '合同.pdf', file_id: 'f_only1', kind: 'file' }], plugin: { packageName: 'pdf', label: 'PDF' }, origin: { kind: 'user' } }]
  })
  assert.equal(withdrawnOnlyFile.attachments.length, 1, '纯附件无文字的消息撤回后附件也必须恢复')
  assert.equal(withdrawnOnlyFile.attachments[0].fileId, 'f_only1')

  const { pluginEntriesFromText: parsePlugins, pluginEntryFromText: parseOnePlugin, stripAttachmentContext: stripBlocks } = require('../electron/services/opencode-kernel-service.js')
  const multiBlock = '<bongproject_plugin>\n引导语\n{"packageName":"pdf","label":"PDF"}\n{"packageName":"excel","label":"Excel","icon":"x"}\n</bongproject_plugin>'
  assert.deepEqual(parsePlugins(`${multiBlock}\n\n正文`).map(p => p.label), ['PDF', 'Excel'])
  assert.equal(parseOnePlugin(multiBlock).label, 'PDF')
  assert.equal(stripBlocks(`这样调用插件 {{plugin:PDF}} ，你看看\n\n${multiBlock}`), '这样调用插件 {{plugin:PDF}} ，你看看', '剥离插件上下文块时保留正文里的行内标记')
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
  const summaryBaseTime = 1700005000000
  const summaryText = '## Objective\n同一次压缩生成的摘要正文，用于验证历史和实时来源不会各渲染一张卡片。'
  const historyComp = [
    { seq: 10, role: 'assistant', content: '压缩前的说明', created_at: summaryBaseTime - 1000, metadata: { turnId: 'u1' } },
    { seq: 11, role: 'compaction', content: summaryText, created_at: summaryBaseTime, metadata: { turnId: 'u1', tokensBefore: 215070, tokensAfter: 38933, tokensAfterReal: true } }
  ]
  const liveComp = [
    { seq: 1000000, role: 'compaction', content: summaryText, created_at: summaryBaseTime, metadata: { turnId: 'u1', tokensBefore: 215070, tokensAfter: 38933, tokensAfterReal: true } }
  ]
  assert.deepEqual(
    mergeChatMessages(historyComp, liveComp).map(m => m.role),
    ['assistant', 'compaction'],
    '同一压缩卡片在本地历史和实时 turns 同时存在时只能显示一次'
  )
  const mergedOnlyLiveComp = mergeChatMessages([], liveComp)
  assert.equal(mergedOnlyLiveComp.length, 1, '尚未同步进本地索引时实时压缩卡片仍保留一张')
  const twoComp = [
    { seq: 12, role: 'compaction', content: summaryText + '（第二次不同摘要）', created_at: summaryBaseTime + 600000, metadata: { turnId: 'u2' } }
  ]
  assert.equal(mergeChatMessages(historyComp, liveComp.concat(twoComp)).filter(m => m.role === 'compaction').length, 2, '不同时间的两次压缩都要保留')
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
  // itemId 精确去重：历史与实时 created_at 相差超过 5 秒窗口也只保留一份，且 live 内部同 itemId 不自我重复
  const dupText = '我接着核对正式 PDF 和回归结果，重跑上次中断的全量测试。确认主稿、导出表和备份一致后，再清理这轮的临时数据。'
  const itemHistory = [
    { seq: 10, role: 'user', content: '继续', created_at: 1798455535778, metadata: { turnId: 'msg_u1', ordinal: 19 } },
    { seq: 11, role: 'reasoning', content: '**Inspecting current documents**', created_at: 1798455539915, metadata: { turnId: 'msg_u1', itemId: 'msg_a:reasoning:0', stepId: 'msg_a' } },
    { seq: 12, role: 'assistant', content: dupText, created_at: 1798455535785, metadata: { turnId: 'msg_u1', itemId: 'msg_a:text:0', stepId: 'msg_a' } },
    { seq: 13, role: 'tool', tool_name: 'Bash', content: '{"command":"ls"}', created_at: 1798455548090, metadata: { turnId: 'msg_u1', itemId: 'msg_a:tool:c1', stepId: 'msg_a', status: 'done' } }
  ]
  const itemLive = [
    { seq: 1000001, role: 'user', content: '继续', created_at: 1798455535778, metadata: { turnId: 'msg_u1' } },
    { seq: 1000002, role: 'reasoning', content: '**Inspecting current documents**', created_at: 1798455539915, metadata: { turnId: 'msg_u1', itemId: 'msg_a:reasoning:0', stepId: 'msg_a' } },
    { seq: 1000003, role: 'assistant', content: dupText, created_at: 1798455543636, metadata: { turnId: 'msg_u1', itemId: 'msg_a:text:0', stepId: 'msg_a' } },
    { seq: 1000004, role: 'assistant', content: dupText, created_at: 1798455543636, metadata: { turnId: 'msg_u1', itemId: 'msg_a:text:0', stepId: 'msg_a' } },
    { seq: 1000005, role: 'assistant', content: '下一步的新文本', created_at: 1798455650000, metadata: { turnId: 'msg_u1', itemId: 'msg_b:text:0', stepId: 'msg_b' } }
  ]
  const dedupedByItem = mergeChatMessages(itemHistory, itemLive)
  assert.equal(dedupedByItem.filter(m => m.content === dupText).length, 1, 'itemId 相同即使 created_at 相差 7.85 秒也不重复')
  assert.deepEqual(dedupedByItem.filter(m => m.role !== 'user').map(m => m.content), ['**Inspecting current documents**', dupText, '{"command":"ls"}', '下一步的新文本'])

  // 按步骤穿插：同一回合内每个 LLM 步的 思考 → 文本 → 工具 依次排列，不跨步合并
  const stepRowsInput = [
    { seq: 1, role: 'user', content: '继续', created_at: 1000, metadata: { turnId: 'u1' } },
    { seq: 2, role: 'reasoning', content: 'R1 思考', created_at: 1100, metadata: { turnId: 'u1', stepId: 'm1', durationMs: 3000 } },
    { seq: 3, role: 'assistant', content: '第一步说明文字', created_at: 4100, metadata: { turnId: 'u1', stepId: 'm1' } },
    { seq: 4, role: 'tool', tool_name: 'Bash', content: '{"command":"ls"}', created_at: 4200, metadata: { turnId: 'u1', stepId: 'm1', status: 'done', durationMs: 500 } },
    { seq: 5, role: 'tool', tool_name: 'Bash', content: '{"command":"pwd"}', created_at: 4300, metadata: { turnId: 'u1', stepId: 'm1', status: 'done', durationMs: 300 } },
    { seq: 6, role: 'reasoning', content: 'R2 思考', created_at: 8000, metadata: { turnId: 'u1', stepId: 'm2', durationMs: 2000 } },
    { seq: 7, role: 'tool', tool_name: 'Read', content: '{"path":"a.tex"}', created_at: 10000, metadata: { turnId: 'u1', stepId: 'm2', status: 'done', durationMs: 400 } },
    { seq: 8, role: 'assistant', content: '最终核对结论', created_at: 12000, metadata: { turnId: 'u1', stepId: 'm3' } }
  ]
  const stepTranscript = buildChatTranscript(stepRowsInput, { busy: true })
  assert.deepEqual(stepTranscript.map(t => t.type), ['user', 'reasoning-group', 'assistant', 'activity', 'reasoning-group', 'activity', 'assistant'], '运行中各 LLM 步按 思考→文本→工具 穿插不折叠')
  const stepFolded = buildChatTranscript(stepRowsInput, { busy: false })
  const stepFoldHeader = stepFolded.find(t => t.type === 'process-fold')
  assert.ok(stepFoldHeader, '回合结束后两段文字之间的连续过程段折叠')
  assert.equal(stepFolded.filter(t => t.foldKey === stepFoldHeader.key).length, 3, '折叠段包含该段 3 个过程组且保持在原位置')
  assert.ok(!stepFolded.find(t => t.type === 'assistant' && t.message.content === '最终核对结论').foldKey, '正文文本不被折叠')
  assert.equal(stepTranscript[1].items.length, 1)
  assert.equal(stepTranscript[1].summary, '思考过程')
  assert.equal(stepTranscript[3].items.length, 2)
  assert.equal(stepTranscript[3].summary, '运行了 2 条命令')
  assert.equal(stepTranscript[4].items[0].content, 'R2 思考')
  assert.equal(stepTranscript[5].items.length, 1)
  assert.equal(stepTranscript[5].summary, '读取了 1 个文件')
  assert.equal(stepTranscript[6].message.content, '最终核对结论')
  assert.equal(new Set(stepTranscript.map(t => t.key)).size, stepTranscript.length, '分组 key 互不重复')

  // 回合结束后折叠连续过程段（≥2 个思考/工具卡片折成一条「执行过程」；运行中的回合与单块段不折）
  const foldSource = [
    { seq: 1, role: 'user', content: '跑测试', created_at: 1000, metadata: { turnId: 'u1' } },
    { seq: 2, role: 'assistant', content: '先跑一轮看看', created_at: 1100, metadata: { turnId: 'u1' } },
    { seq: 3, role: 'reasoning', content: '思考 A', created_at: 1200, metadata: { turnId: 'u1', stepId: 's1', durationMs: 1000 } },
    { seq: 4, role: 'reasoning', content: '思考 B', created_at: 1300, metadata: { turnId: 'u1', stepId: 's1', durationMs: 1000 } },
    { seq: 5, role: 'tool', tool_name: 'Bash', content: '{"command":"npm test"}', created_at: 1500, metadata: { turnId: 'u1', stepId: 's1', status: 'done', durationMs: 2000 } },
    { seq: 6, role: 'reasoning', content: '思考 C', created_at: 3600, metadata: { turnId: 'u1', stepId: 's2', durationMs: 800 } },
    { seq: 7, role: 'tool', tool_name: 'Read', content: '{"path":"a.js"}', created_at: 4500, metadata: { turnId: 'u1', stepId: 's2', status: 'done', durationMs: 600 } },
    { seq: 8, role: 'assistant', content: '测试已通过', created_at: 6000, metadata: { turnId: 'u1', stepId: 's3' } },
    { seq: 9, role: 'tool', tool_name: 'Bash', content: '{"command":"git status"}', created_at: 6100, metadata: { turnId: 'u1', stepId: 's4', status: 'done', durationMs: 200 } }
  ]
  const liveFoldTranscript = buildChatTranscript(foldSource, { busy: true })
  assert.equal(liveFoldTranscript.some(t => t.type === 'process-fold'), false, '正在运行的当前回合过程保持展开')
  const doneFoldTranscript = buildChatTranscript(foldSource, { busy: false })
  const foldHeaders = doneFoldTranscript.filter(t => t.type === 'process-fold')
  assert.equal(foldHeaders.length, 1, '只有连续多块的中间过程段折叠成一条，末尾单个工具卡不折叠')
  const foldHeader = foldHeaders[0]
  assert.match(foldHeader.summary, /^思考 3 段 · 运行了 1 条命令 · 读取了 1 个文件$/)
  assert.equal(foldHeader.items.length, 5, '折叠头汇总全部子项供时长计算')
  assert.equal('message' in foldHeader, false, '折叠头不带 message 以免干扰 endTimeLabel / lastAssistantContent')
  const foldChildren = doneFoldTranscript.filter(t => t.foldKey)
  assert.equal(foldChildren.length, 4)
  assert.ok(foldChildren.every(t => t.foldKey === foldHeader.key), '内联子项 foldKey 指向折叠头 key，展开时回到原穿插位置')
  const headerIdx = doneFoldTranscript.indexOf(foldHeader)
  assert.deepEqual(doneFoldTranscript.slice(headerIdx, headerIdx + 5).map(t => t.type), ['process-fold', 'reasoning-group', 'activity', 'reasoning-group', 'activity'])
  assert.equal(doneFoldTranscript[doneFoldTranscript.length - 1].type, 'activity', '末尾单工具卡不被折叠')
  // 运行中但属于上一轮（在最新 user 之前）的过程也要折叠
  const twoTurns = [
    ...foldSource,
    { seq: 10, role: 'user', content: '再问一句', created_at: 7000, metadata: { turnId: 'u2' } },
    { seq: 11, role: 'reasoning', content: '新一轮思考', created_at: 7100, metadata: { turnId: 'u2', stepId: 'n1' } },
    { seq: 12, role: 'tool', tool_name: 'Bash', content: '{}', created_at: 7200, metadata: { turnId: 'u2', stepId: 'n1', status: 'running' } }
  ]
  const busyNextTurn = buildChatTranscript(twoTurns, { busy: true })
  assert.equal(busyNextTurn.filter(t => t.type === 'process-fold').length, 1, '新回合运行时，上一轮的过程段也应折叠')
  assert.equal(busyNextTurn.filter(t => t.foldKey === busyNextTurn.find(t => t.type === 'process-fold').key).length, 4)
  assert.ok(!busyNextTurn.some(t => t.foldKey && t.message?.content === '新一轮思考'), '当前新回合的思考与工具不折叠')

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
  assert.equal(service.isHubSession('oc-hub-check'), true, 'isHubSession 识别 is_hub=1 会话')
  assert.equal(service.isHubSession('oc-check'), false, 'isHubSession 不把项目会话判为 hub')
  assert.equal(service.isHubSession('nonexistent-source-id'), false, 'isHubSession 未知 id 返回 false')
  assert.equal(service.isHubSession(''), false, 'isHubSession 空 id 返回 false')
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
  const {
    buildCommentMessage, ingestCommentSegments, isCommentTokenChar, stripExternalCommentChars, COMMENT_CHAR_MIN
  } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'chat-comment.mjs')).href)
  const interleaved = [
    formatCommentMessage('第一段引用', '第一条评论'),
    '中间正文',
    formatCommentMessage('第二段\n引用', '第二条评论'),
    '结尾补充'
  ].join('\n\n')
  assert.deepEqual(parseCommentSegments(interleaved), [
    { type: 'comment', quote: '第一段引用', comment: '第一条评论' },
    { type: 'text', text: '中间正文' },
    { type: 'comment', quote: '第二段\n引用', comment: '第二条评论' },
    { type: 'text', text: '结尾补充' }
  ], 'parseCommentSegments parses multiple interleaved comment blocks in order')
  const chA = String.fromCharCode(COMMENT_CHAR_MIN)
  const chB = String.fromCharCode(COMMENT_CHAR_MIN + 1)
  const commentMap = new Map([
    [chA, { quote: '第一段引用', comment: '第一条评论' }],
    [chB, { quote: '第二段\n引用', comment: '第二条评论' }]
  ])
  const editorRaw = `前言${chA}啊${chB}到底${String.fromCharCode(COMMENT_CHAR_MIN + 9)}，{{plugin:Excel}}收尾`
  const commentWire = buildCommentMessage(editorRaw, ch => commentMap.get(ch), part => part.replace(/\{\{plugin:([^}]+)\}\}/g, '[$1]'))
  assert.ok(commentWire.includes(`前言\n\n> 第一段引用\n\n评论：第一条评论\n\n啊\n\n> 第二段\n> 引用\n\n评论：第二条评论\n\n到底，[Excel]收尾`), `inline comment commentWire order preserved: ${commentWire}`)
  const decomposed = ingestCommentSegments(commentWire, (() => { let n = 0; return () => String.fromCharCode(COMMENT_CHAR_MIN + (n++)) })())
  assert.equal(decomposed.found, true)
  assert.deepEqual(decomposed.entries.map(e => ({ quote: e.quote, comment: e.comment })), [...commentMap.values()], 'undo/restore recovers both comment payloads')
  const reMap = new Map(decomposed.entries.map(e => [e.ch, { quote: e.quote, comment: e.comment }]))
  assert.equal(buildCommentMessage(decomposed.text, ch => reMap.get(ch)), commentWire, 'inline comment serialize -> restore -> serialize round-trip is stable')
  const plainDraft = '  普通撤回文本\n\n保留空行  '
  assert.equal(ingestCommentSegments(plainDraft, () => chA).text, plainDraft, 'non-comment text restored verbatim without trimming')
  assert.equal(stripExternalCommentChars(`a${chA}b`), 'ab')
  assert.equal(isCommentTokenChar(chA), true)
  assert.equal(isCommentTokenChar('a'), false)
  assert.ok(!fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'kimi', 'KimiComposer.vue'), 'utf8').includes('commentQuote.value = quote'), 'KimiComposer must not overwrite a single comment slot')
  const chatViewSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'views', 'AiChatView.vue'), 'utf8')
  const hubLandingLine = chatViewSrc.split('\n').find(l => l.includes('const hubLanding = computed(')) || ''
  assert.ok(hubLandingLine.includes('!draftSessionOwned.value'), 'hub landing must yield to thread as soon as draft session is spawned')
  const promoteFn = chatViewSrc.slice(chatViewSrc.indexOf('async function promoteDraftToSession('), chatViewSrc.indexOf('function onComposerSent('))
  assert.ok(promoteFn.includes('openSession(row.id') && promoteFn.includes('statusFilter.value ='), 'promoteDraftToSession binds indexed session row and matching status tab')
  const sentFn = chatViewSrc.slice(chatViewSrc.indexOf('function onComposerSent('), chatViewSrc.indexOf('function scheduleSettle('))
  assert.ok(sentFn.includes('promoteDraftToSession('), 'first message send must immediately promote draft to created session instead of waiting for turn end')
  assert.ok(chatViewSrc.includes('.bp-dialog[aria-labelledby="chat-delete-title"] .bp-chat-fork-hint { margin: 0; color: var(--bm-text-secondary, #4b5563); font: 400 14px/1.6'), 'delete confirmation body text stays 14px readable')
  assert.ok(!chatViewSrc.includes('同时从本地会话存储中删除'), 'delete confirmation drops mechanism explanation filler')
  const { allocateHubSessionDir } = require('../electron/shared/project-folder.cjs')
  const hubRoot = path.join(tmp, 'hub-workspace-root')
  fs.mkdirSync(hubRoot, { recursive: true })
  const a1 = allocateHubSessionDir(hubRoot, { cwd: hubRoot, boundFolder: '' })
  const a2 = allocateHubSessionDir(hubRoot, { cwd: '', boundFolder: '' })
  assert.equal(a1.isolated, true)
  assert.ok(a1.dir.startsWith(hubRoot + path.sep + 'chats' + path.sep))
  assert.notEqual(a1.dir, a2.dir, '每次新会话分配到不同子目录')
  assert.ok(fs.statSync(a1.dir).isDirectory())
  const extDir = path.join(tmp, 'external-bound')
  const b1 = allocateHubSessionDir(hubRoot, { cwd: extDir, boundFolder: extDir })
  assert.deepEqual(b1, { dir: extDir, isolated: false }, '显式绑定外部文件夹时不套用子目录')
  const b2 = allocateHubSessionDir(hubRoot, { cwd: extDir, boundFolder: '' })
  assert.equal(b2.isolated, false, '非 workspace 根目录的自定义 cwd 保持不变')
  const { isUnboundHubCwd } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'hub-workspace.mjs')).href)
  assert.equal(isUnboundHubCwd(hubRoot, hubRoot), true, '默认 workspace 根目录是未绑定任务')
  assert.equal(isUnboundHubCwd(a1.dir, hubRoot), true, '内部隔离子目录 chats/<id> 归「任务」而不是「项目」')
  assert.equal(isUnboundHubCwd(a1.dir + '/', hubRoot), true, '尾斜杠不影响未绑定判断')
  assert.equal(isUnboundHubCwd('/private/tmp/x/hub-ai/workspace/chats/20261231-135256-pohu', ''), true, 'hubWorkspaceDir 未加载完成时也能识别 chats 子目录')
  assert.equal(isUnboundHubCwd(extDir, hubRoot), false, '用户显式绑定的外部文件夹仍归「项目」分组')
  assert.ok(chatViewSrc.includes('const isUnbound = isUnboundHubCwd(cwd, hubWorkspaceDir.value)'), 'hub 侧栏分组使用 isUnboundHubCwd 判定任务/项目')

  const cg = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'chat-groups.mjs')).href)
  const rows = [
    { id: 'p1', is_pinned: 1, updated_at: 90, children: [] },
    { id: 'a1', is_pinned: 0, updated_at: 80, children: [{ id: 'a1c' }] },
    { id: 'a2', is_pinned: 0, updated_at: 70, children: [] },
    { id: 'b1', is_pinned: 0, updated_at: 60, children: [] }
  ]
  const pinnedRows = [rows[0]]
  const restRows = rows.slice(1)
  // 零分组时与历史平铺（含 pinSep）完全一致
  const flatGrouped = [...pinnedRows, ...restRows]
  const zeroEntries = cg.buildProjectSidebarEntries({ grouped: flatGrouped, groups: [] })
  assert.deepEqual(zeroEntries.map(e => e.key), ['g:p1', 'g:a1', 'g:a2', 'g:b1'])
  assert.equal(zeroEntries[1].pinSep, true, '零分组保留原「其他对话」pinSep')
  assert.equal(zeroEntries.some(e => e.kind !== 'group'), false)

  // 按 projectId 隔离持久化
  const memStore = new Map()
  const fakeStorage = { getItem: k => memStore.get(k) ?? null, setItem: (k, v) => memStore.set(k, v) }
  let gs = []
  const c1 = cg.createGroup(gs, { name: ' 实证核对 ', memberIds: ['a1', 'a2'] })
  gs = c1.groups
  const gidA = c1.group.id
  assert.equal(c1.group.name, '实证核对')
  assert.deepEqual(c1.group.members, ['a1', 'a2'])
  cg.saveProjectGroups(fakeStorage, 11, gs)
  cg.saveProjectGroups(fakeStorage, 22, cg.createGroup([], { name: '别的项目' }).groups)
  assert.equal(cg.loadProjectGroups(fakeStorage, 11)[0].name, '实证核对')
  assert.equal(cg.loadProjectGroups(fakeStorage, 22)[0].name, '别的项目')
  assert.equal(cg.loadProjectGroups(fakeStorage, 0).length, 0, 'projectId<=0 不读写（主页 AI 不走此模块）')

  // 归档：从 grouped 中滤掉 a1/a2 后，分组头仍然常驻且 members 保留
  const groupsAfterArchive = cg.buildProjectSidebarEntries({ grouped: [rows[0], rows[3]], groups: gs, isRunning: r => r.id === 'b1' })
  const cgHeader = groupsAfterArchive.find(e => e.kind === 'custom-group')
  assert.ok(cgHeader && cgHeader.gid === gidA && cgHeader.count === 2 && cgHeader.visibleCount === 0, '组内全部归档时分组头保持显示且计数保留')

  // 跨组拖动：b1 直接拖到组 ga1 内 a2 后面（插到 a1/a2 之后的位置由顺序断言）
  gs = cg.moveToGroup(gs, ['b1'], gidA)
  assert.deepEqual(gs.find(g => g.id === gidA).members, ['a1', 'a2', 'b1'])
  gs = cg.insertSessionsNearInGroup(gs, ['b1'], gidA, 'a1', false)
  assert.deepEqual(gs.find(g => g.id === gidA).members, ['a1', 'b1', 'a2'])
  const gs2 = cg.createGroup(gs, { name: '第二组', memberIds: ['x1'] }).groups
  const gidB = gs2[gs2.length - 1].id
  // 跨组把 b1 移到 gidB 的 x1 前面
  const cross = cg.insertSessionsNearInGroup(gs2, ['b1'], gidB, 'x1', true)
  assert.deepEqual(cross.find(g => g.id === gidB).members, ['b1', 'x1'])
  assert.deepEqual(cross.find(g => g.id === gidA).members, ['a1', 'a2'], '跨组移动后原组移除该成员')

  // 解散分组后对话回未分组且不被删除
  const afterDissolve = cg.dissolveGroup(cross, cross[0].id)
  assert.equal(afterDissolve.groups.some(g => g.id === cross[0].id), false)
  const entriesAfterDissolve = cg.buildProjectSidebarEntries({ grouped: rows.map(r => ({ ...r })), groups: afterDissolve.groups })
  assert.ok(entriesAfterDissolve.some(e => e.kind === 'group' && e.group.id === 'p1' && !e.inProjGroup), '解散分组后对话回到未分组平铺')

  // 重排分组顺序
  const reordered = cg.reorderGroup(cross, gidB, gidA, true)
  assert.deepEqual(reordered.map(g => g.id), [gidB, gidA])

  // entries 中组内成员 order 跟随 g.members 而不是 updated_at，且子对话仍挂原 item.children
  const entriesG = cg.buildProjectSidebarEntries({ grouped: rows, groups: cross, isRunning: item => item.id === 'a2' })
  const gaBlockIdx = entriesG.findIndex(e => e.kind === 'custom-group' && e.gid === gidA)
  const gaMemberIds = []
  for (let i = gaBlockIdx + 1; i < entriesG.length && entriesG[i].kind !== 'custom-group' && entriesG[i].kind !== 'proj-sep'; i += 1) gaMemberIds.push(entriesG[i].group.id)
  assert.deepEqual(gaMemberIds, ['a1', 'a2'], '组内顺序跟随 g.members 顺序')
  const a1Entry = entriesG.find(e => e.kind === 'group' && e.group.id === 'a1')
  assert.equal(a1Entry.group.children[0].id, 'a1c', '子对话对象原样保留在 entry.group.children 上')
  assert.equal(a1Entry.depth, 0, '不改 entry.depth 以免触发 is-hub-child 字号覆盖')
  assert.equal(entriesG.find(e => e.kind === 'custom-group' && e.gid === gidA).running, true, '组内有运行中对话时分组头 running 为 true')

  // 搜索态退回平铺
  const searchEntries = cg.buildProjectSidebarEntries({ grouped: flatGrouped, groups: cross, queryActive: true })
  assert.equal(searchEntries.some(e => e.kind === 'custom-group' || e.kind === 'proj-sep'), false)

  // 「已完成」tab（hideEmptyGroups: true）：组内成员全部恢复进行中后，分组不在已完成残留
  const doneWithOne = cg.buildProjectSidebarEntries({ grouped: [rows[3]], groups: cross, hideEmptyGroups: true })
  assert.ok(doneWithOne.some(e => e.kind === 'custom-group' && e.gid === gidB), '已完成 tab 只显示有归档成员的组 gidB')
  assert.equal(doneWithOne.some(e => e.kind === 'custom-group' && e.gid === gidA), false, '已完成 tab 不显示无归档成员的 gidA')
  assert.ok(doneWithOne.some(e => e.kind === 'group' && e.inProjGroup === true), '已完成 tab 分组内展示归档成员行（支持组内拖拽排序）')
  assert.equal(doneWithOne.find(e => e.kind === 'proj-sep').canAdd, false, '已完成 tab 分组标题不显示建空组的 + 按钮')
  const doneEmpty = cg.buildProjectSidebarEntries({ grouped: [rows[3]], groups: cross.map(g => ({ ...g, members: [] })), hideEmptyGroups: true })
  assert.equal(doneEmpty.some(e => e.kind === 'proj-sep' || e.kind === 'custom-group'), false, '已完成没有任何已分组对话时不显示「分组」分组和空分组')
  assert.deepEqual(doneEmpty.map(e => e.key), ['g:b1'], '已完成无分组项时按原平铺只显示传入的 archived 行')

  assert.ok(chatViewSrc.includes("entry.kind === 'custom-group'"), 'AiChatView 模板渲染 custom-group 分组行')
  assert.ok(!chatViewSrc.includes('bp-chat-menu-trigger" data-menu-sid'), '项目 AI 会话行不新增原型里的三点按钮')

  // 组外（未分组）手动排序：零分组与有分组时都生效，置顶仍排最前
  const ordRows = [
    { id: 'pin1', is_pinned: 1, updated_at: 100, children: [] },
    { id: 'u1', is_pinned: 0, updated_at: 90, children: [] },
    { id: 'u2', is_pinned: 0, updated_at: 80, children: [] },
    { id: 'u3', is_pinned: 0, updated_at: 70, children: [] }
  ]
  assert.deepEqual(cg.buildProjectSidebarEntries({ grouped: ordRows, groups: [], ungroupedOrder: {} }).map(e => e.group.id), ['pin1', 'u1', 'u2', 'u3'])
  // 把 u3 拖到 u1 前面
  const o1 = cg.placeInUngrouped({}, ['u1', 'u2', 'u3'], ['u3'], { anchorId: 'u1', before: true })
  assert.deepEqual(cg.buildProjectSidebarEntries({ grouped: ordRows, groups: [], ungroupedOrder: o1 }).map(e => e.group.id), ['pin1', 'u3', 'u1', 'u2'])
  // 再把 u1 放到 u2 后面
  const o2 = cg.placeInUngrouped(o1, ['u3', 'u1', 'u2'], ['u1'], { anchorId: 'u2', before: false })
  assert.deepEqual(cg.buildProjectSidebarEntries({ grouped: ordRows, groups: [], ungroupedOrder: o2 }).map(e => e.group.id), ['pin1', 'u3', 'u2', 'u1'])
  // atStart 多条按传入顺序排在最前
  const o3 = cg.placeInUngrouped(o2, ['u3', 'u2', 'u1'], ['u1', 'u2'], { atStart: true })
  assert.deepEqual(cg.buildProjectSidebarEntries({ grouped: ordRows, groups: [], ungroupedOrder: o3 }).map(e => e.group.id), ['pin1', 'u1', 'u2', 'u3'])
  // 有分组时组内手动顺序跟随 g.members，组外跟随 ungroupedOrder
  const gOne = cg.createGroup([], { name: 'G', memberIds: ['u1', 'u2'] }).groups
  const gMixed = cg.buildProjectSidebarEntries({ grouped: ordRows, groups: gOne, ungroupedOrder: o1 })
  assert.deepEqual(gMixed.filter(e => e.kind === 'group').map(e => e.group.id), ['pin1', 'u1', 'u2', 'u3'], '组内 g.members 顺序 + 组外置顶/未分组顺序同时正确')
  cg.saveUngroupedOrder(fakeStorage, 11, o2)
  assert.deepEqual(cg.loadUngroupedOrder(fakeStorage, 11), o2)
  assert.deepEqual(cg.loadUngroupedOrder(fakeStorage, 99), {})

  const mrg = cg.mergeIntoNewGroup([], 'u2', ['u1', 'u3'], '重叠组')
  assert.deepEqual(mrg.group.members, ['u2', 'u1', 'u3'])

  // 组内发起的对话拖动：落到对话行只做排序（可跨组插入、可移出到未分组插入），永不 merge-new/into-group；允许拖到其他组头/移出分隔条
  const sortGroups = cg.createGroup([], { name: 'G1', memberIds: ['a', 'b', 'c'] }).groups
  const gidG1 = sortGroups[0].id
  const withG2 = cg.createGroup(sortGroups, { name: 'G2', memberIds: ['x', 'y'] }).groups
  const gidG2 = withG2[1].id
  const sortBefore = cg.groupedDragDropIntent(withG2, { sourceGroupId: gidG1, draggedIds: ['a'], targetKind: 'row', targetId: 'c', ratio: 0.2 })
  assert.deepEqual(sortBefore, { type: 'insert-session', gid: gidG1, targetId: 'c', before: true, text: '排在前面' })
  const sortMid = cg.groupedDragDropIntent(withG2, { sourceGroupId: gidG1, draggedIds: ['a'], targetKind: 'row', targetId: 'b', ratio: 0.5 })
  assert.deepEqual(sortMid, { type: 'insert-session', gid: gidG1, targetId: 'b', before: true, text: '排在前面' }, '同组行正中间也只排序不合并')
  const sortAfter2 = cg.groupedDragDropIntent(withG2, { sourceGroupId: gidG1, draggedIds: ['a'], targetKind: 'row', targetId: 'b', ratio: 0.8 })
  assert.deepEqual(sortAfter2, { type: 'insert-session', gid: gidG1, targetId: 'b', before: false, text: '排在后面' })
  const sortedMembers = cg.insertSessionsNearInGroup(withG2, ['a'], sortAfter2.gid, sortAfter2.targetId, sortAfter2.before)
  assert.deepEqual(sortedMembers.find(g => g.id === gidG1).members, ['b', 'a', 'c'], '组内排序后 members 更新且仍全在本组')
  assert.deepEqual(sortedMembers.find(g => g.id === gidG2).members, ['x', 'y'], '组内排序不影响其他组')

  // 跨组拖到另一组成员行 -> 插入到该组指定位置（属于跨组移动，不新建组）
  const crossRow = cg.groupedDragDropIntent(withG2, { sourceGroupId: gidG1, draggedIds: ['a'], targetKind: 'row', targetId: 'y', ratio: 0.5 })
  assert.equal(crossRow.type, 'insert-session')
  assert.equal(crossRow.gid, gidG2)
  const afterCross = cg.insertSessionsNearInGroup(withG2, ['a'], crossRow.gid, crossRow.targetId, crossRow.before)
  assert.deepEqual(afterCross.find(g => g.id === gidG1).members, ['b', 'c'])
  assert.deepEqual(afterCross.find(g => g.id === gidG2).members, ['x', 'a', 'y'])

  // 拖到另一分组头 -> 移入该组；拖到自己分组头 -> null
  assert.deepEqual(cg.groupedDragDropIntent(withG2, { sourceGroupId: gidG1, draggedIds: ['a'], targetKind: 'group-header', targetId: gidG2 }), { type: 'to-group', gid: gidG2, text: '移入「G2」' })
  assert.equal(cg.groupedDragDropIntent(withG2, { sourceGroupId: gidG1, draggedIds: ['a'], targetKind: 'group-header', targetId: gidG1 }), null)

  // 拖到未分组行 -> 移出分组并插到前/后（绝不 merge-new），拖到「其他对话」分隔条 -> ungroup（允许拖出组）
  const outPlace = cg.groupedDragDropIntent(withG2, { sourceGroupId: gidG1, draggedIds: ['a'], targetKind: 'row', targetId: 'u9', ratio: 0.8 })
  assert.deepEqual(outPlace, { type: 'ungroup-place', targetId: 'u9', before: false, text: '移出并排在后面' })
  const afterOut = cg.moveToGroup(withG2, ['a'], '')
  assert.deepEqual(afterOut.find(g => g.id === gidG1).members, ['b', 'c'], '拖出组后原组移除该成员')
  assert.equal(afterOut.length, 2, '拖到未分组行移出时不产生新分组')
  assert.deepEqual(cg.groupedDragDropIntent(withG2, { sourceGroupId: gidG1, draggedIds: ['a'], targetKind: 'ungroup-sep' }), { type: 'ungroup', text: '移出分组' })
  assert.deepEqual(cg.groupedDragDropIntent(withG2, { sourceGroupId: gidG1, draggedIds: ['a'], targetKind: 'custom-sep' }), { type: 'new-group-from-drop', text: '新建分组并命名' })

  // 拖到自己、已选中的被拖行、空白处一律 null
  assert.equal(cg.groupedDragDropIntent(withG2, { sourceGroupId: gidG1, draggedIds: ['a'], targetKind: 'row', targetId: 'a', ratio: 0.5 }), null)
  assert.equal(cg.groupedDragDropIntent(withG2, { sourceGroupId: gidG1, draggedIds: ['a', 'b'], targetKind: 'row', targetId: 'b', ratio: 0.5 }), null)
  assert.equal(cg.groupedDragDropIntent(withG2, { sourceGroupId: gidG1, draggedIds: ['a'], targetKind: 'blank' }), null)
  assert.equal(cg.groupedDragDropIntent(withG2, { sourceGroupId: '', draggedIds: ['z'], targetKind: 'row', targetId: 'b', ratio: 0.5 }), null, '未分组发起返回 null 走原未分组分支（保留 merge-new）')
  console.log('chat check passed')
})().catch(failure => {
  console.error(failure)
  process.exitCode = 1
}).finally(() => {
  database.db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})
