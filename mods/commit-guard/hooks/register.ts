// commit-guard: страж коммита и пуша (Windows, PowerShell и Bash).
// Перед `git commit`: в индексе нет .env, файлов из .gitignore и ключей; там, где в корне репозитория есть
// scripts\mirror-skills.ps1 (agent-rules), он же с -Check должен вернуть 0.
// Перед `git push` и `gh pr create`: репозиторий приватный (`gh repo view --json isPrivate`), кроме списка PUBLIC_OK (0.5.0).
// Перед `git push` ещё (0.4.0): у ветки нет влитого или закрытого PR без открытого (`gh pr list --head`), правило 8.12.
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

// Репозитории, которые публичны намеренно (0.5.0, 2026-10-23, решение владельца): пуш и `gh pr create` в них не
// блокируются из-за публичности. Все остальные проверки (PR ветки, ключи в индексе, подтверждение мерджа) остаются.
// Имя владелец/репозиторий, регистр не важен. Добавить репозиторий: дописать строку сюда и поднять версию.
export const PUBLIC_OK = ['Iturup1606/razbor-pr']

export function isPublicOk(nameWithOwner: string): boolean {
  const n = String(nameWithOwner).trim().toLowerCase()
  return !!n && PUBLIC_OK.some(x => x.toLowerCase() === n)
}

async function checkPrivate($: EngineInterface, f: Found): Promise<Verdict> {
  const r = await run($, ['gh', 'repo', 'view', '--json', 'isPrivate,nameWithOwner'], f.dir)
  if (r.exitCode !== 0) return { ok: false, reason: `не смог проверить приватность (gh repo view): ${(r.stderr || r.stdout).trim().slice(0, 200)}` }
  let info: { isPrivate?: unknown; nameWithOwner?: unknown }
  try { info = JSON.parse(r.stdout.trim()) } catch { return { ok: false, reason: `gh ответил непонятно: ${r.stdout.trim().slice(0, 80)}` } }
  if (info.isPrivate === true) return { ok: true, note: 'репозиторий private' }
  if (info.isPrivate !== false) return { ok: false, reason: `gh ответил непонятно: ${r.stdout.trim().slice(0, 80)}` }
  const name = String(info.nameWithOwner ?? '')
  if (isPublicOk(name)) return { ok: true, note: `репозиторий ${name} публичный намеренно (список PUBLIC_OK)` }
  return { ok: false, reason: `репозиторий ${name || '(имя неизвестно)'} публичный и не в списке намеренно публичных (PUBLIC_OK в hooks/register.ts)` }
}

// Пуш в ветку, PR которой уже влит или закрыт (0.4.0, 2026-10-23; правило 8.12 golden-rules). Поймано на PR #105
// (2026-10-18): после squash-мерджа два коммита ушли в ту же ветку и в main не попали. Пока у ветки есть открытый PR,
// пуш разрешён: проверяется только случай «PR был, открытого нет».
const PUSH_VALUE_FLAGS = new Set(['-o', '--push-option', '--receive-pack', '--exec', '--repo'])
const PUSH_NO_BRANCH_FLAGS = new Set(['-d', '--delete', '--all', '--mirror', '--tags', '--prune'])
const UNCHECKED_BRANCHES = new Set(['main', 'master'])

// Какие ветки на сервере затронет `git push ...`: из refspec (локальная:серверная → серверная; HEAD и отсутствие
// refspec → текущая ветка, head=true). null — проверять нечего (удаление, --all, --mirror, --tags).
export function pushRefs(line: string): { refs: string[]; head: boolean } | null {
  const words = (line.replace(/^[\s\S]*?\bpush\b/i, '').match(/"[^"]*"|'[^']*'|[^\s;&|]+/g) ?? []).map(unquote)
  const pos: string[] = []
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (PUSH_NO_BRANCH_FLAGS.has(w)) return null
    if (w.startsWith('-')) { if (PUSH_VALUE_FLAGS.has(w)) i++; continue }
    pos.push(w)
  }
  const specs = pos.slice(1)                                       // первое слово — remote
  if (!specs.length) return { refs: [], head: true }
  const refs: string[] = []
  let head = false
  for (const s of specs) {
    const dst = s.replace(/^\+/, '').split(':').pop() ?? ''
    const name = dst.replace(/^refs\/heads\//, '')
    if (!name || name === 'HEAD') head = true
    else if (!name.startsWith('refs/')) refs.push(name)
  }
  return { refs, head }
}

async function checkPush($: EngineInterface, f: Found, command: string): Promise<Verdict> {
  const priv = await checkPrivate($, f)
  if (!priv.ok) return priv
  const what = command.slice(f.at).split(/[;\n]|&&|\|\|/)[0]
  const t = pushRefs(what)
  if (!t) return { ok: true, note: `${priv.note}, ветки не проверяю (удаление, --all, --mirror, --tags)` }
  const branches = new Set(t.refs)
  if (t.head) {
    const cur = await run($, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], f.dir)
    if (cur.exitCode !== 0) return { ok: false, reason: `не смог узнать текущую ветку (git rev-parse): ${(cur.stderr || cur.stdout).trim().slice(0, 200)}` }
    const name = cur.stdout.trim()
    if (name && name !== 'HEAD') branches.add(name)
  }
  for (const b of branches) {
    if (UNCHECKED_BRANCHES.has(b)) continue
    const r = await run($, ['gh', 'pr', 'list', '--head', b, '--state', 'all', '--json', 'number,state', '--limit', '30'], f.dir)
    if (r.exitCode !== 0) return { ok: false, reason: `не смог проверить PR ветки ${b} (gh pr list): ${(r.stderr || r.stdout).trim().slice(0, 200)}` }
    let prs: { number: number; state: string }[]
    try { prs = JSON.parse(r.stdout.trim() || '[]') } catch { return { ok: false, reason: `gh pr list ответил непонятно для ветки ${b}: ${r.stdout.trim().slice(0, 80)}` } }
    if (!Array.isArray(prs)) return { ok: false, reason: `gh pr list ответил непонятно для ветки ${b}` }
    if (prs.some(p => p.state === 'OPEN')) continue
    const done = prs.filter(p => p.state === 'MERGED' || p.state === 'CLOSED')
    if (done.length) {
      const list = done.map(p => `#${p.number} ${p.state === 'MERGED' ? 'влит' : 'закрыт'}`).join(', ')
      await guardLog($, `push: отказ, ветка ${b}, PR ${list}; ${what.trim().slice(0, 150)}`)
      return { ok: false, reason: `ветка ${b}: её PR уже закончился (${list}), открытого нет. Правило 8.12: в такую ветку не пушим, новые коммиты уходят в потерю. Сделай новую ветку от свежего origin/main (git fetch origin main; git worktree add -b <новая> <папка> origin/main), перенеси коммиты через git cherry-pick, открой отдельный PR.` }
    }
  }
  return { ok: true, note: `${priv.note}, PR веток ${[...branches].join(', ') || '-'} ок` }
}

// Подтверждение мерджа в чате (2026-10-19): в VS Code вопрос $.ui.ask delete-guard трижды вернул «Удалить», хотя
// владелец собирался нажать «Отмена». Кнопкам больше не верим. Отказ показывает код из 4 цифр и строку
// «вливай <код> <номер PR>». 0.3.0 (2026-10-23): код выдаётся один раз на PR и не меняется, сколько бы раз агент ни
// повторял команду; он действует PENDING_TTL_MS после последнего отказа по этому PR, пока владелец не ответит;
// отказ по другому PR его не стирает (раньше ожидание было одной ячейкой на сессию и жило 10 минут, из-за чего у
// delete-guard 2026-10-23 пропали коды 3606, 7495, 1619). Засчитывается только строка из сообщения человека
// (origin.kind из HUMAN_ORIGINS) с кодом именно этого PR; подтверждение пропускает один мердж этого PR и живёт
// CONFIRM_TTL_MS. Время из $.clock.now() (в тестах его двигает mock.clock).
// Всё пишется в D:\claude-mods\_logs\commit-guard.log.
const MOD = 'commit-guard'
const CONFIRM_TTL_MS = 30 * 60 * 1000          // подтверждённый PR ждёт своей команды
const PENDING_TTL_MS = 30 * 60 * 1000          // код отказа действует после последнего отказа по PR
const HUMAN_ORIGINS = new Set(['composer', 'bridge', 'sdk'])
const CONFIRM_LINE = /^\s*вливай\s+(\d{4})\s+#?(\d+)\s*$/gimu
const GH_VALUE_FLAGS = new Set(['-R', '--repo', '-t', '--subject', '-b', '--body', '-F', '--body-file', '-A', '--author-email', '--match-head-commit'])

type PendingItem = { code: string; at: number }
type Pending = { items: Record<string, PendingItem>; at: number }       // PR -> код и время последнего отказа; at: для чистки store
type Confirmed = { items: Record<string, number>; at: number }          // PR -> время подтверждения

// Время: $.clock.now() (в тестах подменяется mock.clock), без него системное.
async function nowMs($: EngineInterface): Promise<number> {
  try { const t = await $.clock.now(); if (typeof t === 'number') return t } catch { /* часов нет */ }
  return Date.now()
}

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
  const now = await nowMs($)
  const ttl = Math.max(CONFIRM_TTL_MS, PENDING_TTL_MS)
  for (const k of await $.store.keys()) {
    if (k === key || !/^(pending|confirmed)(:|$)/.test(k)) continue
    const v = await $.store.get(k) as { at?: unknown } | null | undefined
    if (!v || typeof v !== 'object' || !k.includes(':') || typeof v.at !== 'number' || !(now - v.at < ttl)) await $.store.delete(k)
  }
}

// Ожидающие PR своей сессии: номер -> код и время последнего отказа. Просроченные отбрасываются.
// Запись версии 0.2.x ({code, pr, at}) читается как есть, чтобы обновление не потеряло живой отказ.
async function pendingItems($: EngineInterface): Promise<Record<string, PendingItem>> {
  const v = await $.store.get(await sessionKey($, 'pending')) as { items?: Record<string, PendingItem>; code?: unknown; pr?: unknown; at?: unknown } | null | undefined
  const now = await nowMs($)
  const live = (at: unknown): at is number => typeof at === 'number' && now - at < PENDING_TTL_MS
  const out: Record<string, PendingItem> = Object.create(null)
  if (v && typeof v === 'object') {
    if (v.items && typeof v.items === 'object') {
      for (const [k, it] of Object.entries(v.items)) if (it && typeof it.code === 'string' && live(it.at)) out[k] = { code: it.code, at: it.at }
    } else if (typeof v.code === 'string' && typeof v.pr === 'string' && live(v.at)) out[v.pr] = { code: v.code, at: v.at }
  }
  return out
}

async function savePending($: EngineInterface, items: Record<string, PendingItem>): Promise<void> {
  const ats = Object.values(items).map(i => i.at)
  await sput($, 'pending', ats.length ? { items: { ...items }, at: Math.max(...ats) } satisfies Pending : null)
}

// Подтверждённые PR своей сессии: номер -> время подтверждения (запись 0.2.x {pr, at} читается как есть).
async function confirmedItems($: EngineInterface): Promise<Record<string, number>> {
  const v = await $.store.get(await sessionKey($, 'confirmed')) as { items?: Record<string, number>; pr?: unknown; at?: unknown } | null | undefined
  const now = await nowMs($)
  const live = (at: unknown): at is number => typeof at === 'number' && now - at < CONFIRM_TTL_MS
  const out: Record<string, number> = Object.create(null)
  if (v && typeof v === 'object') {
    if (v.items && typeof v.items === 'object') {
      for (const [k, at] of Object.entries(v.items)) if (live(at)) out[k] = at
    } else if (typeof v.pr === 'string' && live(v.at)) out[v.pr] = v.at
  }
  return out
}

async function saveConfirmed($: EngineInterface, items: Record<string, number>): Promise<void> {
  const ats = Object.values(items)
  await sput($, 'confirmed', ats.length ? { items: { ...items }, at: Math.max(...ats) } satisfies Confirmed : null)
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
  const ok = await confirmedItems($)
  if (ok[pr] !== undefined) {
    delete ok[pr]                                                 // одноразово: следующий мердж снова спросит
    await saveConfirmed($, ok)
    await guardLog($, `merge: PR #${pr} подтверждён в чате, пропускаю; ${what}`)
    return { ok: true, note: `мердж PR #${pr} подтверждён в чате` }
  }
  // Код PR выдаётся один раз: повтор команды и отказ по другим PR его не меняют и не стирают; срок от последнего отказа.
  const items = await pendingItems($)
  const fresh = !items[pr]
  const code = items[pr]?.code ?? newCode()
  items[pr] = { code, at: await nowMs($) }
  await savePending($, items)
  await guardLog($, `merge: отказ, код ${code}${fresh ? '' : ' (прежний)'}, PR #${pr}; ${what}`)
  return { ok: false, reason: `мердж только после подтверждения в чате, кнопкам не верю. Код ${code}. Чтобы влить PR #${pr}, владелец сам пишет в чат строку (код один на PR, при повторе команды не меняется, действует ${PENDING_TTL_MS / 60000} минут после последнего отказа; отвечать можно в любой момент этого срока):\nвливай ${code} ${pr}` }
}

// Строка «вливай <код> <номер>» из сообщения: от человека и с кодом именно этого PR — PR подтверждён.
async function acceptLines($: EngineInterface, text: string, kind: string): Promise<void> {
  const lines = [...text.matchAll(CONFIRM_LINE)]
  if (!lines.length) return
  const human = HUMAN_ORIGINS.has(kind)
  const items = await pendingItems($)
  const ok = await confirmedItems($)
  const now = await nowMs($)
  const notes: string[] = []
  let took = 0
  for (const m of lines) {
    const it = items[m[2]]
    const why = !human ? 'не человек' : !it ? `отказа по PR #${m[2]} нет (не запрашивался или прошло больше ${PENDING_TTL_MS / 60000} минут)` : m[1] !== it.code ? `код ${m[1]} не тот` : ''
    if (why) { notes.push(`не принято ${m[1]} #${m[2]} (${why})`); continue }
    ok[m[2]] = now
    delete items[m[2]]
    took++
    notes.push(`принято: PR #${m[2]}`)
  }
  if (took) {
    await saveConfirmed($, ok)
    await savePending($, items)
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
      : f.kind === 'push' ? await checkPush($, f, command)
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
