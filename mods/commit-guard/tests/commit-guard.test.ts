// Тесты commit-guard: подтверждение мерджа (gh pr merge) строкой «вливай <код> <номер>» в чате. Ничего не
// выполняется: «инструмент» PowerShell — хук теста, $.store и $.process.run подменены. Коммит и пуш здесь не
// проверяются: им нужен настоящий git и gh.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { prNumber, scan } from '../hooks/register'

function world(on: On, ran: { n: number }, asked: { n: number }) {
  mock.store(on)
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('tool.call', { tool: 'AskUserQuestion' }, (_$, e) => {
    asked.n++
    return { result: { questions: e.questions, answers: { [e.questions[0].question]: 'Влить' } } }
  })
  on('tool.call', { tool: 'PowerShell' }, () => {
    ran.n++
    return { result: { stdout: 'ok', stderr: '', interrupted: false } }
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }))
}

type Origin = { kind: 'composer' } | { kind: 'task-notification' } | { kind: 'plugin'; name: string; asUser?: true }
type Eng = { prompt: { submit: (i: { text: string; wait: boolean; origin: Origin }) => Promise<unknown> } }
const say = ($: Eng, text: string, origin: Origin = { kind: 'composer' }) => $.prompt.submit({ text, wait: false, origin })
const codeOf = (r: unknown) => /Код (\d{4})/.exec(JSON.stringify(r))?.[1] ?? ''

const MERGE = 'gh pr merge 108 -R Iturup1606/agent-rules --squash'

describe('разбор команд', () => {
  test('gh pr merge находится', () => {
    expect(scan(MERGE).map(f => f.kind)).toEqual(['merge'])
  })
  test('номер PR: число, #число, ссылка, после ключей; ветка и пусто — нет номера', () => {
    expect(prNumber(MERGE)).toBe('108')
    expect(prNumber('gh pr merge -R o/r --squash #12')).toBe('12')
    expect(prNumber('gh pr merge https://github.com/o/r/pull/7 --merge')).toBe('7')
    expect(prNumber('gh pr merge --subject "fix 99" 15')).toBe('15')
    expect(prNumber('gh pr merge feature-x')).toBe(null)
    expect(prNumber('gh pr merge --squash')).toBe(null)
  })
})

describe('подтверждение мерджа в чате', () => {
  test('без строки: отказ с кодом и строкой «вливай», кнопок нет', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const r = await $.tool.call({ tool: 'PowerShell', command: MERGE })
    const code = codeOf(r)
    expect(code).toMatch(/^\d{4}$/)
    expect(JSON.stringify(r)).toContain(`вливай ${code} 108`)
    expect(ran.n).toBe(0)
    expect(asked.n).toBe(0)
  })
  test('строка с кодом от человека: мердж выполняется', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const code = codeOf(await $.tool.call({ tool: 'PowerShell', command: MERGE }))
    await say($, `вливай ${code} 108`)
    await $.tool.call({ tool: 'PowerShell', command: MERGE })
    expect(ran.n).toBe(1)
  })
  test('без номера PR в команде: отказ без кода', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const r = await $.tool.call({ tool: 'PowerShell', command: 'gh pr merge --squash' })
    expect(codeOf(r)).toBe('')
    expect(JSON.stringify(r)).toContain('нет номера PR')
    expect(ran.n).toBe(0)
  })
  test('строка без кода: отказ', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    await $.tool.call({ tool: 'PowerShell', command: MERGE })
    await say($, 'вливай 108')
    await $.tool.call({ tool: 'PowerShell', command: MERGE })
    expect(ran.n).toBe(0)
  })
  test('старый код (из прошлого отказа): отказ', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const old = codeOf(await $.tool.call({ tool: 'PowerShell', command: MERGE }))
    let fresh = old
    while (fresh === old) fresh = codeOf(await $.tool.call({ tool: 'PowerShell', command: MERGE }))
    await say($, `вливай ${old} 108`)
    await $.tool.call({ tool: 'PowerShell', command: MERGE })
    expect(ran.n).toBe(0)
  })
  test('верный код, но другой номер PR: отказ', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const code = codeOf(await $.tool.call({ tool: 'PowerShell', command: MERGE }))
    await say($, `вливай ${code} 109`)
    await $.tool.call({ tool: 'PowerShell', command: MERGE })
    expect(ran.n).toBe(0)
  })
  for (const origin of [{ kind: 'plugin', name: 'other-mod' }, { kind: 'plugin', name: 'other-mod', asUser: true }, { kind: 'task-notification' }] as Origin[]) {
    test(`строка с верным кодом, но от ${JSON.stringify(origin)}: отказ`, async ($, on) => {
      const ran = { n: 0 }, asked = { n: 0 }
      world(on, ran, asked)
      const code = codeOf(await $.tool.call({ tool: 'PowerShell', command: MERGE }))
      await say($, `вливай ${code} 108`, origin)
      await $.tool.call({ tool: 'PowerShell', command: MERGE })
      expect(ran.n).toBe(0)
    })
  }
  test('подтверждение работает один раз: второй мердж и повтор строки — отказ', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const code = codeOf(await $.tool.call({ tool: 'PowerShell', command: MERGE }))
    await say($, `вливай ${code} 108`)
    await $.tool.call({ tool: 'PowerShell', command: MERGE })
    expect(ran.n).toBe(1)
    await $.tool.call({ tool: 'PowerShell', command: MERGE })
    expect(ran.n).toBe(1)
    await say($, `вливай ${code} 108`)
    await $.tool.call({ tool: 'PowerShell', command: MERGE })
    expect(ran.n).toBe(1)
  })
})
