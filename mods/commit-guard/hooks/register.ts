// commit-guard: страж коммита и пуша (Windows, PowerShell и Bash).
// Перед `git commit`: в индексе нет .env, файлов из .gitignore и ключей; там, где в корне репозитория есть
// scripts\mirror-skills.ps1 (agent-rules), он же с -Check должен вернуть 0.
// Перед `git push` и `gh pr create`: репозиторий приватный (`gh repo view --json isPrivate`).
// `gh pr merge <номер>` идёт только после строки «вливай <код> <номер>» в чате. Внешние программы запускаются списком аргументов
// ($.process.run), без bash и sh. Сбой самой проверки блокирует команду (.catch), а не пропускает её.

import type { EngineInterface, Register } from 'claude-code'

type Kind = 'commit' | 'push' | 'pr-create' | 'merge'
type Found = { kind: Kind; at: number; dir?: string; line: string }
type Verdict = { ok: true; note: string } | { ok: false; reason: string }

const ARG = String.raw`(?:"[^"]*"|'[^']*'|[^\s;&|]+)`
// git [-C <папка>] [-c k=v] [--опции] commit|push
const GIT = new RegExp(String.raw`\bgit(?:\.exe)?((?:\s+(?:-C\s+${ARG}|-c\s+\S+|--[a-z-]+(?:=\S+)?))*)\s+(commit|push)\b`, 'gi')
const GH_PR = /\bgh(?:\.exe)?\s+pr\s+(create|merge)\b/gi
const GIT_ADD = /\bgit(?:\.exe)?(?:\s+-C\s+\S+)?\s+add\b/i
const CD = new RegExp(String.raw`(?:^|[;&|\n(]|&&)\s*(?:cd|chdir|Set-Location|sl|Push-Location|pushd)\s+(?:-(?:Literal)?Path\s+)?(${ARG})`, 'gi')

// Те же шаблоны ключей, что в правилах коммита проекта (AGENTS.md), плюс токены GitHub.
const KEYS = 'sk-[a-z0-9]{20,}|gh[pousr]_[a-z0-9]{20,}|api[_-]?key.{0,3}[:=].{0,3}[a-z0-9_-]{16,}|context_dev_api_key *= *[a-z0-9]'
const ENV_FILE = /(^|\/)\.env(\..+)?$/i
const ENV_OK = /(^|\/)\.env\.(example|sample|template|dist)$/i

const unquote = (s: string) => s.replace(/^["']|["']$/g, '')

// Что в команде: каждое вхождение, по порядку, с папкой, где оно выполнится.
export function scan(command: string): Found[] {
  const cds: { at: number; dir: string }[] = []
  for (const m of command.matchAll(CD)) cds.push({ at: m.index ?? 0, dir: unquote(m[1]) })
  const dirAt = (at: number, explicit?: string) =>
    explicit ?? [...cds].reverse().find(c => c.at < at)?.dir
  const found: Found[] = []
  for (const m of command.matchAll(GIT)) {
    const c = /-C\s+("[^"]*"|'[^']*'|[^\s;&|]+)/i.exec(m[1] ?? '')
    const at = m.index ?? 0
    found.push({ kind: m[2].toLowerCase() as Kind, at, dir: dirAt(at, c ? unquote(c[1]) : undefined), line: m[0].trim() })
  }
  for (const m of command.matchAll(GH_PR)) {
    const at = m.index ?? 0
    found.push({ kind: m[1].toLowerCase() === 'merge' ? 'merge' : 'pr-create', at, dir: dirAt(at), line: m[0].trim() })
  }
  return found.sort((a, b) => a.at - b.at)
}

async function run($: EngineInterface, argv: string[], dir?: string, timeoutMs = 60000) {
  return $.process.run(argv, { cwd: dir, timeoutMs })
}

async function checkCommit($: EngineInterface, f: Found, command: string): Promise<Verdict> {
  const before = command.slice(0, f.at)
  if (GIT_ADD.test(before) || /\s(-a|--all|-am)\b/.test(f.line + command.slice(f.at, f.at + 80))) {
    return { ok: false, reason: 'git add и commit в одной команде (или commit -a): страж не видит, что попадёт в коммит. Сначала git add отдельной командой, потом git commit.' }
  }
  const top = await run($, ['git', 'rev-parse', '--show-toplevel'], f.dir)
  if (top.exitCode !== 0) return { ok: true, note: 'не репозиторий git, пропускаю' }
  const root = top.stdout.trim()

  const staged = await run($, ['git', 'diff', '--cached', '--name-only', '--diff-filter=ACMR'], root)
  const envs = staged.stdout.split(/\r?\n/).filter(p => ENV_FILE.test(p) && !ENV_OK.test(p))
  if (envs.length) return { ok: false, reason: `в индексе файл .env: ${envs.join(', ')}` }

  const ignored = await run($, ['git', 'ls-files', '--cached', '--ignored', '--exclude-standard'], root)
  const ign = ignored.stdout.split(/\r?\n/).filter(Boolean)
  if (ign.length) return { ok: false, reason: `в индексе файлы из .gitignore: ${ign.slice(0, 5).join(', ')}${ign.length > 5 ? ` и ещё ${ign.length - 5}` : ''}` }

  const keys = await run($, ['git', 'grep', '--cached', '-I', '-n', '-i', '-E', KEYS], root)
  if (keys.exitCode === 0) {
    const where = keys.stdout.split(/\r?\n/).filter(Boolean).map(l => l.split(':').slice(0, 2).join(':'))
    return { ok: false, reason: `похоже на ключ в индексе: ${where.slice(0, 5).join(', ')}` }
  }
  if (keys.exitCode > 1) return { ok: false, reason: `git grep не отработал: ${keys.stderr.trim().slice(0, 200)}` }

  let note = 'индекс чист'
  const script = `${root}/scripts/mirror-skills.ps1`
  let hasMirror = false
  try { hasMirror = (await $.fs.stat(script)).kind === 'file' } catch { hasMirror = false }
  if (hasMirror) {
    // Вывод в UTF-8: иначе powershell.exe пишет в кодировке консоли (cp866), и русский текст причины ломается.
    const call = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; & '${script.replace(/'/g, "''")}' -Check; exit $LASTEXITCODE`
    const chk = await run($, ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', call], root, 180000)
    if (chk.exitCode !== 0) {
      const tail = (chk.stdout + chk.stderr).trim().split(/\r?\n/).slice(-4).join(' | ')
      return { ok: false, reason: `mirror-skills.ps1 -Check вернул ${chk.exitCode}: ${tail.slice(0, 400)}` }
    }
    note += ', -Check 0'
  }
  return { ok: true, note }
}

async function checkPrivate($: EngineInterface, f: Found): Promise<Verdict> {
  const r = await run($, ['gh', 'repo', 'view', '--json', 'isPrivate', '--jq', '.isPrivate'], f.dir)
  if (r.exitCode !== 0) return { ok: false, reason: `не смог проверить приватность (gh repo view): ${(r.stderr || r.stdout).trim().slice(0, 200)}` }
  const v = r.stdout.trim()
  if (v === 'true') return { ok: true, note: 'репозиторий private' }
  return { ok: false, reason: v === 'false' ? 'репозиторий публичный' : `gh ответил непонятно: ${v.slice(0, 80)}` }
}

// Подтверждение мерджа в чате (2026-10-19): в VS Code вопрос $.ui.ask delete-guard трижды вернул «Удалить», хотя
// владелец собирался нажать «Отмена». Кнопкам больше не верим. Отказ показывает одноразовый код из 4 цифр, новый
// на каждую попытку, и строку «вливай <код> <номер PR>». Засчитывается только строка из сообщения человека
// (origin.kind из HUMAN_ORIGINS) с кодом последнего отказа; подтверждение пропускает один мердж и живёт
// CONFIRM_TTL_MS. Всё пишется в D:\claude-mods\_logs\commit-guard.log.
const MOD = 'commit-guard'
const CONFIRM_TTL_MS = 10 * 60 * 1000
const HUMAN_ORIGINS = new Set(['composer', 'bridge', 'sdk'])
const CONFIRM_LINE = /^\s*вливай\s+(\d{4})\s+#?(\d+)\s*$/gimu
const GH_VALUE_FLAGS = new Set(['-R', '--repo', '-t', '--subject', '-b', '--body', '-F', '--body-file', '-A', '--author-email', '--match-head-commit'])

type Pending = { code: string; pr: string; at: number }

function newCode(): string {
  return String(Math.floor(Math.random() * 10000)).padStart(4, '0')
}

// Номер PR из `gh pr merge <номер|ссылка> ...`; ветка или пусто — null.
export function prNumber(line: string): string | null {
  const words = (line.replace(/^[\s\S]*?\bmerge\b/i, '').match(/"[^"]*"|'[^']*'|[^\s;&|]+/g) ?? [])
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (w.startsWith('-')) { if (GH_VALUE_FLAGS.has(w)) i++; continue }
    const m = /^#?(\d+)$/.exec(w) ?? /\/pull\/(\d+)/.exec(w)
    return m ? m[1] : null
  }
  return null
}

// Ожидание и подтверждение — свои у каждой сессии (0.2.1): $.store общий для всех сессий, и 19.10.2026 отказ
// другой сессии вытеснил ожидающий отказ delete-guard (delete-guard.log 11:16). Ключ: <имя>:<id сессии>.
async function sessionKey($: EngineInterface, name: string): Promise<string> {
  let id = 'без-id'
  try { id = await $.session.id() } catch { /* в тестах без подмены id нет */ }
  return `${name}:${id}`
}

// Запись своей сессии; заодно стирает пустые и просроченные записи всех сессий и общие ключи 0.2.0.
async function sput($: EngineInterface, name: string, value: unknown): Promise<void> {
  const key = await sessionKey($, name)
  if (value === null) await $.store.delete(key)
  else await $.store.set(key, value)
  const now = Date.now()
  for (const k of await $.store.keys()) {
    if (k === key || !/^(pending|confirmed)(:|$)/.test(k)) continue
    const v = await $.store.get(k) as { at?: unknown } | null | undefined
    if (!v || typeof v !== 'object' || !k.includes(':') || typeof v.at !== 'number' || !(now - v.at < CONFIRM_TTL_MS)) await $.store.delete(k)
  }
}

async function readStore<T>($: EngineInterface, key: string): Promise<T | null> {
  const v = await $.store.get(await sessionKey($, key)) as (T & { at: number }) | null | undefined
  return v && typeof v === 'object' && Date.now() - v.at < CONFIRM_TTL_MS ? { ...v } : null
}

async function guardLog($: EngineInterface, line: string) {
  let surf = '?'
  try { surf = (await $.session.surfaces()).join(',') || 'нет' } catch { /* в тестах поверхностей нет */ }
  const text = `${new Date().toISOString()} [${surf}] ${line}\r\n`
  const ps = "[Console]::InputEncoding = [Text.Encoding]::UTF8; New-Item -ItemType Directory -Force -Path 'D:\\claude-mods\\_logs' | Out-Null; " +
    `[Console]::In.ReadToEnd() | Add-Content -LiteralPath 'D:\\claude-mods\\_logs\\${MOD}.log' -Encoding UTF8 -NoNewline`
  try { await $.process.run(['powershell.exe', '-NoProfile', '-Command', ps], { stdin: text, timeoutMs: 15000 }) } catch { /* журнал не обязателен */ }
}

async function checkMerge($: EngineInterface, f: Found, command: string): Promise<Verdict> {
  const what = command.slice(f.at).split(/[;\n]|&&|\|\|/)[0].trim().slice(0, 200)
  const pr = prNumber(what)
  if (!pr) {
    await guardLog($, `merge: отказ, в команде нет номера PR; ${what}`)
    return { ok: false, reason: 'в команде нет номера PR: напиши gh pr merge <номер>, тогда спрошу подтверждение' }
  }
  const ok = await readStore<{ pr: string; at: number }>($, 'confirmed')
  if (ok && ok.pr === pr) {
    await sput($, 'confirmed', null)                              // одноразово: следующий мердж снова спросит
    await guardLog($, `merge: PR #${pr} подтверждён в чате, пропускаю; ${what}`)
    return { ok: true, note: `мердж PR #${pr} подтверждён в чате` }
  }
  const code = newCode()
  await sput($, 'pending', { code, pr, at: Date.now() } satisfies Pending)
  await guardLog($, `merge: отказ, код ${code}, PR #${pr}; ${what}`)
  return { ok: false, reason: `мердж только после подтверждения в чате, кнопкам не верю. Код ${code}. Чтобы влить PR #${pr}, владелец сам пишет в чат строку (код действует только для этого отказа):\nвливай ${code} ${pr}` }
}

// Строка «вливай <код> <номер>» из сообщения: с кодом последнего отказа и от человека — PR подтверждён.
async function acceptLines($: EngineInterface, text: string, kind: string): Promise<void> {
  const lines = [...text.matchAll(CONFIRM_LINE)]
  if (!lines.length) return
  const human = HUMAN_ORIGINS.has(kind)
  const p = await readStore<Pending>($, 'pending')
  const notes: string[] = []
  for (const m of lines) {
    const why = !human ? 'не человек' : !p ? 'нет ожидающего отказа' : m[1] !== p.code ? `код ${m[1]} не тот` : m[2] !== p.pr ? `в отказе PR #${p.pr}, а не #${m[2]}` : ''
    if (why || !p) { notes.push(`не принято ${m[1]} #${m[2]} (${why})`); continue }
    await sput($, 'confirmed', { pr: p.pr, at: Date.now() })
    await sput($, 'pending', null)
    notes.push(`принято: PR #${p.pr}`)
    break
  }
  await guardLog($, `чат (origin ${kind}): ${notes.join('; ')}`.slice(0, 600))
}

async function guard($: EngineInterface, command: string): Promise<Verdict | null> {
  const found = scan(command)
  if (!found.length) return null
  const notes: string[] = []
  for (const f of found) {
    const v = f.kind === 'commit' ? await checkCommit($, f, command)
      : f.kind === 'merge' ? await checkMerge($, f, command)
      : await checkPrivate($, f)
    if (!v.ok) return { ok: false, reason: `${f.kind}: ${v.reason}` }
    notes.push(`${f.kind}: ${v.note}`)
  }
  return { ok: true, note: notes.join('; ') }
}

// Отказ с причиной или null, когда команду можно пускать; заодно строка статуса и всплывашка.
async function gate($: EngineInterface, command: string): Promise<{ deny: string } | null> {
  const v = await guard($, command)
  if (v === null) return null
  if (!v.ok) {
    $.ui.status(`commit-guard: стоп, ${v.reason.slice(0, 90)}`)
    $.ui.toast(`commit-guard остановил команду: ${v.reason}`, { timeoutMs: 8000 })
    return { deny: `commit-guard: ${v.reason}` }
  }
  $.ui.status(`commit-guard: ок (${v.note})`)
  return null
}

export const register: Register = on => {
  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => (await gate($, e.command)) ?? next(e))
    .catch(($, e, next) => next.called ? next(e) : { deny: 'commit-guard: проверка упала, команду не пропускаю' })
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => (await gate($, e.command)) ?? next(e))
    .catch(($, e, next) => next.called ? next(e) : { deny: 'commit-guard: проверка упала, команду не пропускаю' })
  // Строки «вливай <код> <номер>» из сообщения человека. Сообщение не меняет; сбой здесь не мешает сообщению дойти.
  on('prompt.submit', async ($, e, next) => {
    await acceptLines($, e.text, e.origin?.kind ?? 'нет')
    return next(e)
  }).catch(($, e, next) => next(e))
}
