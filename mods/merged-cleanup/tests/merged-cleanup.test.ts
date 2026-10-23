// Тесты merged-cleanup на СИМУЛЯЦИИ: git, gh и PowerShell подменены записанными ответами ($.process.run),
// подтверждение — строка с кодом в сообщении теста. Команды только записываются, ничего не выполняется: настоящий
// журнал D:\MyProject\skill-audit\changes.md и репозитории не трогаются.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PR = JSON.stringify({ state: 'MERGED', headRefName: 'feature-merged', baseRefName: 'main', mergedAt: '2026-10-13T08:00:00Z', title: 'Фича A', mergeCommit: { oid: '52e7396abcdef' } })
// Второй PR (13): ветка feature-two ведёт себя в симуляции как feature-merged, но без своего worktree.
const PR2 = JSON.stringify({ state: 'MERGED', headRefName: 'feature-two', baseRefName: 'main', mergedAt: '2026-10-13T09:00:00Z', title: 'Фича B', mergeCommit: { oid: '63f8407abcdef' } })
const WT = 'worktree D:/t/repo\nHEAD 111\nbranch refs/heads/main\n\nworktree D:/t/wt\nHEAD e745690aaa\nbranch refs/heads/feature-merged\n'
const AGENT_RULES = 'https://github.com/Iturup1606/agent-rules.git'

type World = { remote: string; mirror: boolean }

function answerFor(argv: readonly string[], w: World): { exitCode: number; stdout: string; stderr: string } {
  const a = argv.join(' ').replace(/feature-two/g, 'feature-merged')
  const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' })
  if (a === 'git rev-parse --show-toplevel') return ok('D:/t/repo\n')
  if (a.startsWith('gh pr view 12')) return ok(PR)
  if (a.startsWith('gh pr view 13')) return ok(PR2)
  if (a.includes('remote get-url origin')) return ok(w.remote + '\n')
  if (a.includes('ls-tree --name-only HEAD scripts/mirror-skills.ps1')) return ok(w.mirror ? 'scripts/mirror-skills.ps1\n' : '')
  if (a.includes('rev-parse --abbrev-ref HEAD')) return ok('main\n')
  if (a.includes('rev-parse --verify --quiet refs/heads/feature-merged')) return ok('e745690aaa\n')
  if (a.includes('rev-parse --verify --quiet refs/remotes/origin/feature-merged')) return ok('e745690aaa\n')
  if (a.includes('ls-remote --heads origin feature-merged')) return ok('e745690aaa\trefs/heads/feature-merged\n')
  if (a.includes('worktree list --porcelain')) return ok(WT)
  if (a.includes('status --porcelain')) return ok('')
  if (a.includes('merge-base --is-ancestor')) return { exitCode: 1, stdout: '', stderr: '' }
  if (a.includes('merge-base e745690aaa origin/main')) return ok('5649558\n')
  if (a.includes('diff --name-only 5649558 e745690aaa')) return ok('a.txt\n')
  if (a.includes('diff --quiet e745690aaa origin/main -- a.txt')) return ok()
  if (a.includes('Get-ChildItem')) return ok('{"files":2,"bytes":111}')
  if (a.includes('Get-Date')) return ok('2026-10-13 12:00\n')
  if (a.includes('Test-Path')) return ok('True\n')
  return ok()
}

// Кнопок нет: /merged отвечает кодом, подтверждение — строка «удаляй ветку <код> <имя>» в сообщении.
// Часы подменены и не идут: /merged, который мод ставит в очередь по таймеру, тест запускает сам.
function world(on: On, calls: string[], asks: string[], w: World) {
  mock.env(on, {})
  mock.store(on)
  const clock = mock.clock(on)
  on('process.run', (_$, e) => { calls.push(e.argv.join(' ')); return { value: answerFor(e.argv, w) } })
  on('tool.call', { tool: 'AskUserQuestion' }, (_$, e) => {
    asks.push(e.questions[0].question)
    return { result: { questions: e.questions, answers: { [e.questions[0].question]: 'Удалить' } } }
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  return clock
}

type Origin = { kind: 'composer' } | { kind: 'task-notification' } | { kind: 'plugin'; name: string; asUser?: true }
type Eng = {
  command: { run: (i: { command: string; args?: string }) => Promise<{ text?: string } | undefined> }
  prompt: { submit: (i: { text: string; wait: boolean; origin: Origin }) => Promise<unknown> }
}
const mergedPr = async ($: Eng, pr: string) => (await $.command.run({ command: 'merged', args: pr }))?.text ?? ''
const merged = async ($: Eng) => mergedPr($, '12')
const say = ($: Eng, text: string, origin: Origin = { kind: 'composer' }) => $.prompt.submit({ text, wait: false, origin })
const codeOf = (text: string) => /Код (\d{4})/.exec(text)?.[1] ?? ''
const deletes = (calls: string[]) => calls.filter(c => /worktree remove|branch -D|push origin --delete/.test(c))

const journalWrites = (calls: string[]) => calls.filter(c => c.includes('AppendAllText'))

// /merged, строка с кодом от человека, снова /merged: текст второго запуска.
async function confirmed($: Eng, line = (code: string) => `удаляй ветку ${code} feature-merged`): Promise<string> {
  const code = codeOf(await merged($))
  await say($, line(code))
  return merged($)
}

// Определение agent-rules проверяется через саму команду: вызов $ из теста идёт ниже хуков теста,
// поэтому подменённые ответы git доходят только до кода плагина. Признак: пишется ли строка в журнал.
async function journalCount($: Eng, on: On, w: World): Promise<number> {
  const calls: string[] = []
  world(on, calls, [], w)
  await confirmed($)
  return journalWrites(calls).length
}

describe('как узнаётся agent-rules', () => {
  test('origin Iturup1606/agent-rules (https) и mirror-skills.ps1 в коммите: журнал пишется', async ($, on) => {
    expect(await journalCount($, on, { remote: AGENT_RULES, mirror: true })).toBe(1)
  })
  test('origin в виде ssh тоже узнаётся', async ($, on) => {
    expect(await journalCount($, on, { remote: 'git@github.com:Iturup1606/agent-rules.git', mirror: true })).toBe(1)
  })
  test('чужой origin (тестовый стенд): журнала нет', async ($, on) => {
    expect(await journalCount($, on, { remote: 'D:\\claude-mods\\_test\\merged-remote.git', mirror: true })).toBe(0)
  })
  test('похожий origin, но другой репозиторий: журнала нет', async ($, on) => {
    expect(await journalCount($, on, { remote: 'https://github.com/Iturup1606/agent-rules-old.git', mirror: true })).toBe(0)
  })
  test('origin agent-rules, но mirror-skills.ps1 в коммите нет: журнала нет', async ($, on) => {
    expect(await journalCount($, on, { remote: AGENT_RULES, mirror: false })).toBe(0)
  })
})

describe('уборка и журнал (симуляция git)', () => {
  test('agent-rules, «… и на сервере»: удаление и строка в skill-audit\\changes.md', async ($, on) => {
    const calls: string[] = [], asks: string[] = []
    world(on, calls, asks, { remote: AGENT_RULES, mirror: true })
    const text = await confirmed($, code => `удаляй ветку ${code} feature-merged и на сервере`)
    expect(calls.some(c => c.includes('worktree remove D:\\t\\wt'))).toBe(true)
    expect(calls.some(c => c.includes('branch -D feature-merged'))).toBe(true)
    expect(calls.some(c => c.includes('push origin --delete feature-merged'))).toBe(true)
    const w = journalWrites(calls)
    expect(w.length).toBe(1)
    expect(w[0]).toContain('D:\\\\MyProject\\\\skill-audit\\\\changes.md')
    expect(w[0]).toContain('| 2026-10-13 12:00 | merged | PR #12 смерджен (2026-10-13 08:00 UTC, коммит 52e7396)')
    expect(w[0]).toContain('git -C D:\\\\t\\\\repo branch feature-merged e745690 (пока коммит не вычищен сборщиком мусора)')
    expect(w[0]).toContain('содержимое возвращать не нужно: оно в main |')
    expect(asks.length).toBe(0)
    expect(text).toContain('строка записана в D:\\MyProject\\skill-audit\\changes.md')
  })
  test('другой репозиторий, строка без «на сервере»: локальная уборка, ветка на сервере цела, журнала нет', async ($, on) => {
    const calls: string[] = [], asks: string[] = []
    world(on, calls, asks, { remote: 'D:\\claude-mods\\_test\\merged-remote.git', mirror: false })
    const text = await confirmed($)
    expect(calls.some(c => c.includes('branch -D feature-merged'))).toBe(true)
    expect(calls.some(c => c.includes('push origin --delete'))).toBe(false)
    expect(journalWrites(calls).length).toBe(0)
    expect(text).not.toContain('changes.md')
  })
})

describe('подтверждение в чате', () => {
  test('первый /merged: список, код и строки подтверждения, ничего не удалено, кнопок нет', async ($, on) => {
    const calls: string[] = [], asks: string[] = []
    world(on, calls, asks, { remote: AGENT_RULES, mirror: true })
    const text = await merged($)
    const code = codeOf(text)
    expect(code).toMatch(/^\d{4}$/)
    expect(text).toContain(`удаляй ветку ${code} feature-merged`)
    expect(text).toContain(`удаляй ветку ${code} feature-merged и на сервере`)
    expect(text).toContain('worktree D:\\t\\wt: 2 файла')
    expect(deletes(calls)).toEqual([])
    expect(asks.length).toBe(0)
  })
  test('строка без кода: ничего не удаляется', async ($, on) => {
    const calls: string[] = []
    world(on, calls, [], { remote: AGENT_RULES, mirror: true })
    await merged($)
    await say($, 'удаляй ветку feature-merged')
    await merged($)
    expect(deletes(calls)).toEqual([])
  })
  test('неверный код при верной ветке: ничего не удаляется, верный код после него работает', async ($, on) => {
    const calls: string[] = []
    world(on, calls, [], { remote: AGENT_RULES, mirror: true })
    const code = codeOf(await merged($))
    const wrong = code === '1234' ? '4321' : '1234'
    await say($, `удаляй ветку ${wrong} feature-merged`)
    await merged($)
    expect(deletes(calls)).toEqual([])
    await say($, `удаляй ветку ${code} feature-merged`)
    await merged($)
    expect(deletes(calls).length).toBeGreaterThan(0)
  })
  test('верный код, но другая ветка: ничего не удаляется', async ($, on) => {
    const calls: string[] = []
    world(on, calls, [], { remote: AGENT_RULES, mirror: true })
    const code = codeOf(await merged($))
    await say($, `удаляй ветку ${code} main`)
    await merged($)
    expect(deletes(calls)).toEqual([])
  })
  for (const origin of [{ kind: 'plugin', name: 'other-mod' }, { kind: 'plugin', name: 'other-mod', asUser: true }, { kind: 'task-notification' }] as Origin[]) {
    test(`строка с верным кодом, но от ${JSON.stringify(origin)}: ничего не удаляется`, async ($, on) => {
      const calls: string[] = []
      world(on, calls, [], { remote: AGENT_RULES, mirror: true })
      const code = codeOf(await merged($))
      await say($, `удаляй ветку ${code} feature-merged`, origin)
      await merged($)
      expect(deletes(calls)).toEqual([])
    })
  }
  test('подтверждение работает один раз: третий /merged и повтор строки снова дают код', async ($, on) => {
    const calls: string[] = []
    world(on, calls, [], { remote: 'D:\\claude-mods\\_test\\merged-remote.git', mirror: false })
    const code = codeOf(await merged($))
    await say($, `удаляй ветку ${code} feature-merged`)
    await merged($)
    expect(deletes(calls).length).toBe(2)
    expect(codeOf(await merged($))).toMatch(/^\d{4}$/)
    await say($, `удаляй ветку ${code} feature-merged`)
    expect(codeOf(await merged($))).toMatch(/^\d{4}$/)
    expect(deletes(calls).length).toBe(2)
  })
})

// 0.4.0: код один на PR и живёт 30 минут после последнего запуска (причина: delete-guard.log 2026-10-23, там то же
// самое сломало подтверждение удаления: ответ через 10-15 минут, повтор команды и отказ по другому делу).
const MIN = 60 * 1000
const LOCAL = { remote: 'D:\\claude-mods\\_test\\merged-remote.git', mirror: false }   // без журнала agent-rules
const has = (calls: string[], what: string) => calls.some(c => c.includes(what))

// Запуски по PR 12 и 13 с разными кодами. Math.random в песочнице только для чтения, поэтому при редком совпадении
// двух случайных кодов берётся следующая сессия (состояние у каждой своё).
async function distinct($: Eng, on: On): Promise<{ a: string; b: string }> {
  let sid = 0
  on('session.id', () => ({ value: `S${sid}` }))
  for (; sid < 20; sid++) {
    const a = codeOf(await mergedPr($, '12')), b = codeOf(await mergedPr($, '13'))
    if (a !== b) return { a, b }
  }
  throw new Error('20 пар кодов подряд совпали')
}

describe('код один на PR, срок 30 минут', () => {
  test('сценарий владельца: просьба, повтор, одна строка, ветка удалена; без строки не удаляется', async ($, on) => {
    const calls: string[] = []
    world(on, calls, [], LOCAL)
    const code = codeOf(await merged($))
    await merged($)                                               // агент повторяет без строки владельца: всё ещё нет
    expect(deletes(calls)).toEqual([])
    await say($, `удаляй ветку ${code} feature-merged`)
    await merged($)
    expect(has(calls, 'branch -D feature-merged')).toBe(true)
  })
  test('повтор /merged не меняет код: строка с первым кодом принимается', async ($, on) => {
    const calls: string[] = []
    world(on, calls, [], LOCAL)
    const first = codeOf(await merged($))
    for (let i = 0; i < 4; i++) expect(codeOf(await merged($))).toBe(first)
    await say($, `удаляй ветку ${first} feature-merged`)
    await merged($)
    expect(has(calls, 'branch -D feature-merged')).toBe(true)
  })
  test('ответ через 25 минут принимается (раньше было 10)', async ($, on) => {
    const calls: string[] = []
    const clock = world(on, calls, [], LOCAL)
    const code = codeOf(await merged($))
    await clock.advance(25 * MIN)
    await say($, `удаляй ветку ${code} feature-merged`)
    await merged($)
    expect(has(calls, 'branch -D feature-merged')).toBe(true)
  })
  test('через 31 минуту без повторов код просрочен: строка не принимается', async ($, on) => {
    const calls: string[] = []
    const clock = world(on, calls, [], LOCAL)
    const code = codeOf(await merged($))
    await clock.advance(31 * MIN)
    await say($, `удаляй ветку ${code} feature-merged`)
    await merged($)
    expect(deletes(calls)).toEqual([])
  })
  test('повтор /merged продлевает срок: запуск на 25-й минуте, строка на 50-й принимается', async ($, on) => {
    const calls: string[] = []
    const clock = world(on, calls, [], LOCAL)
    const code = codeOf(await merged($))
    await clock.advance(25 * MIN)
    expect(codeOf(await merged($))).toBe(code)
    await clock.advance(25 * MIN)
    await say($, `удаляй ветку ${code} feature-merged`)
    await merged($)
    expect(has(calls, 'branch -D feature-merged')).toBe(true)
  })
  test('после строки /merged должен пройти в течение 30 минут, иначе снова просит подтверждение', async ($, on) => {
    const calls: string[] = []
    const clock = world(on, calls, [], LOCAL)
    const code = codeOf(await merged($))
    await say($, `удаляй ветку ${code} feature-merged`)
    await clock.advance(31 * MIN)
    const text = await merged($)
    expect(deletes(calls)).toEqual([])
    expect(codeOf(text)).toMatch(/^\d{4}$/)
  })
  test('/merged по другому PR не стирает ожидание первого', async ($, on) => {
    const calls: string[] = []
    world(on, calls, [], LOCAL)
    const { a, b } = await distinct($, on)                      // запуск по PR 13 раньше затирал ожидание PR 12
    await say($, `удаляй ветку ${a} feature-merged`)
    await merged($)
    expect(has(calls, 'branch -D feature-merged')).toBe(true)  // PR 12 прошёл
    await mergedPr($, '13')
    expect(has(calls, 'branch -D feature-two')).toBe(false)    // PR 13 без своей строки не прошёл
    await say($, `удаляй ветку ${b} feature-two`)
    await mergedPr($, '13')
    expect(has(calls, 'branch -D feature-two')).toBe(true)
  })
  test('код одного PR не подходит ветке другого', async ($, on) => {
    const calls: string[] = []
    world(on, calls, [], LOCAL)
    const { a } = await distinct($, on)
    await say($, `удаляй ветку ${a} feature-two`)               // код PR 12 на ветке PR 13
    await mergedPr($, '13')
    expect(has(calls, 'branch -D feature-two')).toBe(false)
  })
  test('два PR подтверждены одним сообщением: оба проходят', async ($, on) => {
    const calls: string[] = []
    world(on, calls, [], LOCAL)
    const { a, b } = await distinct($, on)
    await say($, `удаляй ветку ${a} feature-merged\nудаляй ветку ${b} feature-two`)
    await merged($)
    await mergedPr($, '13')
    expect(has(calls, 'branch -D feature-merged')).toBe(true)
    expect(has(calls, 'branch -D feature-two')).toBe(true)
  })
  test('защита та же: строка от мода и от фоновой задачи не принимается и через 20 минут', async ($, on) => {
    const calls: string[] = []
    const clock = world(on, calls, [], LOCAL)
    const code = codeOf(await merged($))
    await clock.advance(20 * MIN)
    await say($, `удаляй ветку ${code} feature-merged`, { kind: 'plugin', name: 'other-mod', asUser: true })
    await say($, `удаляй ветку ${code} feature-merged`, { kind: 'task-notification' })
    await merged($)
    expect(deletes(calls)).toEqual([])
  })
})
