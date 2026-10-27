// Запуск: claude plugin test D:\claude-mods\mods\c-drive-guard
import { test, expect, describe, mock } from 'claude-code/testing'
import type { On } from 'claude-code'
import { reasons, fileReasons } from '../hooks/register.ts'

// Мир под плагином: хранилище, журнал ($.process.run), «инструмент» PowerShell и низ для сообщений из чата.
function world(on: On, ran: { n: number }) {
  mock.store(on)
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('tool.call', { tool: 'PowerShell' }, () => {
    ran.n++
    return { result: { stdout: 'ok', stderr: '', interrupted: false } }
  })
  on('prompt.submit', (_$: any, e: any) => ({ text: e.text }))
}
const codeOf = (r: unknown) => /разрешаю C (\d{4})/.exec(JSON.stringify(r))?.[1] ?? ''

describe('команды, которые пишут на C:, останавливаются', () => {
  const bad = [
    "Get-Date | Out-File C:\\Users\\User\\log.txt",
    "echo hi > C:\\temp\\a.txt",
    "New-Item -ItemType Directory -Force C:\\Tools\\x",
    "mkdir C:/work/new",
    "Copy-Item D:\\a.mp4 C:\\Users\\User\\Desktop\\a.mp4",
    "robocopy D:\\Cache C:\\Users\\User\\AppData\\Local\\pip /E",
    "Invoke-WebRequest https://example.com/f.zip -OutFile C:\\Users\\User\\Downloads\\f.zip",
    "curl.exe -L -o C:\\Users\\User\\Downloads\\x.bin https://example.com/x.bin",
    "git clone https://github.com/a/b C:\\src\\b",
    "Expand-Archive D:\\a.zip -DestinationPath $env:LOCALAPPDATA\\tool",
    "ffmpeg -i D:\\in.mp4 C:\\out.mp4",
    "npm install -g some-cli",
    "npm i -g @scope/tool",
    "winget install Gyan.FFmpeg",
    "py -3.12 -m pip install torch",
    "pip install whisperx",
    "npx remotion render src/index.ts Main out/video.mp4",
    "npx hyperframes@0.8.202 render index.html",
    "node D:\\YouTube\\CrownsAndRuins\\02-ninth-legion\\inserts\\render.mjs scene-07",
    "cd D:\\YouTube\\x\\inserts; node render.mjs",
    "New-Item -ItemType Junction -Path C:\\Users\\User\\AppData\\Local\\ms-playwright -Target D:\\ClaudeData\\pw-browsers",
    "Set-Content -Path %USERPROFILE%\\x.txt -Value 1",
  ]
  for (const cmd of bad) {
    test('стоп: ' + cmd.slice(0, 60), () => {
      expect(reasons(cmd).length).toBeGreaterThan(0)
    })
  }
})

describe('чтение C:, запись на D: и служебные папки агентов проходят', () => {
  const ok = [
    "Get-ChildItem C:\\Users\\User\\AppData\\Local\\Temp -Directory",
    "Test-Path C:\\Users\\User\\.codex",
    "robocopy C:\\Users\\User\\AppData\\Local\\pip D:\\Cache\\pip /E /COPY:DAT",
    "Copy-Item C:\\Users\\User\\.claude\\skills\\x\\SKILL.md D:\\MyProject\\claude-backups\\auto\\x.md",
    "Get-Content C:\\Users\\User\\.claude\\settings.json -Raw",
    "echo hi > D:\\Temp\\claude\\a.txt",
    "py -3.12 -I D:\\Videos\\tests\\tools\\globe\\render.py D:\\Videos\\out.mp4 8 30",
    "Get-Date | Out-File C:\\Users\\User\\AppData\\Local\\Temp\\claude\\x\\note.txt",
    "Set-Content -Path C:\\Users\\User\\.claude\\settings.json -Value 1",
    "$env:TEMP='D:\\Temp\\claude'; $env:TMP='D:\\Temp\\claude'; npx remotion render src/index.ts Main out/video.mp4",
    "$env:TEMP='D:\\Temp\\claude'; $env:TMP='D:\\Temp\\claude'; node D:\\YouTube\\x\\inserts\\render.mjs",
    "py -3.12 -I D:\\Videos\\tests\\tools\\map1914\\render.py D:\\Videos\\out.mp4",
    "D:\\venvs\\wx\\Scripts\\python.exe -m pip install whisperx",
    "pip install --target D:\\Tools\\pylib requests",
    "npm install",
    "git status",
    "ffmpeg -i C:\\Users\\User\\Downloads\\a.mp4 D:\\Videos\\a.mp4",
    "Get-Process | Out-Null",
    "Write-Output 1 > $null",
  ]
  for (const cmd of ok) {
    test('пропуск: ' + cmd.slice(0, 60), () => {
      expect(reasons(cmd)).toEqual([])
    })
  }
})

describe('инструменты Write и Edit', () => {
  test('файл на C: останавливается', () => {
    expect(fileReasons('C:\\Users\\User\\Desktop\\x.md').length).toBe(1)
  })
  test('файлы на D: и в ~\\.claude проходят', () => {
    expect(fileReasons('D:\\Cache\\TASKS.md')).toEqual([])
    expect(fileReasons('C:\\Users\\User\\.claude\\skills\\montage-rules\\SKILL.md')).toEqual([])
    expect(fileReasons('C:\\Users\\User\\AppData\\Local\\Temp\\claude\\d------------\\x\\scratchpad\\a.py')).toEqual([])
  })
})

describe('подтверждение в чате', () => {
  test('запись на D: проходит без отказа', async ($, on) => {
    const ran = { n: 0 }
    world(on, ran)
    await $.tool.call({ tool: 'PowerShell', command: 'Get-Date | Out-File D:\\Temp\\claude\\x.txt' } as any)
    expect(ran.n).toBe(1)
  })

  test('без строки команда останавливается, со строкой «разрешаю C <код>» проходит один раз', async ($, on) => {
    const ran = { n: 0 }
    world(on, ran)
    const cmd = "Get-Date | Out-File C:\\Users\\User\\note.txt"
    const r1 = await $.tool.call({ tool: 'PowerShell', command: cmd } as any)
    const code = codeOf(r1)
    expect(code).toMatch(/^\d{4}$/)
    expect(ran.n).toBe(0)
    await $.prompt.submit({ text: `разрешаю C ${code}`, wait: false, origin: { kind: 'composer' } } as any)
    await $.tool.call({ tool: 'PowerShell', command: cmd } as any)
    expect(ran.n).toBe(1)
    const r3 = await $.tool.call({ tool: 'PowerShell', command: cmd } as any)
    expect(codeOf(r3)).toMatch(/^\d{4}$/)
    expect(ran.n).toBe(1)
  })

  test('MCP download_image: путь на C: останавливается, на D: проходит', async ($, on) => {
    let saved = 0
    mock.store(on)
    on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
    on('tool.call', { tool: 'mcp__archival-imagery__download_image' } as any, () => { saved++; return { result: { savedTo: 'x' } } })
    const r1 = await $.tool.call({ tool: 'mcp__archival-imagery__download_image', url: 'https://x/a.jpg', savePath: 'C:/Users/User/Pictures/a.jpg' } as any)
    expect(codeOf(r1)).toMatch(/^\d{4}$/)
    expect(saved).toBe(0)
    await $.tool.call({ tool: 'mcp__archival-imagery__download_image', url: 'https://x/a.jpg', savePath: 'D:\\Videos\\a.jpg' } as any)
    expect(saved).toBe(1)
  })

  test('строка не от человека и чужой код не принимаются', async ($, on) => {
    const ran = { n: 0 }
    world(on, ran)
    const cmd = "mkdir C:\\x"
    const code = codeOf(await $.tool.call({ tool: 'PowerShell', command: cmd } as any))
    await $.prompt.submit({ text: `разрешаю C ${code}`, wait: false, origin: { kind: 'plugin', name: 'x' } } as any)
    await $.prompt.submit({ text: `разрешаю C ${code === '0000' ? '0001' : '0000'}`, wait: false, origin: { kind: 'composer' } } as any)
    await $.tool.call({ tool: 'PowerShell', command: cmd } as any)
    expect(ran.n).toBe(0)
  })
})
