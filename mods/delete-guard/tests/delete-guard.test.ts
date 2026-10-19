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
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify([{ path: 'D:\\t\\a.txt', kind: 'file', files: 1, bytes: 2048 }]), stderr: '' } }))
  on('tool.call', { tool: 'AskUserQuestion' }, ($, e) => {
    asked.n++
    return { result: { questions: e.questions, answers: { [e.questions[0].question]: 'Удалить' } } }
  })
  on('tool.call', { tool: 'PowerShell' }, () => {
    ran.n++
    return { result: { stdout: 'ok', stderr: '', interrupted: false } }
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }))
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
  test('старый код (из прошлого отказа): отказ', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0 }
    world(on, ran, asked)
    const old = codeOf(await $.tool.call({ tool: 'PowerShell', command: DEL }))
    let fresh = old
    while (fresh === old) fresh = codeOf(await $.tool.call({ tool: 'PowerShell', command: DEL }))
    await say($, `удаляй ${old} D:\\t\\a.txt`)
    await $.tool.call({ tool: 'PowerShell', command: DEL })
    expect(ran.n).toBe(0)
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
