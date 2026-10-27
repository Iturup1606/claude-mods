// c-drive-guard: на диск C: ничего не пишем (правило владельца, 2026-10-27).
// Перед Write, Edit, NotebookEdit с путём на C: и перед командой PowerShell или Bash, которая пишет или скачивает
// на C:, отклоняет её и пишет причину и строку «разрешаю C <код>», которую владелец сам пишет в чат. Строка
// пропускает ровно эту команду один раз и живёт CONFIRM_TTL_MS. Исключения: служебные папки агентов (~\.claude,
// ~\.agents, ~\.claude.json) и рабочая временная папка Claude Code (AppData\Local\Temp\claude).
// Что считается записью на C: (разбор по тексту команды, без запуска):
//   - путь на C: (или %USERPROFILE%, $env:LOCALAPPDATA, ~\ и подобные) в части команды с глаголом записи
//     (Out-File, Set-Content, New-Item, mkdir, Expand-Archive, git clone, tar -x, 7z x, ffmpeg и другие) или после > и >>;
//   - копирование и перенос (Copy-Item, Move-Item, robocopy, xcopy, copy, move, cp, mv) с назначением на C:;
//     источник на C: не мешает: перенос с C: на D: разрешён;
//   - скачивание с -o, --output, -OutFile в путь на C:;
//   - установки, которые по умолчанию пишут на C:: npm/pnpm/yarn глобально, winget, choco, scoop, pip install
//     в Python на C: (без --target или --prefix на D: и не из venv на D:), pipx;
//   - рендер Remotion и HyperFrames без TEMP на D: в той же команде: Chrome оставляет профили в TEMP на C:
//     (694 папки puppeteer_dev_chrome_profile за 26-27.10.2026).
// Журнал: D:\claude-mods\_logs\c-drive-guard.log.

import type { EngineInterface, Register } from 'claude-code'

const MOD = 'c-drive-guard'
const CONFIRM_TTL_MS = 10 * 60 * 1000
const HUMAN_ORIGINS = new Set(['composer', 'bridge', 'sdk'])
const CONFIRM_LINE = /^\s*разрешаю\s+[CcСс]\s+(\d{4})\s*$/gimu

const ALLOW = [
  'c:\\users\\user\\.claude\\',
  'c:\\users\\user\\.claude.json',
  'c:\\users\\user\\.agents\\',
  'c:\\users\\user\\appdata\\local\\temp\\claude\\',
]

// Переменные, которые раскрываются в путь на C: (профиль пользователя на C:).
const C_VARS = /(%(userprofile|localappdata|appdata|temp|tmp|homepath|programfiles|programdata|windir|systemroot)%|\$env:(userprofile|localappdata|appdata|temp|tmp|homepath|programfiles|programdata|windir|systemroot)\b|\$home\b|(^|[\s'"=(])~[\\/])/i
const C_PATH = /(?<![a-z0-9_])[cс]:(?:[\\/][^\s'"`;|<>,)]*)?/gi

const WRITE_CMDS = new Set([
  'out-file', 'set-content', 'add-content', 'sc', 'ac', 'new-item', 'ni', 'mkdir', 'md', 'export-csv', 'export-clixml',
  'tee-object', 'tee', 'expand-archive', 'compress-archive', 'start-bitstransfer', 'touch', 'mklink', 'ln',
  'rename-item', 'ren', 'set-itemproperty',
])
const COPY_CMDS = new Set(['copy-item', 'cpi', 'copy', 'cp', 'move-item', 'mi', 'move', 'mv', 'robocopy', 'xcopy'])
const DOWNLOAD_CMDS = new Set(['invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm', 'curl', 'wget'])
const OUT_FLAGS = new Set(['-o', '--output', '-outfile', '--output-document', '-destination', '-destinationpath'])
// Свой скрипт рендера через API Remotion (node ...\render.mjs, @remotion/renderer) тоже оставляет профиль Chrome в TEMP:
// 02-ninth-legion\inserts\render.mjs, порт 3927, 16 профилей на C: за 27-28.10.2026.
const RENDER = /(remotion\s+render|npx\s+(-y\s+)?remotion\b|@remotion\/(cli|renderer)|hyperframes(@[\w.]+)?\s+render|\bnode(\.exe)?['"]?\s+(\S*[\\/])?render\.(mjs|cjs|js|ts)\b)/i
const TEMP_ON_D = /(\$env:(temp|tmp)\s*=\s*['"]?[d-z]:|\b(set\s+)?(temp|tmp)=['"]?[d-z]:)/i

type Seg = { text: string; tokens: string[] }

function segments(command: string): string[] {
  const out: string[] = []
  let cur = '', q = ''
  const push = () => { if (cur.trim()) out.push(cur.trim()); cur = '' }
  for (let i = 0; i < command.length; i++) {
    const c = command[i], two = command.slice(i, i + 2)
    if (q) { cur += c; if (c === q) q = ''; continue }
    if (c === '"' || c === "'") { q = c; cur += c; continue }
    if (two === '&&' || two === '||') { push(); i++; continue }
    if (c === ';' || c === '\n' || c === '\r' || c === '|') { push(); continue }
    cur += c
  }
  push()
  return out
}

function tokens(text: string): string[] {
  const out: string[] = []
  let v = '', q = '', has = false
  for (const c of text) {
    if (q) { if (c === q) { q = ''; continue } v += c; continue }
    if (c === '"' || c === "'") { q = c; has = true; continue }
    if (/\s/.test(c)) { if (has) out.push(v); v = ''; has = false; continue }
    v += c; has = true
  }
  if (has) out.push(v)
  return out
}

function baseName(word: string): string {
  const b = word.toLowerCase().replace(/^.*[\\/]/, '')
  return b.endsWith('.exe') ? b.slice(0, -4) : b
}

function norm(p: string): string {
  return p.replace(/\//g, '\\').replace(/^[сС]:/, 'c:').toLowerCase()
}

// Путь на C: вне исключений (или переменная, которая раскрывается в C:).
export function onC(word: string): boolean {
  if (C_VARS.test(word)) return !ALLOW.some(a => norm(word).includes(a.slice(3)))
  const m = word.match(C_PATH)
  if (!m) return false
  return m.some(p => {
    const n = norm(p)
    return !ALLOW.some(a => n === a.replace(/\\$/, '') || n.startsWith(a))
  })
}

function firstCmd(t: string[]): { name: string; args: string[] } {
  let i = 0
  while (i < t.length && (t[i] === '&' || t[i] === '.')) i++
  // cmd /c ... : смотрим то, что после /c
  if (baseName(t[i] ?? '') === 'cmd') {
    const k = t.findIndex(x => /^\/[ck]$/i.test(x))
    if (k > 0) i = k + 1
  }
  return { name: baseName(t[i] ?? ''), args: t.slice(i + 1) }
}

function pythonOnD(t: string[]): boolean {
  return /^[d-z]:[\\/]/i.test(t[0] ?? '')
}

// Причины, по которым часть команды пишет на C:. Пусто: записи на C: нет.
export function reasons(command: string): string[] {
  const out: string[] = []
  const whole = command
  if (RENDER.test(whole) && !TEMP_ON_D.test(whole)) {
    out.push('рендер Remotion или HyperFrames без TEMP на D: в этой команде: Chrome оставит профили в TEMP на C: (добавь в начало $env:TEMP=\'D:\\Temp\\claude\'; $env:TMP=\'D:\\Temp\\claude\';)')
  }
  for (const text of segments(command)) {
    const t = tokens(text)
    if (!t.length) continue
    const { name, args } = firstCmd(t)
    const lowerArgs = args.map(a => a.toLowerCase())
    // > и >> в путь на C:
    const redir = text.match(/(?:^|[^0-9])\d?>>?\s*(['"]?)([^'"\s]+)\1/g) ?? []
    for (const r of redir) {
      const target = r.replace(/^[^>]*>>?\s*/, '').replace(/^['"]|['"]$/g, '')
      if (onC(target) && !/^(nul|\$null)$/i.test(target)) out.push(`вывод в файл на C:: ${target}`)
    }
    if (WRITE_CMDS.has(name) && args.some(onC)) out.push(`${name} пишет в путь на C:: ${args.filter(onC).join(' ')}`)
    if (COPY_CMDS.has(name)) {
      const k = lowerArgs.findIndex(a => a === '-destination')
      const plain = args.filter(a => !a.startsWith('-') && !/^\/[a-z:]+/i.test(a))
      const dest = k >= 0 ? args[k + 1] : plain.length >= 2 ? plain[name === 'robocopy' ? 1 : plain.length - 1] : undefined
      if (dest && onC(dest)) out.push(`${name}: назначение на C:: ${dest}`)
    }
    if (DOWNLOAD_CMDS.has(name)) {
      for (let i = 0; i < args.length; i++) {
        if (OUT_FLAGS.has(lowerArgs[i]) && args[i + 1] && onC(args[i + 1])) out.push(`${name} скачивает в C:: ${args[i + 1]}`)
      }
    }
    if (name === 'git' && lowerArgs[0] === 'clone' && args.slice(1).some(onC)) out.push('git clone в папку на C:')
    if ((name === 'tar' && lowerArgs.some(a => /^-[a-z]*x/.test(a))) || name === '7z') {
      if (args.some(a => onC(a.replace(/^-o/i, '')))) out.push(`${name}: распаковка на C:`)
    }
    if (name === 'ffmpeg' && args.length && onC(args[args.length - 1])) out.push('ffmpeg: выходной файл на C:')
    // установки, которые по умолчанию пишут на C:
    if (['npm', 'pnpm'].includes(name) && /\b(install|i|add|update|up)\b/.test(lowerArgs.join(' ')) && lowerArgs.some(a => a === '-g' || a === '--global')) {
      if (!/--prefix[= ]+['"]?[d-z]:/i.test(text)) out.push(`${name} ставит пакет глобально в AppData на C:`)
    }
    if (name === 'yarn' && lowerArgs[0] === 'global') out.push('yarn global ставит пакет на C:')
    if (name === 'winget' && /^(install|upgrade|import)$/.test(lowerArgs[0] ?? '') && !/--location\s+['"]?[d-z]:/i.test(text)) out.push('winget ставит программу на C: (нужен --location D:\\...)')
    if (['choco', 'scoop'].includes(name) && /^(install|upgrade|update)$/.test(lowerArgs[0] ?? '')) out.push(`${name} ставит программу на C:`)
    if (name === 'pipx' && /^(install|upgrade)$/.test(lowerArgs[0] ?? '')) out.push('pipx ставит в профиль на C:')
    const pip = name === 'pip' || name === 'pip3' || (['py', 'python', 'python3'].includes(name) && lowerArgs.includes('pip'))
    if (pip && lowerArgs.includes('install') && !/--(target|prefix|root)[= ]+['"]?[d-z]:/i.test(text) && !pythonOnD(t)) {
      out.push('pip install в Python на C: (нужен venv на D: или --target D:\\...)')
    }
  }
  return [...new Set(out)]
}

type Pending = { code: string; key: string; at: number }

function newCode(): string {
  return String(Math.floor(Math.random() * 10000)).padStart(4, '0')
}

async function sessionKey($: EngineInterface, name: string): Promise<string> {
  let id = 'без-id'
  try { id = await $.session.id() } catch { /* в тестах без подмены id нет */ }
  return `${name}:${id}`
}

async function sget($: EngineInterface, name: string): Promise<unknown> {
  return $.store.get(await sessionKey($, name))
}

async function sput($: EngineInterface, name: string, value: unknown): Promise<void> {
  const key = await sessionKey($, name)
  if (value === null) await $.store.delete(key)
  else await $.store.set(key, value)
}

async function guardLog($: EngineInterface, line: string) {
  const text = `${new Date().toISOString()} ${line}\r\n`
  const ps = "[Console]::InputEncoding = [Text.Encoding]::UTF8; New-Item -ItemType Directory -Force -Path 'D:\\claude-mods\\_logs' | Out-Null; " +
    `[Console]::In.ReadToEnd() | Add-Content -LiteralPath 'D:\\claude-mods\\_logs\\${MOD}.log' -Encoding UTF8 -NoNewline`
  try { await $.process.run(['powershell.exe', '-NoProfile', '-Command', ps], { stdin: text, timeoutMs: 15000 }) } catch { /* журнал не обязателен */ }
}

function keyOf(what: string): string {
  return what.replace(/\s+/g, ' ').trim().toLowerCase()
}

async function gate($: EngineInterface, what: string, why: string[], label: string): Promise<{ deny: string } | null> {
  if (!why.length) return null
  const key = keyOf(what)
  const ok = await sget($, 'confirmed') as { key: string; at: number } | null
  if (ok && ok.key === key && Date.now() - ok.at < CONFIRM_TTL_MS) {
    await sput($, 'confirmed', null)
    await guardLog($, `${label}: подтверждено в чате, пропускаю; ${what.slice(0, 200)}`)
    return null
  }
  const code = newCode()
  await sput($, 'pending', { code, key, at: Date.now() } satisfies Pending)
  await guardLog($, `${label}: отказ, код ${code}; ${why.join(' | ')}; ${what.slice(0, 200)}`)
  $.ui.status(`c-drive-guard: запись на C: ждёт подтверждения, код ${code}`)
  return {
    deny: `c-drive-guard: на диск C: ничего не пишем, команда остановлена.\n${why.map(w => '- ' + w).join('\n')}\n` +
      `Перепиши на D: (пути, кэши, TEMP для рендера). Если запись на C: действительно нужна, владелец сам пишет в чат строку:\nразрешаю C ${code}\n` +
      `(пропускает ровно эту команду один раз, ${CONFIRM_TTL_MS / 60000} мин)`,
  }
}

async function acceptLines($: EngineInterface, text: string, kind: string): Promise<void> {
  const lines = [...text.matchAll(CONFIRM_LINE)]
  if (!lines.length) return
  const p = await sget($, 'pending') as Pending | null
  for (const m of lines) {
    const why = !HUMAN_ORIGINS.has(kind) ? 'не человек' : !p || Date.now() - p.at >= CONFIRM_TTL_MS ? 'нет ожидающего отказа' : m[1] !== p.code ? `код ${m[1]} не тот` : ''
    if (why || !p) { await guardLog($, `чат (origin ${kind}): не принято ${m[1]} (${why})`); continue }
    await sput($, 'confirmed', { key: p.key, at: Date.now() })
    await sput($, 'pending', null)
    await guardLog($, `чат (origin ${kind}): принято ${m[1]}`)
  }
}

export function fileReasons(path: string | undefined): string[] {
  return path && onC(path) ? [`запись файла на C:: ${path}`] : []
}

export const register: Register = on => {
  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => (await gate($, e.command, reasons(e.command), 'PowerShell')) ?? next(e))
    .catch(($, e, next) => next.called ? next(e) : { deny: 'c-drive-guard: проверка упала, команду не пропускаю' })
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => (await gate($, e.command, reasons(e.command), 'Bash')) ?? next(e))
    .catch(($, e, next) => next.called ? next(e) : { deny: 'c-drive-guard: проверка упала, команду не пропускаю' })
  for (const tool of ['Write', 'Edit', 'NotebookEdit'] as const) {
    on('tool.call', { tool }, async ($, e: any, next) => {
      const path = e.file_path ?? e.notebook_path
      return (await gate($, `${tool} ${path}`, fileReasons(path), tool)) ?? next(e)
    }).catch(($, e, next) => next.called ? next(e) : { deny: 'c-drive-guard: проверка упала, запись не пропускаю' })
  }
  // MCP archival-imagery: download_image пишет по любому savePath (index.mjs:391-396), пример в описании ведёт на C:
  on('tool.call', { tool: 'mcp__archival-imagery__download_image' } as any, async ($, e: any, next) => {
    return (await gate($, `download_image ${e.savePath}`, fileReasons(e.savePath), 'archival-imagery')) ?? next(e)
  }).catch(($, e, next) => next.called ? next(e) : { deny: 'c-drive-guard: проверка упала, запись не пропускаю' })
  on('prompt.submit', async ($, e, next) => {
    await acceptLines($, e.text, e.origin?.kind ?? 'нет')
    return next(e)
  }).catch(($, e, next) => next(e))
}
