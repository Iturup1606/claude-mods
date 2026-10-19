// Тесты backup-guard: список важных файлов и цели записи из команд. Без диска.
import { describe, expect, test } from 'claude-code/testing'
import { isImportant, writeTargets } from '../hooks/register'

describe('важные файлы', () => {
  test('важные', () => {
    for (const p of [
      'C:\\Users\\User\\.claude\\settings.json',
      'D:\\proj\\.claude\\settings.local.json',
      'D:\\MyProject\\web-research\\CLAUDE.md',
      'C:\\Users\\User\\.agents\\AGENTS.md',
      'C:\\Users\\User\\.claude\\skills\\site-motion\\SKILL.md',
      'C:\\Users\\User\\.claude\\skills\\site-check\\scripts\\check.mjs',
      'D:\\claude-mods\\_test\\backup-repo\\.claude\\skills\\demo\\SKILL.md',
      'D:\\MyProject\\agent-rules\\golden-rules.md',
      'D:\\Tools\\SKILLS-MAP-design.md',
      'D:\\Claude-Notes\\decisions\\decisions.md',
      'D:\\MyProject\\design-library\\stop-list.md',
    ]) expect(isImportant(p)).toBe(true)
  })
  test('неважные', () => {
    for (const p of [
      'D:\\claude-mods\\_test\\backup-repo\\notes.txt',
      'D:\\MyProject\\agent-rules\\skills-mirror\\site-motion\\SKILL.md'.replace('SKILL.md', 'x.md'),
      'D:\\MyProject\\agent-rules\\global-mirror\\tools-SKILLS-MAP.md',
      'D:\\MyProject\\web-research\\projects\\a\\index.html',
      'D:\\Claude-Notes\\reports\\2026-10-11_x.md',
      'C:\\Users\\User\\.claude\\settings.backup.json',
    ]) expect(isImportant(p)).toBe(false)
  })
})

describe('цели записи', () => {
  const paths = (cmd: string, shell: 'PowerShell' | 'Bash' = 'PowerShell') => writeTargets(cmd, shell).map(x => x.path)
  test('PowerShell', () => {
    expect(paths("Set-Content -Path 'D:\\t\\a.md' -Value 'x' -Encoding UTF8")).toEqual(['D:\\t\\a.md'])
    expect(paths('Add-Content D:\\t\\a.md "y"')).toEqual(['D:\\t\\a.md'])
    expect(paths('"x" | Out-File -FilePath D:\\t\\a.md')).toEqual(['D:\\t\\a.md'])
    expect(paths('Copy-Item D:\\src.md D:\\t\\a.md -Force')).toEqual(['D:\\t\\a.md'])
    expect(paths('Move-Item -Path D:\\s.md -Destination D:\\t\\a.md')).toEqual(['D:\\t\\a.md'])
    expect(paths("[IO.File]::WriteAllText('D:\\t\\a.md', 'x')")).toEqual(['D:\\t\\a.md'])
    expect(paths('Get-Content x > D:\\t\\a.md')).toEqual(['D:\\t\\a.md'])
    expect(paths('git status 2>&1 >$null')).toEqual([])
  })
  test('cd задаёт папку', () => {
    expect(writeTargets('Set-Location D:\\t; Set-Content a.md x', 'PowerShell')).toEqual([{ path: 'a.md', dir: 'D:\\t' }])
  })
  test('Bash', () => {
    expect(paths('echo x > /d/t/a.md', 'Bash')).toEqual(['/d/t/a.md'])
    expect(paths('cp /d/s.md /d/t/a.md', 'Bash')).toEqual(['/d/t/a.md'])
    expect(paths("sed -i 's/a/b/' /d/t/a.md", 'Bash')).toEqual(['/d/t/a.md'])
  })
  test('без записи и с невидимой целью', () => {
    expect(paths('Get-ChildItem D:\\t')).toEqual([])
    expect(paths('Set-Content $f "x"')).toEqual([])
    expect(paths('git commit -m "a > b"')).toEqual([])
  })
})
