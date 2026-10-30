// Тесты delete-guard: разбор команд и подтверждение строкой с кодом в чате. Диск не трогается:
// подсчёт файлов ($.process.run), переменные и $.store подменены, «инструмент» PowerShell — хук теста.
import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { scan } from '../hooks/register'

const kinds = (cmd: string, shell: 'PowerShell' | 'Bash' = 'PowerShell') => scan(cmd, shell).map(o => o.kind)

describe('разбор команд', () => {
  test('Remove-Item с ключами и -Confirm:$false видит путь', () => {
    const ops = scan("Remove-Item -LiteralPath 'D:\\t\\a.txt' -Force -Confirm:$false", 'PowerShell')
    expect(ops).toEqual([{ kind: 'files', via: 'remove-item', dir: undefined, paths: ['D:\\t\\a.txt'] }])
  })
  test('rd /s /q папка', () => {
    expect(scan('rd /s /q old-folder', 'PowerShell')).toEqual([{ kind: 'files', via: 'rd', dir: undefined, paths: ['old-folder'] }])
  })
  test('cd перед удалением задаёт папку', () => {
    const ops = scan('Set-Location D:\\t; del a.txt', 'PowerShell')
    expect(ops).toEqual([{ kind: 'files', via: 'del', dir: 'D:\\t', paths: ['a.txt'] }])
  })
  test('git branch -D, git push --delete, :ветка, worktree remove, git clean', () => {
    expect(kinds('git -C D:\\t branch -D feature-x')).toEqual(['branch'])
    expect(kinds('git push origin --delete feature-x')).toEqual(['remote-branch'])
    expect(kinds('git push origin :feature-x')).toEqual(['remote-branch'])
    expect(kinds('git worktree remove D:\\t\\wt')).toEqual(['worktree'])
    expect(kinds('git clean -fd')).toEqual(['clean'])
  })
  test('rm -rf в Bash, путь в стиле /d/...', () => {
    expect(scan('rm -rf /d/t/old', 'Bash')).toEqual([{ kind: 'files', via: 'rm', dir: undefined, paths: ['/d/t/old'] }])
  })
  test('без удаления ничего не ловится', () => {
    expect(kinds('Get-ChildItem D:\\t -Recurse')).toEqual([])
    expect(kinds('git commit -m "rm old files"')).toEqual([])
    expect(kinds('git rm --cached .env')).toEqual([])
    expect(kinds('git clean -n')).toEqual([])
    expect(kinds('git push origin main')).toEqual([])
  })
  test('переменные, маски и конвейер: список неизвестен', () => {
    expect(kinds('Remove-Item $target')).toEqual(['unknown'])
    expect(kinds('Remove-Item D:\\t\\*.log')).toEqual(['unknown'])
    expect(kinds('Get-ChildItem D:\\t | Remove-Item')).toEqual(['unknown'])
    expect(kinds('[IO.File]::Delete("D:\\t\\a.txt")')).toEqual(['unknown'])
    expect(kinds('py -c "import shutil; shutil.rmtree(\'D:/t\')"')).toEqual(['unknown'])
  })
})

// Мир под плагином: подсчёт файлов, переменные, хранилище, «инструмент» и низ для сообщений из чата.
// Кнопок нет: подтверждение — строка «удаляй <код> <путь>» в сообщении, код берётся из отказа.
function world(on: On, ran: { n: number }, asked: { n: number }) {
  mock.env(on, { USERPROFILE: 'C:\\Users\\T' })
  mock.store(on)
  const clock = mock.clock(on)
  // Подсчёт файлов: каждый путь из скрипта считается файлом в 2 КБ. Остальные запуски (журнал) отвечают пусто.
  on('process.run', (_$, e) => {
    const m = /ConvertFrom-Json '(.*)'/.exec(e.argv[e.argv.length - 1] ?? '')
    if (!m) return { value: { exitCode: 0, stdout: '', stderr: '' } }
    const paths = JSON.parse(m[1].replace(/''/g, "'")) as string[]
    return { value: { exitCode: 0, stdout: JSON.stringify(paths.map(p => ({ path: p, kind: 'file', files: 1, bytes: 2048 }))), stderr: '' } }
  })
  on('tool.call', { tool: 'AskUserQuestion' }, ($, e) => {
    asked.n++
    return { result: { questions: e.questions, answers: { [e.questions[0].question]: 'Удалить' } } }
  })
  on('tool.call', { tool: 'PowerShell' }, () => {
    ran.n++
    return { result: { stdout: 'ok', stderr: '', interrupted: false } }
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  return clock
}

type Origin = { kind: 'composer' } | { kind: 'task-notification' } | { kind: 'plugin'; name: string; asUser?: true }
type Eng = {
  tool: { call: (i: { tool: 'PowerShell'; command: string }) => Promise<unknown> }
  prompt: { submit: (i: { text: string; wait: boolean; origin: Origin }) => Promise<unknown> }
}
const DEL = 'Remove-Item D:\\t\\a.txt'
const say = ($: Eng, text: string, origin: Origin = { kind: 'composer' }) => $.prompt.submit({ text, wait: false, origin })
const codeOf = (r: unknown) => /Код (\d{4})/.exec(JSON.stringify(r))?.[1] ?? ''

describe('подтверждение в чате', () => {
  test('Get-ChildItem проходит без отказа', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    await $.tool.call({ tool: 'PowerShell', command: 'Get-ChildItem D:\\t' })
    expect(ran.n).toBe(1)
  })
  test('без строки: отказ с кодом, списком и строкой подтверждения, кнопок нет', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const r = await $.tool.call({ tool: 'PowerShell', command: DEL })
    const code = codeOf(r)
    expect(code).toMatch(/^\d{4}$/)
    expect(JSON.stringify(r)).toContain('2 КБ')
    expect(JSON.stringify(r)).toContain(`удаляй ${code} D:\\\\t\\\\a.txt`)
    expect(ran.n).toBe(0)
    expect(asked.n).toBe(0)
  })
  test('строка с кодом от человека: команда выполняется', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const code = codeOf(await $.tool.call({ tool: 'PowerShell', command: DEL }))
    await say($, `удаляй ${code} D:\\t\\a.txt`)
    await $.tool.call({ tool: 'PowerShell', command: DEL })
    expect(ran.n).toBe(1)
  })
  test('путь в другом регистре и в кавычках тоже засчитывается', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const code = codeOf(await $.tool.call({ tool: 'PowerShell', command: DEL }))
    await say($, `Понял.\nУдаляй ${code} "d:/T/A.txt"`)
    await $.tool.call({ tool: 'PowerShell', command: DEL })
    expect(ran.n).toBe(1)
  })
  test('строка без кода: отказ', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    await $.tool.call({ tool: 'PowerShell', command: DEL })
    await say($, 'удаляй D:\\t\\a.txt')
    await $.tool.call({ tool: 'PowerShell', command: DEL })
    expect(ran.n).toBe(0)
  })
  test('неверный код при верном пути: отказ, цель остаётся ждать верный', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const code = codeOf(await $.tool.call({ tool: 'PowerShell', command: DEL }))
    const wrong = code === '1234' ? '4321' : '1234'
    await say($, `удаляй ${wrong} D:\\t\\a.txt`)
    await $.tool.call({ tool: 'PowerShell', command: DEL })
    expect(ran.n).toBe(0)
    await say($, `удаляй ${code} D:\\t\\a.txt`)           // верный код после неверного всё ещё работает
    await $.tool.call({ tool: 'PowerShell', command: DEL })
    expect(ran.n).toBe(1)
  })
  test('чужой код (не тот путь): отказ', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const code = codeOf(await $.tool.call({ tool: 'PowerShell', command: DEL }))
    await say($, `удаляй ${code} D:\\t\\b.txt`)
    await $.tool.call({ tool: 'PowerShell', command: DEL })
    expect(ran.n).toBe(0)
  })
  for (const origin of [{ kind: 'plugin', name: 'other-mod' }, { kind: 'plugin', name: 'other-mod', asUser: true }, { kind: 'task-notification' }] as Origin[]) {
    test(`строка с верным кодом, но от ${JSON.stringify(origin)}: отказ`, async ($, on) => {
      const ran = { n: 0 }, asked = { n: 0 }
      world(on, ran, asked)
      const code = codeOf(await $.tool.call({ tool: 'PowerShell', command: DEL }))
      await say($, `удаляй ${code} D:\\t\\a.txt`, origin)
      await $.tool.call({ tool: 'PowerShell', command: DEL })
      expect(ran.n).toBe(0)
    })
  }
  test('подтверждение работает один раз: вторая команда и повтор той же строки — отказ', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const code = codeOf(await $.tool.call({ tool: 'PowerShell', command: DEL }))
    await say($, `удаляй ${code} D:\\t\\a.txt`)
    await $.tool.call({ tool: 'PowerShell', command: DEL })
    expect(ran.n).toBe(1)
    await $.tool.call({ tool: 'PowerShell', command: DEL })
    expect(ran.n).toBe(1)
    await say($, `удаляй ${code} D:\\t\\a.txt`)
    await $.tool.call({ tool: 'PowerShell', command: DEL })
    expect(ran.n).toBe(1)
  })
  test('ветка: строка «удаляй ветку <код> <имя>»', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const r = await $.tool.call({ tool: 'PowerShell', command: 'git branch -D feature-x' })
    const code = codeOf(r)
    expect(JSON.stringify(r)).toContain(`удаляй ветку ${code} feature-x`)
    await say($, `удаляй ветку ${code} feature-x`)
    await $.tool.call({ tool: 'PowerShell', command: 'git branch -D feature-x' })
    expect(ran.n).toBe(1)
  })
  test('две сессии: отказ другой сессии не вытесняет свой, чужой код в своей сессии не работает', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    let sid = 'A'
    on('session.id', () => ({ value: sid }))
    const codeA = codeOf(await $.tool.call({ tool: 'PowerShell', command: DEL }))
    sid = 'B'
    const codeB = codeOf(await $.tool.call({ tool: 'PowerShell', command: DEL }))
    sid = 'A'
    if (codeB !== codeA) {
      await say($, `удаляй ${codeB} D:\\t\\a.txt`)
      await $.tool.call({ tool: 'PowerShell', command: DEL })
      expect(ran.n).toBe(0)
    }
    const codeA2 = codeOf(await $.tool.call({ tool: 'PowerShell', command: DEL }))
    sid = 'B'
    await $.tool.call({ tool: 'PowerShell', command: DEL })        // ещё один отказ в B между отказом A и строкой
    sid = 'A'
    await say($, `удаляй ${codeA2} D:\\t\\a.txt`)
    await $.tool.call({ tool: 'PowerShell', command: DEL })
    expect(ran.n).toBe(1)
  })
  test('список неизвестен: отказ без кода', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const r = await $.tool.call({ tool: 'PowerShell', command: 'Remove-Item $target' })
    expect(codeOf(r)).toBe('')
    expect(JSON.stringify(r)).toContain('подтвердить нельзя')
    expect(ran.n).toBe(0)
  })
})

// 0.3.0: код один на цель и живёт 30 минут после последнего отказа. Причина (delete-guard.log 2026-10-23):
// владелец отвечал через 10-15 минут, а повтор команды и отказ по другому пути меняли или стирали код.
const MIN = 60 * 1000
const A = 'Remove-Item D:\\t\\a.txt', B = 'Remove-Item D:\\t\\b.txt'
const call = ($: Eng, command: string) => $.tool.call({ tool: 'PowerShell', command })

// Отказы по A и B с разными кодами. Math.random в песочнице только для чтения, поэтому при редком совпадении двух
// случайных кодов берётся следующая сессия (состояние у каждой своё).
async function distinct($: Eng, on: On): Promise<{ a: string; b: string }> {
  let sid = 0
  on('session.id', () => ({ value: `S${sid}` }))
  for (; sid < 20; sid++) {
    const a = codeOf(await call($, A)), b = codeOf(await call($, B))
    if (a !== b) return { a, b }
  }
  throw new Error('20 пар кодов подряд совпали')
}

describe('код один на цель, срок 30 минут', () => {
  test('сценарий владельца: агент просит, одна строка, файл удалён; без строки не проходит', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const code = codeOf(await call($, DEL))
    expect(ran.n).toBe(0)
    await call($, DEL)                                              // агент повторяет без строки владельца: всё ещё нет
    expect(ran.n).toBe(0)
    await say($, `удаляй ${code} D:\\t\\a.txt`)                      // владелец пишет один раз
    await call($, DEL)
    expect(ran.n).toBe(1)
  })
  test('повтор команды не меняет код: строка с первым кодом принимается', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const first = codeOf(await call($, DEL))
    for (let i = 0; i < 4; i++) expect(codeOf(await call($, DEL))).toBe(first)
    await say($, `удаляй ${first} D:\\t\\a.txt`)
    await call($, DEL)
    expect(ran.n).toBe(1)
  })
  test('ответ через 25 минут принимается (раньше было 10)', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    const clock = world(on, ran, asked)
    const code = codeOf(await call($, DEL))
    await clock.advance(25 * MIN)
    await say($, `удаляй ${code} D:\\t\\a.txt`)
    await call($, DEL)
    expect(ran.n).toBe(1)
  })
  test('через 31 минуту без повторов код просрочен: строка не принимается', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    const clock = world(on, ran, asked)
    const code = codeOf(await call($, DEL))
    await clock.advance(31 * MIN)
    await say($, `удаляй ${code} D:\\t\\a.txt`)
    await call($, DEL)
    expect(ran.n).toBe(0)
  })
  test('повтор команды продлевает срок: отказ на 25-й минуте, строка на 50-й принимается', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    const clock = world(on, ran, asked)
    const code = codeOf(await call($, DEL))
    await clock.advance(25 * MIN)
    expect(codeOf(await call($, DEL))).toBe(code)
    await clock.advance(25 * MIN)
    await say($, `удаляй ${code} D:\\t\\a.txt`)
    await call($, DEL)
    expect(ran.n).toBe(1)
  })
  test('после строки команда должна пройти в течение 30 минут, иначе снова отказ', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    const clock = world(on, ran, asked)
    const code = codeOf(await call($, DEL))
    await say($, `удаляй ${code} D:\\t\\a.txt`)
    await clock.advance(25 * MIN)
    await call($, DEL)
    expect(ran.n).toBe(1)
    const code2 = codeOf(await call($, DEL))                       // подтверждение одноразовое, это уже новый запрос
    await say($, `удаляй ${code2} D:\\t\\a.txt`)
    await clock.advance(31 * MIN)
    await call($, DEL)
    expect(ran.n).toBe(1)
  })
  test('отказ по другому пути не стирает ожидание первого', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const { a, b } = await distinct($, on)                          // отказ по B раньше затирал ожидание A
    await say($, `удаляй ${a} D:\\t\\a.txt`)
    await call($, A)
    expect(ran.n).toBe(1)                                           // A прошёл
    await call($, B)
    expect(ran.n).toBe(1)                                           // B без своей строки не прошёл
    await say($, `удаляй ${b} D:\\t\\b.txt`)
    await call($, B)
    expect(ran.n).toBe(2)
  })
  test('код одной цели не подходит другой', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const { a } = await distinct($, on)
    await say($, `удаляй ${a} D:\\t\\b.txt`)                         // код A на пути B
    await call($, B)
    expect(ran.n).toBe(0)
  })
  test('пачка файлов из одного запроса: общий код, три строки, команда проходит с первого раза', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const cmd = 'Remove-Item D:\\t\\a.txt, D:\\t\\b.txt, D:\\t\\c.txt'
    const r = await call($, cmd)
    const code = codeOf(r)
    const text = JSON.stringify(r)
    for (const f of ['a', 'b', 'c']) expect(text).toContain(`удаляй ${code} D:\\\\t\\\\${f}.txt`)
    await say($, ['a', 'b', 'c'].map(f => `удаляй ${code} D:\\t\\${f}.txt`).join('\n'))
    await call($, cmd)
    expect(ran.n).toBe(1)
  })
  test('пачка: если владелец подтвердил не все файлы, команда не проходит и ждёт остальные с тем же кодом', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const cmd = 'Remove-Item D:\\t\\a.txt, D:\\t\\b.txt'
    const code = codeOf(await call($, cmd))
    await say($, `удаляй ${code} D:\\t\\a.txt`)
    const r = await call($, cmd)
    expect(ran.n).toBe(0)
    expect(codeOf(r)).toBe(code)                                    // осталась одна цель, код тот же
    expect(JSON.stringify(r)).not.toContain(`удаляй ${code} D:\\\\t\\\\a.txt`)   // строка для a уже принята
    expect(JSON.stringify(r)).toContain(`удаляй ${code} D:\\\\t\\\\b.txt`)
    await say($, `удаляй ${code} D:\\t\\b.txt`)
    await call($, cmd)
    expect(ran.n).toBe(1)
  })
  test('ветка тоже держит код между повторами', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    const clock = world(on, ran, asked)
    const cmd = 'git branch -D feature-x'
    const code = codeOf(await call($, cmd))
    await clock.advance(20 * MIN)
    expect(codeOf(await call($, cmd))).toBe(code)
    await say($, `удаляй ветку ${code} feature-x`)
    await call($, cmd)
    expect(ran.n).toBe(1)
  })
  test('защита та же: строка от мода и от фоновой задачи не принимается и через 20 минут', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    const clock = world(on, ran, asked)
    const code = codeOf(await call($, DEL))
    await clock.advance(20 * MIN)
    await say($, `удаляй ${code} D:\\t\\a.txt`, { kind: 'plugin', name: 'other-mod', asUser: true })
    await say($, `удаляй ${code} D:\\t\\a.txt`, { kind: 'task-notification' })
    await call($, DEL)
    expect(ran.n).toBe(0)
  })
})

// 0.4.0: папки рендера render-* в двух temp-кэшах удаляются без кода, когда рендер закончен.
// Мир как world(), но запуск проверки рендера (скрипт с render.done) отвечает причиной why для каждого пути.
function worldRender(on: On, ran: { n: number }, why: string) {
  mock.env(on, { USERPROFILE: 'C:\\Users\\T' })
  mock.store(on)
  mock.clock(on)
  on('process.run', (_$, e) => {
    const s = e.argv[e.argv.length - 1] ?? ''
    const m = /ConvertFrom-Json '(.*)'/.exec(s)
    if (!m) return { value: { exitCode: 0, stdout: '', stderr: '' } }
    const paths = JSON.parse(m[1].replace(/''/g, "'")) as string[]
    const rows = s.includes('render.done')
      ? paths.map(p => ({ path: p, why }))
      : paths.map(p => ({ path: p, kind: 'dir', files: 3, bytes: 4096 }))
    return { value: { exitCode: 0, stdout: JSON.stringify(rows), stderr: '' } }
  })
  on('tool.call', { tool: 'PowerShell' }, () => {
    ran.n++
    return { result: { stdout: 'ok', stderr: '', interrupted: false } }
  })
  on('tool.call', { tool: 'Bash' }, () => {
    ran.n++
    return { result: { stdout: 'ok', stderr: '', interrupted: false } }
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }))
}
const RENDER = 'D:\\Britain\\_cache\\temp\\render-20261030-101500'
const RENDER2 = 'D:\\YouTube\\CrownsAndRuins\\_cache\\temp\\render-20261030-101501'

describe('исключение для папок рендера (0.4.0)', () => {
  test('закончившийся рендер в temp-кэше Британии: без кода', async ($, on) => {
    const ran = { n: 0 }
    worldRender(on, ran, '')
    await $.tool.call({ tool: 'PowerShell', command: `Remove-Item -LiteralPath '${RENDER}' -Recurse -Force` })
    expect(ran.n).toBe(1)
  })
  test('две папки рендера в обоих кэшах и rm -rf в Bash: без кода', async ($, on) => {
    const ran = { n: 0 }
    worldRender(on, ran, '')
    await $.tool.call({ tool: 'PowerShell', command: `Remove-Item -LiteralPath '${RENDER}' -Recurse -Force; rd /s /q "${RENDER2}"` })
    await $.tool.call({ tool: 'Bash', command: 'rm -rf /d/Britain/_cache/temp/render-20261030-101500' } as never)
    expect(ran.n).toBe(2)
  })
  test('рендер не закончен: отказ с кодом и причиной', async ($, on) => {
    const ran = { n: 0 }
    worldRender(on, ran, 'нет render.done: рендер не закончен')
    const r = await $.tool.call({ tool: 'PowerShell', command: `Remove-Item -LiteralPath '${RENDER}' -Recurse -Force` })
    expect(ran.n).toBe(0)
    expect(codeOf(r)).toMatch(/^\d{4}$/)
    expect(JSON.stringify(r)).toContain('рендер не закончен')
  })
  test('render-* в другой папке, сама temp, кривое имя, путь с .. и относительный: код', async ($, on) => {
    const ran = { n: 0 }
    worldRender(on, ran, '')
    for (const p of ['D:\\claude-mods\\_test\\delete-repo\\render-20261030-101500', 'D:\\Britain\\_cache\\temp', 'D:\\Britain\\_cache\\npm',
      'D:\\Britain\\_cache\\temp\\render-2026103-101500', 'D:\\Britain\\_cache\\temp\\render-20261030-101500\\..\\..\\npm',
      'D:\\Britain\\_cache\\temp\\render-20261030-101500\\sub', 'render-20261030-101500']) {
      const r = await $.tool.call({ tool: 'PowerShell', command: `Remove-Item -LiteralPath '${p}' -Recurse -Force` })
      expect(codeOf(r)).toMatch(/^\d{4}$/)
    }
    expect(ran.n).toBe(0)
  })
  test('папка рендера вместе с другим путём в одной команде: код на всё', async ($, on) => {
    const ran = { n: 0 }
    worldRender(on, ran, '')
    const r = await $.tool.call({ tool: 'PowerShell', command: `Remove-Item -LiteralPath '${RENDER}' -Recurse; Remove-Item D:\\t\\a.txt` })
    expect(ran.n).toBe(0)
    expect(JSON.stringify(r)).toContain('render-20261030-101500')
  })
  test('маска в папке рендера и git rm: как раньше', async ($, on) => {
    const ran = { n: 0 }
    worldRender(on, ran, '')
    await $.tool.call({ tool: 'PowerShell', command: `Remove-Item '${RENDER}\\*' -Recurse` })
    await $.tool.call({ tool: 'PowerShell', command: `git rm -r '${RENDER}'` })
    expect(ran.n).toBe(0)
  })
})

// 0.4.2: папка D:\temp\om-render-<ГГГГММДД-ЧЧММСС> рендера huashu-motion, те же условия «рендер закончен».
const OM = 'D:\\temp\\om-render-20261030-112128'

describe('исключение для папок рендера huashu-motion (0.4.2)', () => {
  test('закончившийся рендер в D:\\temp, регистр букв и rm -rf в Bash: без кода', async ($, on) => {
    const ran = { n: 0 }
    worldRender(on, ran, '')
    await $.tool.call({ tool: 'PowerShell', command: `Remove-Item -LiteralPath '${OM}' -Recurse -Force` })
    await $.tool.call({ tool: 'PowerShell', command: `Remove-Item -LiteralPath 'd:\\TEMP\\OM-RENDER-20261030-112128' -Recurse -Force` })
    await $.tool.call({ tool: 'Bash', command: 'rm -rf /d/temp/om-render-20261030-112128' } as never)
    expect(ran.n).toBe(3)
  })
  test('рендер не закончен: отказ с кодом и причиной', async ($, on) => {
    const ran = { n: 0 }
    worldRender(on, ran, 'нет render.done: рендер не закончен')
    const r = await $.tool.call({ tool: 'PowerShell', command: `Remove-Item -LiteralPath '${OM}' -Recurse -Force` })
    expect(ran.n).toBe(0)
    expect(codeOf(r)).toMatch(/^\d{4}$/)
    expect(JSON.stringify(r)).toContain('рендер не закончен')
  })
  test('папку держит Chrome: отказ с кодом и причиной', async ($, on) => {
    const ran = { n: 0 }
    worldRender(on, ran, 'папкой пользуется chrome.exe (4242)')
    const r = await $.tool.call({ tool: 'PowerShell', command: `Remove-Item -LiteralPath '${OM}' -Recurse -Force` })
    expect(ran.n).toBe(0)
    expect(codeOf(r)).toMatch(/^\d{4}$/)
    expect(JSON.stringify(r)).toContain('chrome.exe (4242)')
  })
  test('чужое имя, другое место, хвост в имени, профиль Chrome, сама temp, .. и относительный путь: код', async ($, on) => {
    const ran = { n: 0 }
    worldRender(on, ran, '')
    for (const p of ['D:\\temp\\om-render-20261030-112128-w3', 'D:\\temp\\render-20261030-112128', 'D:\\temp\\om-chrome-0oXo90',
      'D:\\temp\\scoped_dir13660_1276876023', 'D:\\temp', 'D:\\Temp\\claude\\om-render-20261030-112128', 'C:\\temp\\om-render-20261030-112128',
      'D:\\Britain\\_cache\\temp\\om-render-20261030-112128', 'D:\\temp\\om-render-2026103-112128', 'D:\\temp\\om-render-20261030-112128\\sub',
      'D:\\temp\\om-render-20261030-112128\\..\\claude', 'om-render-20261030-112128']) {
      const r = await $.tool.call({ tool: 'PowerShell', command: `Remove-Item -LiteralPath '${p}' -Recurse -Force` })
      expect(codeOf(r)).toMatch(/^\d{4}$/)
    }
    expect(ran.n).toBe(0)
  })
  test('папка om-render вместе с другим путём, маска внутри и git rm: код', async ($, on) => {
    const ran = { n: 0 }
    worldRender(on, ran, '')
    const r = await $.tool.call({ tool: 'PowerShell', command: `Remove-Item -LiteralPath '${OM}' -Recurse; Remove-Item D:\\t\\a.txt` })
    expect(JSON.stringify(r)).toContain('om-render-20261030-112128')
    await $.tool.call({ tool: 'PowerShell', command: `Remove-Item '${OM}\\*' -Recurse` })
    await $.tool.call({ tool: 'PowerShell', command: `git rm -r '${OM}'` })
    expect(ran.n).toBe(0)
  })
})