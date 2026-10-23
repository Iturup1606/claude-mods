// Тесты commit-guard: подтверждение мерджа (gh pr merge) строкой «вливай <код> <номер>» в чате. Ничего не
// выполняется: «инструмент» PowerShell — хук теста, $.store и $.process.run подменены. Коммит и пуш здесь не
// проверяются: им нужен настоящий git и gh.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { prNumber, scan } from '../hooks/register'

function world(on: On, ran: { n: number }, asked: { n: number }) {
  mock.store(on)
  const clock = mock.clock(on)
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
  return clock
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
  test('неверный код при верном PR: отказ, PR остаётся ждать верный', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const code = codeOf(await $.tool.call({ tool: 'PowerShell', command: MERGE }))
    const wrong = code === '1234' ? '4321' : '1234'
    await say($, `вливай ${wrong} 108`)
    await $.tool.call({ tool: 'PowerShell', command: MERGE })
    expect(ran.n).toBe(0)
    await say($, `вливай ${code} 108`)                       // верный код после неверного всё ещё работает
    await $.tool.call({ tool: 'PowerShell', command: MERGE })
    expect(ran.n).toBe(1)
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

// 0.3.0: код один на PR и живёт 30 минут после последнего отказа (причина: delete-guard.log 2026-10-23, там то же самое
// сломало подтверждение удаления: ответ через 10-15 минут, повтор команды и отказ по другому делу).
const MIN = 60 * 1000
const MERGE_B = 'gh pr merge 109 -R Iturup1606/agent-rules --squash'
type Caller = { tool: { call: (i: { tool: 'PowerShell'; command: string }) => Promise<unknown> } }
const call = ($: Caller, command: string) => $.tool.call({ tool: 'PowerShell', command })

// Отказы по двум PR с разными кодами. Math.random в песочнице только для чтения, поэтому при редком совпадении двух
// случайных кодов берётся следующая сессия (состояние у каждой своё).
async function distinct($: Caller, on: On): Promise<{ a: string; b: string }> {
  let sid = 0
  on('session.id', () => ({ value: `S${sid}` }))
  for (; sid < 20; sid++) {
    const a = codeOf(await call($, MERGE)), b = codeOf(await call($, MERGE_B))
    if (a !== b) return { a, b }
  }
  throw new Error('20 пар кодов подряд совпали')
}

describe('код один на PR, срок 30 минут', () => {
  test('сценарий владельца: агент просит, одна строка, мердж выполнен; без строки не проходит', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const code = codeOf(await call($, MERGE))
    await call($, MERGE)                                       // агент повторяет без строки владельца: всё ещё нет
    expect(ran.n).toBe(0)
    await say($, `вливай ${code} 108`)
    await call($, MERGE)
    expect(ran.n).toBe(1)
  })
  test('повтор команды не меняет код: строка с первым кодом принимается', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const first = codeOf(await call($, MERGE))
    for (let i = 0; i < 4; i++) expect(codeOf(await call($, MERGE))).toBe(first)
    await say($, `вливай ${first} 108`)
    await call($, MERGE)
    expect(ran.n).toBe(1)
  })
  test('ответ через 25 минут принимается (раньше было 10)', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    const clock = world(on, ran, asked)
    const code = codeOf(await call($, MERGE))
    await clock.advance(25 * MIN)
    await say($, `вливай ${code} 108`)
    await call($, MERGE)
    expect(ran.n).toBe(1)
  })
  test('через 31 минуту без повторов код просрочен: строка не принимается', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    const clock = world(on, ran, asked)
    const code = codeOf(await call($, MERGE))
    await clock.advance(31 * MIN)
    await say($, `вливай ${code} 108`)
    await call($, MERGE)
    expect(ran.n).toBe(0)
  })
  test('повтор команды продлевает срок: отказ на 25-й минуте, строка на 50-й принимается', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    const clock = world(on, ran, asked)
    const code = codeOf(await call($, MERGE))
    await clock.advance(25 * MIN)
    expect(codeOf(await call($, MERGE))).toBe(code)
    await clock.advance(25 * MIN)
    await say($, `вливай ${code} 108`)
    await call($, MERGE)
    expect(ran.n).toBe(1)
  })
  test('после строки мердж должен пройти в течение 30 минут, иначе снова отказ с новым запросом', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    const clock = world(on, ran, asked)
    const code = codeOf(await call($, MERGE))
    await say($, `вливай ${code} 108`)
    await clock.advance(25 * MIN)
    await call($, MERGE)
    expect(ran.n).toBe(1)
    const code2 = codeOf(await call($, MERGE))                // подтверждение одноразовое, это уже новый запрос
    await say($, `вливай ${code2} 108`)
    await clock.advance(31 * MIN)
    await call($, MERGE)
    expect(ran.n).toBe(1)
  })
  test('отказ по другому PR не стирает ожидание первого', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const { a, b } = await distinct($, on)                      // отказ по 109 раньше затирал ожидание 108
    await say($, `вливай ${a} 108`)
    await call($, MERGE)
    expect(ran.n).toBe(1)
    await call($, MERGE_B)
    expect(ran.n).toBe(1)                                       // 109 без своей строки не прошёл
    await say($, `вливай ${b} 109`)
    await call($, MERGE_B)
    expect(ran.n).toBe(2)
  })
  test('код одного PR не подходит другому', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const { a } = await distinct($, on)
    await say($, `вливай ${a} 109`)                             // код 108 на PR 109
    await call($, MERGE_B)
    expect(ran.n).toBe(0)
  })
  test('два PR подтверждены одним сообщением: оба проходят', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const { a, b } = await distinct($, on)
    await say($, `вливай ${a} 108\nвливай ${b} 109`)
    await call($, MERGE)
    await call($, MERGE_B)
    expect(ran.n).toBe(2)
  })
  test('защита та же: строка от мода и от фоновой задачи не принимается и через 20 минут', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    const clock = world(on, ran, asked)
    const code = codeOf(await call($, MERGE))
    await clock.advance(20 * MIN)
    await say($, `вливай ${code} 108`, { kind: 'plugin', name: 'other-mod', asUser: true })
    await say($, `вливай ${code} 108`, { kind: 'task-notification' })
    await call($, MERGE)
    expect(ran.n).toBe(0)
  })
})
