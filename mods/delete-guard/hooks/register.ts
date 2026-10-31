// delete-guard: сторож удаления (Windows, PowerShell и Bash).
// Перед Remove-Item (ri, rm, del, erase, rd, rmdir), git rm, git branch -d/-D, git push --delete (и :ветка),
// git worktree remove, git clean, Clear-RecycleBin, reg delete, Remove-ItemProperty (0.5.0: и всё это внутри
// Start-Process, в том числе -Verb RunAs) отклоняет команду и пишет: что удаляется, сколько файлов, сколько весит и какие
// строки «удаляй <цель>» владелец должен сам написать в чат. Без них команда не выполняется. Если цели не
// посчитать (переменные, маски, конвейер, код внутри другого интерпретатора) — отказ без подтверждения:
// переписать команду с явными путями. Одно исключение (0.4.0): закончившиеся папки рендера render-* в двух
// temp-кэшах Crowns & Ruins и (0.4.2) D:\temp\om-render-* рендеров huashu-motion (см. RENDER_DIR). Сбой проверки блокирует.
// Внешние программы — списком аргументов через $.process.run, PowerShell с выводом в UTF-8, без bash и sh.

import type { EngineInterface, Register } from 'claude-code'

type Shell = 'PowerShell' | 'Bash'
type Seg = { text: string; tokens: Tok[]; piped: boolean; dir?: string }
type Tok = { v: string; raw: string; risky: boolean }
type Op =
  | { kind: 'files'; via: string; dir?: string; paths: string[] }
  | { kind: 'branch'; dir?: string; names: string[]; remoteTracking: boolean }
  | { kind: 'remote-branch'; dir?: string; remote: string; names: string[] }
  | { kind: 'worktree'; dir?: string; path: string }
  | { kind: 'clean'; dir?: string; args: string[] }
  | { kind: 'registry'; via: string; paths: string[]; values?: string[] }
  | { kind: 'recycle'; drives: string[] }                  // пусто: корзины всех дисков
  | { kind: 'unknown'; why: string; text: string }

const FILE_CMDS = new Set(['remove-item', 'ri', 'rm', 'del', 'erase', 'rd', 'rmdir'])
const REG_PROP_CMDS = new Set(['remove-itemproperty', 'rp'])
const START_CMDS = new Set(['start-process', 'saps', 'start'])
const START_VALUE_PARAMS = new Set(['-verb', '-workingdirectory', '-windowstyle', '-redirectstandardoutput', '-redirectstandardinput', '-redirectstandarderror', '-credential'])
const REG_PATH = /^(registry::)?(hk(lm|cu|cr|u|cc)|hkey_[a-z_]+)(:|\\|\/|$)/i
const CD_CMDS = new Set(['cd', 'chdir', 'set-location', 'sl', 'push-location', 'pushd'])
const INTERP = new Set(['powershell', 'pwsh', 'cmd', 'bash', 'sh', 'py', 'python', 'python3', 'node'])
const PS_VALUE_PARAMS = new Set(['-erroraction', '-ea', '-warningaction', '-wa', '-informationaction', '-infa', '-credential', '-stream', '-errorvariable', '-ev', '-outvariable', '-ov'])
const PS_PATH_PARAMS = new Set(['-path', '-literalpath', '-lp', '-pspath'])
const PS_MASK_PARAMS = new Set(['-filter', '-include', '-exclude'])
const DELETE_WORDS = /(^|[\s;&|(`'"])(remove-item|remove-itemproperty|clear-recyclebin|ri|rm|del|erase|rd|rmdir)(\.exe)?(?=[\s;&|)'"]|$)|\breg(\.exe)?\s+delete\b|\[(system\.)?io\.(file|directory)\]::delete|\.delete\(\)|shutil\.rmtree|os\.(remove|unlink|rmdir)|\bunlink(sync)?\(|\brmsync\(|fs\.rm\(|git\s+(branch\s+-[a-z]*[dD]|push\s+.*(--delete|\s:)|worktree\s+remove|clean|rm\b)/i

// Делит команду на части по ; && || | и переводам строк, не трогая кавычки. Помнит, пришла ли часть по конвейеру.
function segments(command: string): { text: string; piped: boolean }[] {
  const out: { text: string; piped: boolean }[] = []
  let cur = '', q = '', piped = false
  const push = (nextPiped: boolean) => { if (cur.trim()) out.push({ text: cur.trim(), piped }); cur = ''; piped = nextPiped }
  for (let i = 0; i < command.length; i++) {
    const c = command[i], two = command.slice(i, i + 2)
    if (q) { cur += c; if (c === q) q = ''; continue }
    if (c === '"' || c === "'") { q = c; cur += c; continue }
    if (two === '&&' || two === '||') { push(false); i++; continue }
    if (c === ';' || c === '\n' || c === '\r') { push(false); continue }
    if (c === '|') { push(true); continue }
    cur += c
  }
  push(false)
  return out
}

// Разбивает часть на слова с учётом кавычек; запятые вне кавычек делят список путей PowerShell.
// risky: в слове переменная, маска или выражение, которые сторож посчитать не может.
function tokens(text: string): Tok[] {
  const out: Tok[] = []
  let v = '', raw = '', q = '', risky = false, has = false
  const flush = () => { if (has) out.push({ v, raw, risky }); v = ''; raw = ''; risky = false; has = false }
  for (const c of text) {
    if (q) {
      raw += c
      if (c === q) { q = ''; continue }
      if (q === '"' && (c === '$' || c === '`')) risky = true
      v += c
      continue
    }
    if (c === '"' || c === "'") { q = c; raw += c; has = true; continue }
    if (/\s/.test(c)) { flush(); continue }
    if (c === ',') { flush(); continue }
    if ('$*?[(@{`'.includes(c)) risky = true
    v += c; raw += c; has = true
  }
  flush()
  return out
}

function baseName(word: string): string {
  const b = word.toLowerCase().replace(/^.*[\\/]/, '')
  return b.endsWith('.exe') ? b.slice(0, -4) : b
}

// Разбор одной части в операцию удаления (или null, если удаления нет).
function parseSegment(seg: Seg, shell: Shell): Op | null {
  let t = seg.tokens
  while (t.length && (t[0].v === '&' || t[0].v === '.')) t = t.slice(1)
  if (!t.length) return null
  let name = baseName(t[0].v)
  // cmd /c del ... : разбираем то, что после /c
  if (name === 'cmd' ) {
    const k = t.findIndex(x => /^\/[ck]$/i.test(x.v))
    if (k > 0 && k + 1 < t.length) {
      t = t.slice(k + 1)
      if (t.length === 1 && /\s/.test(t[0].v)) t = tokens(t[0].v)   // cmd /c "rd папка": команда целиком в кавычках
      name = baseName(t[0].v)
    }
  }
  if (INTERP.has(name)) {
    return DELETE_WORDS.test(seg.text) ? { kind: 'unknown', why: `удаление внутри ${name}: цели не разобрать`, text: seg.text } : null
  }
  if (/\[(system\.)?io\.(file|directory)\]::delete|\.delete\(\)/i.test(seg.text)) {
    return { kind: 'unknown', why: 'удаление через .NET ([IO.File]::Delete и подобное)', text: seg.text }
  }
  if (FILE_CMDS.has(name)) return parseFiles(seg, t.slice(1), name, shell)
  if (name === 'git') return parseGit(seg, t.slice(1))
  if (name === 'reg') return parseReg(seg, t.slice(1))
  if (REG_PROP_CMDS.has(name)) return parseRegProp(seg, t.slice(1))
  if (name === 'clear-recyclebin') return parseRecycle(seg, t.slice(1))
  return null
}

// Путь реестра в виде для строки подтверждения: HKCU:\Software и Registry::HKCU\Software становятся HKCU\Software.
function regPath(p: string): string {
  return p.replace(/^registry::/i, '').replace(/^(hk[a-z]+|hkey_[a-z_]+):(?=\\|\/|$)/i, '$1').replace(/\//g, '\\').replace(/\\+$/, '')
}

// reg delete <ключ> [/v имя | /ve | /va] [/f]. Остальные подкоманды reg (query, add, export) не удаляют.
function parseReg(seg: Seg, args: Tok[]): Op | null {
  if (args[0]?.v.toLowerCase() !== 'delete') return null
  const key = args[1]
  if (!key || key.risky || key.v.startsWith('/')) return { kind: 'unknown', why: 'ключ реестра не разобрать', text: seg.text }
  const rest = args.slice(2)
  const v = rest.findIndex(x => x.v.toLowerCase() === '/v')
  if (v >= 0 && (!rest[v + 1] || rest[v + 1].risky)) return { kind: 'unknown', why: 'значение реестра не разобрать', text: seg.text }
  const values = v >= 0 ? [rest[v + 1].v]
    : rest.some(x => x.v.toLowerCase() === '/va') ? ['все значения']
    : rest.some(x => x.v.toLowerCase() === '/ve') ? ['по умолчанию'] : undefined
  return { kind: 'registry', via: 'reg delete', paths: [regPath(key.v)], values }
}

// Remove-ItemProperty [-Path] <ключ> [-Name] <значения>: запятые в списке имён уже разделены в tokens.
function parseRegProp(seg: Seg, args: Tok[]): Op {
  if (seg.piped) return { kind: 'unknown', why: 'цели приходят по конвейеру', text: seg.text }
  const paths: string[] = [], values: string[] = []
  let into: 'path' | 'name' | null = null
  for (let i = 0; i < args.length; i++) {
    const a = args[i], lower = a.v.toLowerCase()
    if (a.raw.startsWith('-')) {
      if (PS_MASK_PARAMS.has(lower)) return { kind: 'unknown', why: `маска ${a.v}`, text: seg.text }
      into = PS_PATH_PARAMS.has(lower) ? 'path' : lower === '-name' ? 'name' : null
      if (!into && PS_VALUE_PARAMS.has(lower)) i++
      continue
    }
    if (a.risky) return { kind: 'unknown', why: 'в целях переменная, маска или выражение', text: seg.text }
    const to = into ?? (paths.length ? 'name' : 'path')
    if (to === 'path') paths.push(regPath(a.v)); else values.push(a.v)
  }
  if (!paths.length || !values.length) return { kind: 'unknown', why: 'не видно, какое значение удаляется', text: seg.text }
  return { kind: 'registry', via: 'remove-itemproperty', paths, values }
}

// Clear-RecycleBin [-DriveLetter] C: без буквы очищает корзины всех дисков.
function parseRecycle(seg: Seg, args: Tok[]): Op {
  if (seg.piped) return { kind: 'unknown', why: 'диск приходит по конвейеру', text: seg.text }
  const drives: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i], lower = a.v.toLowerCase()
    if (a.raw.startsWith('-')) { if (PS_VALUE_PARAMS.has(lower)) i++; continue }
    if (a.risky) return { kind: 'unknown', why: 'диск корзины не разобрать', text: seg.text }
    drives.push(a.v.replace(/[:\\/]+$/, '').toUpperCase())
  }
  return { kind: 'recycle', drives }
}

// Снимает внешние кавычки PowerShell и его удвоение кавычки внутри.
function unquote(raw: string): string {
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replace(/''/g, "'")
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) return raw.slice(1, -1).replace(/`"|""/g, '"')
  return raw
}

// Start-Process: команда, которую запустит новый процесс, одной строкой, или null, если это не Start-Process.
// Так rd в строке -ArgumentList проходит тот же разбор, что и обычная команда (Netmarble, 2026-10-30: мимо кода).
// Скрипт в -File и -EncodedCommand сторож не читает: это ограничение описано в README.
function startInner(seg: Seg): string | null {
  let t = seg.tokens
  while (t.length && (t[0].v === '&' || t[0].v === '.')) t = t.slice(1)
  if (!t.length || !START_CMDS.has(baseName(t[0].v))) return null
  const args = t.slice(1), list: string[] = []
  let file: string | undefined
  for (let i = 0; i < args.length; i++) {
    const a = args[i], lower = a.v.toLowerCase()
    if (a.raw.startsWith('-')) {
      if (lower === '-filepath') file = args[++i] ? unquote(args[i].raw) : undefined
      else if (lower === '-argumentlist' || lower === '-args') while (args[i + 1] && !args[i + 1].raw.startsWith('-')) list.push(unquote(args[++i].raw))
      else if (START_VALUE_PARAMS.has(lower)) i++
      continue
    }
    if (file === undefined) file = unquote(a.raw); else list.push(unquote(a.raw))
  }
  if (file === undefined) return null
  const text = list.join(' ')
  if (baseName(file) === 'powershell' || baseName(file) === 'pwsh') {
    const inner = tokens(text)
    const c = inner.findIndex(x => /^-c(ommand)?$/i.test(x.v))
    if (c >= 0) {
      const rest = inner.slice(c + 1)
      return rest.length === 1 ? unquote(rest[0].raw) : rest.map(x => x.raw).join(' ')
    }
  }
  return `"${file}" ${text}`
}

function parseFiles(seg: Seg, args: Tok[], via: string, shell: Shell): Op {
  if (seg.piped) return { kind: 'unknown', why: 'цели приходят по конвейеру', text: seg.text }
  const paths: string[] = []
  let endOfFlags = false
  for (let i = 0; i < args.length; i++) {
    const a = args[i], lower = a.v.toLowerCase()
    if (!endOfFlags && a.raw === '--') { endOfFlags = true; continue }
    if (!endOfFlags && a.raw.startsWith('-')) {
      if (PS_MASK_PARAMS.has(lower)) return { kind: 'unknown', why: `маска ${a.v}`, text: seg.text }
      if (PS_PATH_PARAMS.has(lower)) { const n = args[++i]; if (!n || n.risky) return { kind: 'unknown', why: 'путь не разобрать', text: seg.text }; paths.push(n.v); continue }
      if (PS_VALUE_PARAMS.has(lower)) { i++; continue }
      continue                                  // ключ: -Recurse, -Force, -rf, -Confirm:$false
    }
    if (shell === 'PowerShell' && /^\/[a-z]{1,2}$/i.test(a.raw)) continue   // ключи cmd: /s /q /f
    if (a.risky) return { kind: 'unknown', why: 'в целях переменная, маска или выражение', text: seg.text }
    paths.push(a.v)
  }
  if (!paths.length) return { kind: 'unknown', why: 'не видно, что удаляется', text: seg.text }
  const reg = paths.filter(p => REG_PATH.test(p)).length
  if (reg === paths.length) return { kind: 'registry', via, paths: paths.map(regPath) }
  if (reg) return { kind: 'unknown', why: 'файлы и реестр в одной команде: удаляй раздельно', text: seg.text }
  return { kind: 'files', via, dir: seg.dir, paths }
}

function parseGit(seg: Seg, args: Tok[]): Op | null {
  let dir = seg.dir, i = 0
  while (i < args.length && args[i].raw.startsWith('-')) {
    const f = args[i].v
    if (f === '-C') { dir = args[i + 1]?.v; i += 2; continue }
    if (f === '-c') { i += 2; continue }
    i++
  }
  const sub = args[i]?.v.toLowerCase()
  const rest = args.slice(i + 1)
  const flags = rest.filter(x => x.raw.startsWith('-')).map(x => x.v)
  const plain = rest.filter(x => !x.raw.startsWith('-'))
  const risky = rest.some(x => x.risky)
  if (sub === 'branch' && flags.some(f => f === '--delete' || /^-[a-zA-Z]*[dD][a-zA-Z]*$/.test(f))) {
    if (risky || !plain.length) return { kind: 'unknown', why: 'имена веток не разобрать', text: seg.text }
    return { kind: 'branch', dir, names: plain.map(x => x.v), remoteTracking: flags.some(f => f === '-r' || f === '--remotes' || /^-[a-zA-Z]*r/.test(f)) }
  }
  if (sub === 'push') {
    const del = flags.some(f => f === '--delete' || f === '-d')
    const colon = plain.slice(1).filter(x => x.v.startsWith(':'))
    if (!del && !colon.length) return null
    if (risky || !plain.length) return { kind: 'unknown', why: 'ветку на сервере не разобрать', text: seg.text }
    const names = del ? plain.slice(1).map(x => x.v) : colon.map(x => x.v.slice(1))
    return { kind: 'remote-branch', dir, remote: plain[0].v, names }
  }
  if (sub === 'worktree' && plain[0]?.v.toLowerCase() === 'remove') {
    const p = plain[1]
    if (!p || p.risky) return { kind: 'unknown', why: 'путь worktree не разобрать', text: seg.text }
    return { kind: 'worktree', dir, path: p.v }
  }
  if (sub === 'clean') {
    if (flags.some(f => f === '-n' || f === '--dry-run' || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(f))) return null
    if (risky) return { kind: 'unknown', why: 'в git clean переменная или маска', text: seg.text }
    return { kind: 'clean', dir, args: rest.map(x => x.v) }
  }
  if (sub === 'rm') {
    if (flags.includes('--cached')) return null       // только убирает из индекса, файлы остаются
    if (risky || !plain.length) return { kind: 'unknown', why: 'цели git rm не разобрать', text: seg.text }
    return { kind: 'files', via: 'git rm', dir, paths: plain.map(x => x.v) }
  }
  return null
}

// Вся команда: части, папка на момент каждой части (cd / Set-Location), операции удаления по порядку.
export function scan(command: string, shell: Shell): Op[] {
  const ops: Op[] = []
  let dir: string | undefined
  for (const s of segments(command)) {
    const seg: Seg = { ...s, tokens: tokens(s.text), dir }
    const first = seg.tokens[0] ? baseName(seg.tokens[0].v) : ''
    if (CD_CMDS.has(first)) {
      const a = seg.tokens.slice(1).find(x => !x.raw.startsWith('-'))
      if (a) dir = a.risky ? undefined : a.v
      continue
    }
    const inner = shell === 'PowerShell' ? startInner(seg) : null
    if (inner !== null) {
      const sub = scan(inner, shell).map(o => (dir && 'dir' in o && !o.dir ? { ...o, dir } : o))
      if (sub.length) ops.push(...sub)
      else if (DELETE_WORDS.test(inner)) ops.push({ kind: 'unknown', why: 'похоже на удаление внутри Start-Process', text: seg.text })
      continue
    }
    const op = parseSegment(seg, shell)
    if (op) ops.push(op)
    else if (first !== 'git' && !INTERP.has(first) && DELETE_WORDS.test(seg.text.replace(/"[^"]*"|'[^']*'/g, ' '))) {
      ops.push({ kind: 'unknown', why: 'похоже на удаление, но разобрать не вышло', text: seg.text })
    }
  }
  return ops
}

function windowsPath(p: string, home: string): string {
  let s = p.replace(/^~(?=[\\/]|$)/, home)
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(s)              // /d/claude-mods из Git Bash
  if (m) s = `${m[1].toUpperCase()}:${(m[2] ?? '\\').replace(/\//g, '\\')}`
  return s
}

function size(bytes: number): string {
  const u = ['Б', 'КБ', 'МБ', 'ГБ']
  let n = bytes, k = 0
  while (n >= 1024 && k < u.length - 1) { n /= 1024; k++ }
  return `${k === 0 ? n : n.toFixed(1).replace(/\.0$/, '').replace('.', ',')} ${u[k]}`
}

function plural(n: number): string {
  const d10 = n % 10, d100 = n % 100
  const w = d10 === 1 && d100 !== 11 ? 'файл' : d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14) ? 'файла' : 'файлов'
  return `${n} ${w}`
}

type Count = { path: string; kind: 'file' | 'dir' | 'missing'; files: number; bytes: number }

// Сколько файлов и сколько весит: один запуск PowerShell, вывод в UTF-8, пути внутри скрипта как литералы.
async function count($: EngineInterface, paths: string[], dir?: string): Promise<Count[] | null> {
  const lit = JSON.stringify(paths).replace(/'/g, "''")
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    `$ps = ConvertFrom-Json '${lit}'`,
    '$out = foreach ($p in $ps) {',
    '  if (Test-Path -LiteralPath $p) {',
    '    $i = Get-Item -LiteralPath $p -Force',
    '    if ($i.PSIsContainer) { $f = @(Get-ChildItem -LiteralPath $p -Recurse -File -Force -ErrorAction SilentlyContinue)',
    "      [pscustomobject]@{ path = $i.FullName; kind = 'dir'; files = $f.Count; bytes = [long](($f | Measure-Object Length -Sum).Sum) } }",
    "    else { [pscustomobject]@{ path = $i.FullName; kind = 'file'; files = 1; bytes = [long]$i.Length } }",
    "  } else { [pscustomobject]@{ path = $p; kind = 'missing'; files = 0; bytes = 0 } }",
    '}',
    'ConvertTo-Json -Compress -InputObject @($out)',
  ].join('\n')
  try {
    const r = await $.process.run(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { cwd: dir, timeoutMs: 60000 })
    if (r.exitCode !== 0) return null
    const parsed = JSON.parse(r.stdout.trim() || '[]')
    return (Array.isArray(parsed) ? parsed : [parsed]) as Count[]
  } catch {
    return null
  }
}

// Сколько лежит в корзине диска и есть ли в ней ссылки: очистка могла бы задеть то, на что они указывают.
async function recycleInfo($: EngineInterface, drive: string): Promise<{ items: number; bytes: number; links: number } | null> {
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    `$d = '${drive.replace(/'/g, "''")}'`,
    '$ns = (New-Object -ComObject Shell.Application).NameSpace(10)',
    "$i = @($ns.Items() | Where-Object { $_.Path -like \"$($d):\\*\" })",
    "$l = @(Get-ChildItem -LiteralPath \"$($d):\\`$Recycle.Bin\" -Recurse -Force -Attributes ReparsePoint -ErrorAction SilentlyContinue)",
    'ConvertTo-Json -Compress -InputObject ([pscustomobject]@{ items = $i.Count; bytes = [long](($i | Measure-Object Size -Sum).Sum); links = $l.Count })',
  ].join('\n')
  try {
    const r = await $.process.run(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { timeoutMs: 60000 })
    if (r.exitCode !== 0 || !r.stdout.trim()) return null
    return JSON.parse(r.stdout.trim())
  } catch {
    return null
  }
}

async function git($: EngineInterface, dir: string | undefined, args: string[]) {
  try { return await $.process.run(['git', ...(dir ? ['-C', dir] : []), ...args], { timeoutMs: 30000 }) } catch { return null }
}

// Что именно уйдёт: строки для отказа, итог по числу файлов и весу и ключи, которые владелец подтверждает в чате.
async function describe($: EngineInterface, ops: Op[]): Promise<{ lines: string[]; files: number; bytes: number; unknown: boolean; keys: string[] }> {
  const home = (await $.env.get('USERPROFILE')) ?? ''
  const lines: string[] = []
  const keys: string[] = []
  let files = 0, bytes = 0, unknown = false
  const addCounts = (cs: Count[] | null, fallback: string[]) => {
    if (!cs) { unknown = true; fallback.forEach(p => lines.push(`- ${p} (посчитать не удалось)`)); return }
    for (const c of cs) {
      keys.push(c.path)
      if (c.kind === 'missing') { lines.push(`- ${c.path} (такого пути нет)`); continue }
      files += c.files; bytes += c.bytes
      lines.push(c.kind === 'dir' ? `- папка ${c.path}: ${plural(c.files)}, ${size(c.bytes)}` : `- файл ${c.path}: ${size(c.bytes)}`)
    }
  }
  for (const op of ops) {
    if (op.kind === 'unknown') {
      unknown = true
      lines.push(`- СПИСОК НЕИЗВЕСТЕН (${op.why}). Команда целиком: ${op.text.slice(0, 400)}`)
    } else if (op.kind === 'files') {
      const ps = op.paths.map(p => windowsPath(p, home))
      lines.push(`${op.via}:`)
      addCounts(await count($, ps, op.dir), ps)
    } else if (op.kind === 'branch') {
      for (const b of op.names) {
        keys.push(`ветку ${b}`)
        const log = await git($, op.dir, ['log', '-1', '--format=%h %cs %s', op.remoteTracking ? `refs/remotes/${b}` : b, '--'])
        if (!log || log.exitCode !== 0) { lines.push(`- ветка ${b}: не найдена`); continue }
        const merged = await git($, op.dir, ['merge-base', '--is-ancestor', b, 'HEAD'])
        lines.push(`- ветка ${b}${op.remoteTracking ? ' (ссылка на удалённую)' : ''}: последний коммит ${log.stdout.trim().slice(0, 80)}; ${merged?.exitCode === 0 ? 'влита в текущую ветку' : 'НЕ влита в текущую ветку'}`)
      }
    } else if (op.kind === 'remote-branch') {
      op.names.forEach(b => { keys.push(`ветку ${op.remote}/${b}`); lines.push(`- ветка ${b} на сервере ${op.remote}`) })
    } else if (op.kind === 'worktree') {
      const p = windowsPath(op.path, home)
      lines.push(`git worktree remove ${p}:`)
      addCounts(await count($, [p], op.dir), [p])
      const st = await git($, p, ['status', '--porcelain'])
      if (st && st.exitCode === 0) lines.push(`  незакоммиченных изменений: ${st.stdout.split(/\r?\n/).filter(Boolean).length}`)
    } else if (op.kind === 'clean') {
      const dry = op.args.map(a => /^-[a-zA-Z]+$/.test(a) ? a.replace(/f/g, '') : a).filter(a => a !== '-' && a !== '--force')
      const r = await git($, op.dir, ['clean', ...dry, '-n'])
      const list = r && r.exitCode === 0 ? r.stdout.split(/\r?\n/).map(l => l.replace(/^Would remove /, '').trim()).filter(Boolean) : null
      lines.push('git clean:')
      if (!list) { unknown = true; lines.push('- список не получить (git clean -n не сработал)') }
      else if (!list.length) lines.push('- удалять нечего')
      else addCounts(await count($, list, op.dir), list)
    } else if (op.kind === 'registry') {
      lines.push(`${op.via}:`)
      for (const p of op.paths) {
        let missing = false
        try { missing = (await $.process.run(['reg', 'query', p], { timeoutMs: 15000 })).exitCode !== 0 } catch { /* не проверить: показываем как есть */ }
        for (const v of op.values ?? [undefined]) {
          keys.push(v ? `реестр ${p} значение ${v}` : `реестр ${p}`)
          lines.push(`- ${v ? `значение «${v}» в ключе реестра ${p}` : `ключ реестра ${p} со всем содержимым`}${missing ? ' (такого ключа нет)' : ''}`)
        }
      }
    } else if (op.kind === 'recycle') {
      if (!op.drives.length) { keys.push('корзину всех дисков'); lines.push('- корзины всех дисков (Clear-RecycleBin без буквы диска)') }
      for (const d of op.drives) {
        keys.push(`корзину ${d}:`)
        const info = await recycleInfo($, d)
        lines.push(info ? `- корзина диска ${d}: объектов ${info.items}, ${size(info.bytes)}${info.links ? `; ВНИМАНИЕ: внутри ссылок ${info.links}, сначала убери их через rmdir без /s` : ''}` : `- корзина диска ${d} (посчитать не удалось)`)
      }
    }
  }
  return { lines, files, bytes, unknown, keys }
}

// Подтверждение в чате (2026-10-19): в VS Code вопрос $.ui.ask трижды вернул «Удалить», хотя владелец собирался
// нажать «Отмена» (delete-guard.log: 10:21, 10:40, 10:47, последний за 4151 мс). Кнопкам больше не верим.
// Отказ показывает код из 4 цифр и строки «удаляй <код> <путь>» («удаляй ветку <код> <имя>» для веток).
// 0.3.0 (2026-10-23): код выдаётся один раз на цель и не меняется, сколько бы раз агент ни повторял команду;
// он действует PENDING_TTL_MS после последнего отказа по этой цели, пока владелец не ответит. Раньше ожидание было
// одной ячейкой на сессию и жило 10 минут: ответ владельца через 10-15 минут и любой отказ по другому пути
// (delete-guard.log 2026-10-23: коды 3606, 7495, 1619) давали «нет ожидающего отказа», хотя строка была верной.
// Засчитывается только строка из сообщения человека (origin.kind из HUMAN_ORIGINS) с кодом этой цели;
// принятая цель уходит из ожидания, так что повтор той же строки ничего не даёт. Подтверждение пропускает одну
// команду и живёт CONFIRM_TTL_MS. Время берётся из $.clock.now() (в тестах его двигает mock.clock).
// Всё пишется в D:\claude-mods\_logs\delete-guard.log.
const MOD = 'delete-guard'
const CONFIRM_TTL_MS = 30 * 60 * 1000          // подтверждённая цель ждёт своей команды
const PENDING_TTL_MS = 30 * 60 * 1000          // код отказа действует после последнего отказа по цели
const HUMAN_ORIGINS = new Set(['composer', 'bridge', 'sdk'])   // sdk: так может прийти сообщение из VS Code, kind пишется в журнал
const CONFIRM_LINE = /^\s*удаляй\s+(ветку\s+)?(\d{4})\s+(.+?)\s*$/gimu
const BRANCH = 'ветку '

type PendingItem = { code: string; at: number }
type Pending = { items: Record<string, PendingItem>; at: number }   // at: последний отказ, по нему store чистит просроченное

// Время: $.clock.now() (в тестах подменяется mock.clock), без него системное.
async function nowMs($: EngineInterface): Promise<number> {
  try { const t = await $.clock.now(); if (typeof t === 'number') return t } catch { /* часов нет */ }
  return Date.now()
}

function norm(key: string): string {
  return key.trim().replace(/^['"«]+|['"»]+$/g, '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

function newCode(): string {
  return String(Math.floor(Math.random() * 10000)).padStart(4, '0')
}

function confirmLine(code: string, key: string): string {
  return key.startsWith(BRANCH) ? `удаляй ветку ${code} ${key.slice(BRANCH.length)}` : `удаляй ${code} ${key}`
}

// Ожидание и подтверждения — свои у каждой сессии (0.2.1): $.store общий для всех сессий, и 19.10.2026 отказ
// другой сессии вытеснил ожидающий отказ этой (delete-guard.log 11:16:37 и 11:16:54). Ключ: <имя>:<id сессии>.
async function sessionKey($: EngineInterface, name: string): Promise<string> {
  let id = 'без-id'
  try { id = await $.session.id() } catch { /* в тестах без подмены id нет */ }
  return `${name}:${id}`
}

async function sget($: EngineInterface, name: string): Promise<unknown> {
  return $.store.get(await sessionKey($, name))
}

// Запись своей сессии; заодно стирает пустые и просроченные записи всех сессий и общие ключи 0.2.0.
async function sput($: EngineInterface, name: string, value: unknown): Promise<void> {
  const key = await sessionKey($, name)
  if (value === null) await $.store.delete(key)
  else await $.store.set(key, value)
  const now = await nowMs($)
  const old = (n: unknown) => typeof n !== 'number' || !(now - n < Math.max(CONFIRM_TTL_MS, PENDING_TTL_MS))
  for (const k of await $.store.keys()) {
    if (k === key || !/^(pending|confirmed)(:|$)/.test(k)) continue
    const v = await $.store.get(k) as Record<string, unknown> | null | undefined
    const stale = !v || typeof v !== 'object' || !k.includes(':') || ('at' in v ? old(v.at) : Object.values(v).every(old))
    if (stale) await $.store.delete(k)
  }
}

async function confirmed($: EngineInterface): Promise<Record<string, number>> {
  const v = await sget($, 'confirmed')
  const out: Record<string, number> = v && typeof v === 'object' ? { ...(v as Record<string, number>) } : {}
  const now = await nowMs($)
  for (const k of Object.keys(out)) if (!(now - out[k] < CONFIRM_TTL_MS)) delete out[k]
  return out
}

// Ожидающие цели своей сессии: путь -> код и время последнего отказа. Просроченные отбрасываются.
// Запись версии 0.2.x ({code, keys, at}) читается как есть, чтобы обновление не потеряло живой отказ.
async function pendingItems($: EngineInterface): Promise<Record<string, PendingItem>> {
  const v = await sget($, 'pending') as { items?: Record<string, PendingItem>; code?: unknown; keys?: unknown; at?: unknown } | undefined | null
  const now = await nowMs($)
  const live = (at: unknown): at is number => typeof at === 'number' && now - at < PENDING_TTL_MS
  const out: Record<string, PendingItem> = Object.create(null)
  if (v && typeof v === 'object') {
    if (v.items && typeof v.items === 'object') {
      for (const [k, it] of Object.entries(v.items)) if (it && typeof it.code === 'string' && live(it.at)) out[k] = { code: it.code, at: it.at }
    } else if (typeof v.code === 'string' && Array.isArray(v.keys) && live(v.at)) {
      for (const k of v.keys) if (typeof k === 'string') out[k] = { code: v.code, at: v.at }
    }
  }
  return out
}

async function savePending($: EngineInterface, items: Record<string, PendingItem>): Promise<void> {
  const ats = Object.values(items).map(i => i.at)
  await sput($, 'pending', ats.length ? { items: { ...items }, at: Math.max(...ats) } satisfies Pending : null)
}

async function guardLog($: EngineInterface, line: string) {
  let surf = '?'
  try { surf = (await $.session.surfaces()).join(',') || 'нет' } catch { /* в тестах поверхностей нет */ }
  const text = `${new Date().toISOString()} [${surf}] ${line}\r\n`
  const ps = "[Console]::InputEncoding = [Text.Encoding]::UTF8; New-Item -ItemType Directory -Force -Path 'D:\\claude-mods\\_logs' | Out-Null; " +
    `[Console]::In.ReadToEnd() | Add-Content -LiteralPath 'D:\\claude-mods\\_logs\\${MOD}.log' -Encoding UTF8 -NoNewline`
  try { await $.process.run(['powershell.exe', '-NoProfile', '-Command', ps], { stdin: text, timeoutMs: 15000 }) } catch { /* журнал не обязателен */ }
}

// Исключение 0.4.0 (владелец, 2026-10-30): без кода удаляется папка render-<ГГГГММДД-ЧЧММСС>, которую render.mjs
// шаблона Crowns & Ruins заводит под TEMP каждого рендера (Chrome оставляет там профили по 50 МБ; за Waterloo 245
// штук, 7 ГБ). Только когда вся команда — удаление таких папок (Remove-Item и сокращения, rm в Bash; не git rm),
// путь абсолютный и ровно на уровень ниже одного из двух temp-кэшей, и рендер закончен: в папке есть render.done,
// процесс из render.pid не идёт, ни у одной программы этой папки нет в командной строке, внутри нет ссылок
// (junction и symlink: Remove-Item -Recurse ушёл бы по ним наружу). Что-то не так — обычный отказ с кодом и причиной.
// 0.4.2 (владелец, 2026-10-30): то же для D:\temp\om-render-<ГГГГММДД-ЧЧММСС> — TEMP одного рендера huashu-motion
// (его Chrome оставляет профили om-chrome-* и scoped_dir*). render.done пишет сама команда рендера после выхода node.
const RENDER_DIR = /^((d:\\britain\\_cache\\temp|d:\\youtube\\crownsandruins\\_cache\\temp)\\render|d:\\temp\\om-render)-\d{8}-\d{6}$/

async function renderFree($: EngineInterface, ops: Op[]): Promise<{ ok: boolean; note?: string; paths: string[] }> {
  if (!ops.every(o => o.kind === 'files' && FILE_CMDS.has(o.via))) return { ok: false, paths: [] }
  const home = (await $.env.get('USERPROFILE')) ?? ''
  const paths = ops.flatMap(o => (o.kind === 'files' ? o.paths : []).map(p => windowsPath(p, home)))
  if (!paths.length || !paths.every(p => RENDER_DIR.test(norm(p)))) return { ok: false, paths }
  const lit = JSON.stringify(paths).replace(/'/g, "''")
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    `$ps = ConvertFrom-Json '${lit}'`,
    // папку держат только Chrome рендера (--user-data-dir), node и ffmpeg; claude.exe не в счёт: у claude -p путь стоит
    // в тексте промпта, и живой прогон 30.10 принял его за занятую папку
    "$procs = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.Name -match '^(chrome|chrome-headless-shell|headless_shell|node|ffmpeg|ffprobe)\\.exe$' })",
    '$out = foreach ($p in $ps) {',
    "  $why = ''",
    "  if (-not (Test-Path -LiteralPath $p -PathType Container)) { $why = 'папки нет' }",
    "  elseif ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { $why = 'папка сама ссылка' }",
    "  elseif (@(Get-ChildItem -LiteralPath $p -Recurse -Force -Attributes ReparsePoint -ErrorAction SilentlyContinue).Count) { $why = 'внутри есть ссылка' }",
    "  elseif (-not (Test-Path -LiteralPath (Join-Path $p 'render.done') -PathType Leaf)) { $why = 'нет render.done: рендер не закончен' }",
    '  else {',
    "    $pf = Join-Path $p 'render.pid'",
    "    if (Test-Path -LiteralPath $pf) { $id = ([string](Get-Content -LiteralPath $pf -Raw)).Trim(); if ($id -match '^\\d+$' -and (Get-Process -Id ([int]$id) -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq 'node' })) { $why = \"процесс рендера $id ещё идёт\" } }",
    '    if (-not $why) { $busy = @($procs | Where-Object { $_.CommandLine.ToLower().Contains($p.ToLower()) }); if ($busy.Count) { $why = "папкой пользуется $($busy[0].Name) ($($busy[0].ProcessId))" } }',
    '  }',
    '  [pscustomobject]@{ path = $p; why = $why }',
    '}',
    'ConvertTo-Json -Compress -InputObject @($out)',
  ].join('\n')
  try {
    const r = await $.process.run(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { timeoutMs: 60000 })
    if (r.exitCode !== 0) return { ok: false, note: 'проверка рендера не сработала', paths }
    const parsed = JSON.parse(r.stdout.trim() || '[]')
    const rows = (Array.isArray(parsed) ? parsed : [parsed]) as { path: string; why: string }[]
    if (rows.length !== paths.length) return { ok: false, note: 'проверка рендера вернула не все пути', paths }
    const bad = rows.filter(x => x.why)
    return bad.length ? { ok: false, note: bad.map(x => `${x.path}: ${x.why}`).join('; '), paths } : { ok: true, paths }
  } catch {
    return { ok: false, note: 'проверка рендера упала', paths }
  }
}

// Отказ с причиной или null, если удаления нет либо владелец подтвердил в чате каждую цель.
async function gate($: EngineInterface, command: string, shell: Shell): Promise<{ deny: string } | null> {
  const ops = scan(command, shell)
  if (!ops.length) return null
  const rf = await renderFree($, ops)
  if (rf.ok) {
    await guardLog($, `${shell}: исключение render-*, рендер закончен, пропускаю без кода: ${rf.paths.join(' | ')}`)
    $.ui.status('delete-guard: папка рендера удаляется без кода (рендер закончен)')
    return null
  }
  if (rf.note) await guardLog($, `${shell}: исключение render-* не подошло: ${rf.note}`)
  const d = await describe($, ops)
  if (rf.note) d.lines.push(`Исключение для папок рендера не подошло: ${rf.note}.`)
  const shown = d.lines.slice(0, 14).concat(d.lines.length > 14 ? [`… и ещё ${d.lines.length - 14} строк`] : [])
  const hasFiles = ops.some(o => o.kind === 'files' || o.kind === 'worktree' || o.kind === 'clean')
  const summary = `${shown.join('\n').slice(0, 1700)}${hasFiles && !d.unknown ? `\nИтого: ${plural(d.files)}, ${size(d.bytes)}.` : ''}`
  if (d.unknown) {
    await guardLog($, `${shell}: список неизвестен, отказ; ${command.slice(0, 200)}`)
    return { deny: `delete-guard: ${summary}\nСписок неизвестен, подтвердить нельзя. Перепиши команду: явные пути, без переменных, масок и конвейера.` }
  }
  const shownAs = new Map(d.keys.map(k => [norm(k), k]))           // в строке путь как в списке, сравнение без регистра
  const keys = [...shownAs.keys()]
  if (!keys.length) return null                                     // удалять нечего: git clean без файлов
  const ok = await confirmed($)
  const need = keys.filter(k => ok[k] === undefined)
  if (need.length) {
    // Код цели выдаётся один раз: повтор команды и отказ по другим путям его не меняют и не стирают.
    const now = await nowMs($)
    const items = await pendingItems($)
    const fresh = need.filter(k => !items[k]).length
    const batch = need.map(k => items[k]?.code).find(Boolean) ?? newCode()     // новые цели пачки берут общий код
    for (const k of need) items[k] = { code: items[k]?.code ?? batch, at: now }  // at обновляется: срок считается от последнего отказа
    await savePending($, items)
    const code = items[need[0]].code
    await guardLog($, `${shell}: отказ, код ${code}${fresh ? '' : ' (прежний)'}, ждёт подтверждения ${need.length} из ${keys.length}, новых кодов ${fresh}; ${command.slice(0, 200)}`)
    $.ui.status(`delete-guard: удаление ждёт подтверждения в чате, код ${code}`)
    return { deny: `delete-guard: удаление только после подтверждения в чате, кнопкам не верю. Код ${code}.\n${summary}\nЧтобы удалить, владелец сам пишет в чат эти строки (код один на цель, при повторе команды не меняется, действует ${PENDING_TTL_MS / 60000} минут после последнего отказа; отвечать можно в любой момент этого срока):\n${need.map(k => confirmLine(items[k].code, shownAs.get(k) ?? k)).join('\n')}` }
  }
  for (const k of keys) delete ok[k]                                // одноразово: следующая команда снова спросит
  await sput($, 'confirmed', Object.keys(ok).length ? ok : null)
  await guardLog($, `${shell}: подтверждено в чате, пропускаю; ${command.slice(0, 200)}`)
  $.ui.status('delete-guard: удаление подтверждено в чате')
  return null
}

// Строки подтверждения из сообщения: принятые цели переходят из ожидания в подтверждённые.
async function acceptLines($: EngineInterface, text: string, kind: string): Promise<void> {
  const lines = [...text.matchAll(CONFIRM_LINE)]
  if (!lines.length) return
  const human = HUMAN_ORIGINS.has(kind)
  const items = await pendingItems($)
  const ok = await confirmed($)
  const now = await nowMs($)
  const took: string[] = [], refused: string[] = []
  for (const m of lines) {
    const key = norm((m[1] ? BRANCH : '') + m[3])
    const it = items[key]
    const why = !human ? 'не человек' : !it ? `отказа по этой цели нет (не запрашивалась или прошло больше ${PENDING_TTL_MS / 60000} минут)` : m[2] !== it.code ? `код ${m[2]} не тот` : ''
    if (why) { refused.push(`${m[2]} ${key} (${why})`); continue }
    ok[key] = now
    delete items[key]
    took.push(key)
  }
  if (took.length) {
    await sput($, 'confirmed', ok)
    await savePending($, items)
  }
  await guardLog($, `чат (origin ${kind}): принято ${took.length}${took.length ? `: ${took.join(' | ')}` : ''}${refused.length ? `; не принято: ${refused.join(' | ')}` : ''}`.slice(0, 600))
}

export const register: Register = on => {
  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => (await gate($, e.command, 'PowerShell')) ?? next(e))
    .catch(($, e, next) => next.called ? next(e) : { deny: 'delete-guard: проверка упала, удаление не пропускаю' })
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => (await gate($, e.command, 'Bash')) ?? next(e))
    .catch(($, e, next) => next.called ? next(e) : { deny: 'delete-guard: проверка упала, удаление не пропускаю' })
  // Строки «удаляй <код> <цель>» из сообщения человека. Сообщение не меняет; сбой здесь не мешает сообщению дойти.
  on('prompt.submit', async ($, e, next) => {
    await acceptLines($, e.text, e.origin?.kind ?? 'нет')
    return next(e)
  }).catch(($, e, next) => next(e))
}
