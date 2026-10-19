// backup-guard: бэкап перед правкой важного файла (Windows, PowerShell и Bash).
// Перед первой в сессии правкой важного файла (Edit, Write, NotebookEdit, запись из PowerShell или Bash, где цель
// видна из команды) копирует исходник в <корень>\<дата>\<диск>\<путь>, сохраняя структуру папок. Корень по
// умолчанию D:\MyProject\claude-backups\auto, для тестов его меняет переменная BACKUP_GUARD_ROOT. Файла ещё нет —
// молчит. Сам ничего не спрашивает; копия не получилась — всплывашка и блок правки. Старые копии никогда не
// удаляет и не перезаписывает: занятое имя получает суффикс ~ЧЧММСС. Копирует PowerShell с выводом в UTF-8.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

const DEFAULT_ROOT = 'D:\\MyProject\\claude-backups\\auto'
const done = atom({ plugin: 'backup-guard', key: 'done' } as const, [] as string[])
const count = atom({ plugin: 'backup-guard', key: 'count' } as const, 0)

type Shell = 'PowerShell' | 'Bash'
type Tok = { v: string; raw: string; risky: boolean }

// Важные файлы. Путь сравнивается в нижнем регистре с обратными слэшами.
export function isImportant(path: string): boolean {
  const p = path.replace(/\//g, '\\').toLowerCase()
  const base = p.replace(/^.*\\/, '')
  if (/\\\.claude\\settings(\.local)?\.json$/.test(p)) return true                 // настройки Claude Code
  if (base === 'claude.md' || base === 'agents.md') return true                      // правила агентов
  if (base === 'skill.md' || /\\\.(claude|agents)\\(skills|skills-disabled)\\/.test(p)) return true   // скиллы
  if (p.startsWith('d:\\myproject\\agent-rules\\') && !/\\(skills-mirror|global-mirror|\.git)\\/.test(p)) return true
  if (/^d:\\tools\\skills-map[^\\]*\.md$/.test(p)) return true                       // карты скиллов
  // добавлено по сессиям: правились не раз
  if (p === 'd:\\claude-notes\\index.md' || p === 'd:\\claude-notes\\decisions\\decisions.md') return true
  if (p === 'd:\\myproject\\design-library\\stop-list.md' || p === 'd:\\myproject\\design-library\\design-rules.md') return true
  return false
}

// --- разбор команды (как в delete-guard) ---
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

const baseName = (w: string) => { const b = w.toLowerCase().replace(/^.*[\\/]/, ''); return b.endsWith('.exe') ? b.slice(0, -4) : b }
const CD = new Set(['cd', 'chdir', 'set-location', 'sl', 'push-location', 'pushd'])
// команда → какие параметры несут цель записи и какой по счёту позиционный аргумент цель
const WRITERS: Record<string, { params: string[]; pos: number }> = {
  'set-content': { params: ['-path', '-literalpath', '-lp'], pos: 0 }, sc: { params: ['-path', '-literalpath'], pos: 0 },
  'add-content': { params: ['-path', '-literalpath', '-lp'], pos: 0 }, ac: { params: ['-path', '-literalpath'], pos: 0 },
  'clear-content': { params: ['-path', '-literalpath', '-lp'], pos: 0 }, clc: { params: ['-path', '-literalpath'], pos: 0 },
  'out-file': { params: ['-filepath', '-literalpath', '-lp', '-path'], pos: 0 },
  'tee-object': { params: ['-filepath', '-literalpath'], pos: 0 },
  'new-item': { params: ['-path'], pos: 0 }, ni: { params: ['-path'], pos: 0 },
  'copy-item': { params: ['-destination'], pos: 1 }, copy: { params: ['-destination'], pos: 1 }, cpi: { params: ['-destination'], pos: 1 },
  'move-item': { params: ['-destination'], pos: 1 }, move: { params: ['-destination'], pos: 1 }, mi: { params: ['-destination'], pos: 1 },
}
const VALUE_PARAMS = new Set(['-encoding', '-value', '-itemtype', '-type', '-name', '-erroraction', '-ea', '-width', '-inputobject', '-stream', '-delimiter', '-filter', '-include', '-exclude', '-credential'])
const NET = /\[(?:system\.)?io\.file\]::(?:writeall(?:text|bytes|lines)|appendall(?:text|lines)|create|open|copy|move)\(\s*(['"])([^'"$]+)\1/gi

// Цели записи в команде, которые видны из текста, с папкой, где они выполнятся.
export function writeTargets(command: string, shell: Shell): { path: string; dir?: string }[] {
  const out: { path: string; dir?: string }[] = []
  let dir: string | undefined
  for (const text of segments(command)) {
    const t = tokens(text)
    if (!t.length) continue
    // перенаправление > и >> (в том числе 2> и *>)
    for (let i = 0; i < t.length; i++) {
      const m = /^(?:\d|\*)?>>?(.*)$/.exec(t[i].raw)
      if (!m) continue
      const target = m[1] ? { v: m[1].replace(/^["']|["']$/g, ''), risky: /[$*?]/.test(m[1]) } : t[i + 1]
      if (target && !target.risky && !/^(\$null|nul|&\d)$/i.test(target.v)) out.push({ path: target.v, dir })
    }
    for (const m of text.matchAll(NET)) out.push({ path: m[2], dir })
    let k = 0
    while (k < t.length && (t[k].v === '&' || t[k].v === '.')) k++
    const name = t[k] ? baseName(t[k].v) : ''
    if (CD.has(name)) { const a = t.slice(k + 1).find(x => !x.raw.startsWith('-')); if (a) dir = a.risky ? undefined : a.v; continue }
    const args = t.slice(k + 1).filter(x => !/^(?:\d|\*)?>>?/.test(x.raw))
    const w = WRITERS[name]
    if (w) {
      const pos: Tok[] = []
      let named: Tok | undefined
      for (let i = 0; i < args.length; i++) {
        const a = args[i], lower = a.v.toLowerCase()
        if (a.raw.startsWith('-')) {
          if (w.params.includes(lower)) { named = args[++i]; continue }
          if (VALUE_PARAMS.has(lower)) { i++; continue }
          continue
        }
        pos.push(a)
      }
      const target = named ?? pos[w.pos]
      if (target && !target.risky) out.push({ path: target.v, dir })
      continue
    }
    if (shell === 'Bash') {
      const plain = args.filter(x => !x.raw.startsWith('-'))
      if ((name === 'cp' || name === 'mv') && plain.length >= 2 && !plain[plain.length - 1].risky) out.push({ path: plain[plain.length - 1].v, dir })
      if (name === 'tee') plain.filter(x => !x.risky).forEach(x => out.push({ path: x.v, dir }))
      if (name === 'sed' && args.some(x => /^-i/.test(x.raw)) && plain.length && !plain[plain.length - 1].risky) out.push({ path: plain[plain.length - 1].v, dir })
    } else if (name === 'cp' || name === 'mv' || name === 'tee') {
      // в PowerShell это сокращения Copy-Item, Move-Item, Tee-Object
      const ww = WRITERS[name === 'tee' ? 'tee-object' : name === 'cp' ? 'copy-item' : 'move-item']
      const pos = args.filter(x => !x.raw.startsWith('-'))
      const target = pos[ww.pos]
      if (target && !target.risky) out.push({ path: target.v, dir })
    }
  }
  return out
}

function gitBashPath(p: string): string {
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(p)
  return m ? `${m[1].toUpperCase()}:${(m[2] ?? '\\').replace(/\//g, '\\')}` : p
}

// Полный путь (относительный считается от папки команды или сессии) — одной командой PowerShell.
async function resolveAll($: EngineInterface, items: { path: string; dir?: string }[]): Promise<string[]> {
  const home = (await $.env.get('USERPROFILE')) ?? ''
  const list = items.map(x => ({ p: gitBashPath(x.path.replace(/^~(?=[\\/]|$)/, home)), d: x.dir ? gitBashPath(x.dir) : '' }))
  const absolute = list.every(x => /^[a-zA-Z]:[\\/]|^\\\\/.test(x.p))
  if (absolute) return list.map(x => x.p)
  const lit = JSON.stringify(list).replace(/'/g, "''")
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    `$items = ConvertFrom-Json '${lit}'`,
    '$out = foreach ($x in $items) { $b = if ($x.d) { $x.d } else { (Get-Location).Path }',
    '  if ([IO.Path]::IsPathRooted($x.p)) { $x.p } else { [IO.Path]::GetFullPath((Join-Path $b $x.p)) } }',
    'ConvertTo-Json -Compress -InputObject @($out)',
  ].join('\n')
  const r = await $.process.run(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { timeoutMs: 30000 })
  if (r.exitCode !== 0) throw new Error(`пути не разобрать: ${r.stderr.trim().slice(0, 200)}`)
  const parsed = JSON.parse(r.stdout.trim() || '[]')
  return (Array.isArray(parsed) ? parsed : [parsed]) as string[]
}

// Копия одного файла. 'missing' — файла ещё нет; иначе путь копии. Сбой — исключение.
async function copyOne($: EngineInterface, src: string, root: string): Promise<'missing' | string> {
  const lit = JSON.stringify({ src, root }).replace(/'/g, "''")
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    "$ErrorActionPreference = 'Stop'",
    `$a = ConvertFrom-Json '${lit}'`,
    "if (-not (Test-Path -LiteralPath $a.src -PathType Leaf)) { 'MISSING'; exit 0 }",
    '$full = (Get-Item -LiteralPath $a.src -Force).FullName',
    "$rel = $full -replace '^([A-Za-z]):\\\\', '$1\\' -replace '^\\\\\\\\', 'UNC\\'",
    "$dest = Join-Path (Join-Path $a.root (Get-Date -Format 'yyyy-MM-dd')) $rel",
    'if (Test-Path -LiteralPath $dest) {',
    "  $dir = [IO.Path]::GetDirectoryName($dest); $n = [IO.Path]::GetFileNameWithoutExtension($dest); $x = [IO.Path]::GetExtension($dest); $s = Get-Date -Format 'HHmmss'",
    '  $dest = Join-Path $dir "$n.~$s$x"; $k = 1',
    '  while (Test-Path -LiteralPath $dest) { $dest = Join-Path $dir "$n.~$s-$k$x"; $k++ }',
    '}',
    'New-Item -ItemType Directory -Force -Path ([IO.Path]::GetDirectoryName($dest)) | Out-Null',
    'Copy-Item -LiteralPath $full -Destination $dest',
    "if ((Get-FileHash -LiteralPath $full).Hash -ne (Get-FileHash -LiteralPath $dest).Hash) { 'MISMATCH'; exit 2 }",
    "'OK ' + $dest",
  ].join('\n')
  const r = await $.process.run(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { timeoutMs: 60000 })
  const out = r.stdout.trim()
  if (r.exitCode === 0 && out === 'MISSING') return 'missing'
  if (r.exitCode === 0 && out.startsWith('OK ')) return out.slice(3)
  throw new Error(`${out} ${r.stderr.trim()}`.trim().slice(0, 300) || `код ${r.exitCode}`)
}

function plural(n: number): string {
  const d10 = n % 10, d100 = n % 100
  return `${n} ${d10 === 1 && d100 !== 11 ? 'файл' : d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14) ? 'файла' : 'файлов'}`
}

// Бэкап важных файлов из списка; отказ с причиной, если копия не получилась.
async function backup($: EngineInterface, paths: string[]): Promise<{ deny: string } | null> {
  const important = paths.filter(isImportant)
  if (!important.length) return null
  const root = (await $.env.get('BACKUP_GUARD_ROOT')) || DEFAULT_ROOT
  const seen = new Set(await read($, done))
  for (const p of important) {
    const key = p.replace(/\//g, '\\').toLowerCase()
    if (seen.has(key)) continue
    let res: 'missing' | string
    try {
      res = await copyOne($, p, root)
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err)
      $.ui.toast(`backup-guard: копия не получилась, правка остановлена: ${p} (${why})`, { timeoutMs: 10000 })
      $.ui.status('backup-guard: копия не получилась')
      return { deny: `backup-guard: не смог сохранить копию ${p} перед правкой (${why}), правку не пропускаю` }
    }
    seen.add(key)
    await update($, done, list => [...list, key])
    if (res !== 'missing') {
      const n = await update($, count, c => c + 1)
      $.ui.status(`бэкап: ${plural(n)}`)
    }
  }
  return null
}

async function forFile($: EngineInterface, path: string): Promise<{ deny: string } | null> {
  return isImportant(path) ? backup($, [path]) : null
}

async function forCommand($: EngineInterface, command: string, shell: Shell): Promise<{ deny: string } | null> {
  const targets = writeTargets(command, shell)
  if (!targets.length) return null
  let full: string[]
  try {
    full = await resolveAll($, targets)
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err)
    $.ui.toast(`backup-guard: ${why}`, { timeoutMs: 10000 })
    return { deny: `backup-guard: ${why}, правку не пропускаю` }
  }
  return backup($, full)
}

export const register: Register = on => {
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => (await forFile($, e.file_path)) ?? next(e))
    .catch(($, e, next) => next.called ? next(e) : { deny: 'backup-guard: проверка упала, правку не пропускаю' })
  on('tool.call', { tool: 'Write' }, async ($, e, next) => (await forFile($, e.file_path)) ?? next(e))
    .catch(($, e, next) => next.called ? next(e) : { deny: 'backup-guard: проверка упала, правку не пропускаю' })
  on('tool.call', { tool: 'NotebookEdit' }, async ($, e, next) => (await forFile($, e.notebook_path)) ?? next(e))
    .catch(($, e, next) => next.called ? next(e) : { deny: 'backup-guard: проверка упала, правку не пропускаю' })
  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => (await forCommand($, e.command, 'PowerShell')) ?? next(e))
    .catch(($, e, next) => next.called ? next(e) : { deny: 'backup-guard: проверка упала, правку не пропускаю' })
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => (await forCommand($, e.command, 'Bash')) ?? next(e))
    .catch(($, e, next) => next.called ? next(e) : { deny: 'backup-guard: проверка упала, правку не пропускаю' })
}
