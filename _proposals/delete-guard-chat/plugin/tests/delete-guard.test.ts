// Тесты delete-guard: разбор команд и решение по ответу в диалоге. Диск не трогается:
// подсчёт файлов ($.process.run) и переменные окружения подменены, «инструмент» PowerShell — хук теста.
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

// Мир под плагином: подсчёт файлов, переменные, ответ в диалоге и сам «инструмент».
// minAskMs: порог «ответил человек». '0' — заглушка отвечает мгновенно и считается человеком; undefined — порог по умолчанию.
function world(on: On, answer: string | null, ran: { n: number }, asked: { n: number; q: string; labels?: string[] }, minAskMs: string | undefined = '0') {
  mock.env(on, minAskMs === undefined ? { USERPROFILE: 'C:\\Users\\T' } : { USERPROFILE: 'C:\\Users\\T', GUARD_MIN_ASK_MS: minAskMs })
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify([{ path: 'D:\\t\\a.txt', kind: 'file', files: 1, bytes: 2048 }]), stderr: '' } }))
  on('tool.call', { tool: 'AskUserQuestion' }, ($, e) => {
    asked.n++
    asked.q = e.questions[0].question
    asked.labels = e.questions[0].options.map((o: { label: string }) => o.label)
    if (answer === null) return { deny: 'нет панели' }
    return { result: { questions: e.questions, answers: { [e.questions[0].question]: answer } } }
  })
  on('tool.call', { tool: 'PowerShell' }, () => {
    ran.n++
    return { result: { stdout: 'ok', stderr: '', interrupted: false } }
  })
}

describe('решение по диалогу', () => {
  test('Get-ChildItem проходит без вопроса', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0, q: '' }
    world(on, 'Удалить', ran, asked)
    await $.tool.call({ tool: 'PowerShell', command: 'Get-ChildItem D:\\t' })
    expect(asked.n).toBe(0)
    expect(ran.n).toBe(1)
  })
  test('«Отмена»: команда не выполняется, в вопросе список', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0, q: '' }
    world(on, 'Отмена', ran, asked)
    const r = await $.tool.call({ tool: 'PowerShell', command: 'Remove-Item D:\\t\\a.txt' })
    expect(asked.n).toBe(1)
    expect(asked.q).toContain('D:\\t\\a.txt')
    expect(asked.q).toContain('2 КБ')
    expect(ran.n).toBe(0)
    expect(JSON.stringify(r)).toContain('удаление отменено')
  })
  test('«Удалить»: команда выполняется', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0, q: '' }
    world(on, 'Удалить', ran, asked)
    await $.tool.call({ tool: 'PowerShell', command: 'Remove-Item D:\\t\\a.txt' })
    expect(asked.n).toBe(1)
    expect(ran.n).toBe(1)
  })
  test('«Отмена» первой кнопкой', async ($, on) => {
    const ran = { n: 0 }, asked: { n: number; q: string; labels?: string[] } = { n: 0, q: '' }
    world(on, 'Отмена', ran, asked)
    await $.tool.call({ tool: 'PowerShell', command: 'Remove-Item D:\\t\\a.txt' })
    expect(asked.labels?.[0]).toBe('Отмена')
  })
  for (const a of ['да', 'Да', '']) {
    test(`ответ ${JSON.stringify(a)} (текст из «Other» или пустой): отказ`, async ($, on) => {
      const ran = { n: 0 }, asked = { n: 0, q: '' }
      world(on, a, ran, asked)
      await $.tool.call({ tool: 'PowerShell', command: 'Remove-Item D:\\t\\a.txt' })
      expect(ran.n).toBe(0)
    })
  }
  test('мгновенный ответ «Удалить» без человека: блок', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0, q: '' }
    world(on, 'Удалить', ran, asked, '3000')
    const r = await $.tool.call({ tool: 'PowerShell', command: 'Remove-Item D:\\t\\a.txt' })
    expect(asked.n).toBe(1)
    expect(ran.n).toBe(0)
    expect(JSON.stringify(r)).toContain('так быстро человек не отвечает')
  })
  test('спросить некого: блок', async ($, on) => {
    const ran = { n: 0 }, asked = { n: 0, q: '' }
    world(on, null, ran, asked)
    const r = await $.tool.call({ tool: 'PowerShell', command: 'Remove-Item D:\\t\\a.txt' })
    expect(ran.n).toBe(0)
    expect(JSON.stringify(r)).toContain('спросить здесь некого')
  })
})
