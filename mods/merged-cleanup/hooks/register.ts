// merged-cleanup: уборка после мерджа, слэш-команда /merged <номер PR> (Windows, без bash и sh).
// 1) gh pr view: PR в статусе MERGED, иначе ничего не трогает. 2) Ветка PR, её worktree, влита ли в main
// (предок origin/<base> или все её изменения уже есть в origin/<base>, как после squash). 3) Итог: что удалится,
// сколько файлов и вес, код и строка подтверждения для чата. 4) После строки с кодом удаляет. Журнал пишется только
// для agent-rules: строка в D:\MyProject\skill-audit\changes.md в формате этого файла. Agent-rules — это origin
// github.com/Iturup1606/agent-rules и scripts/mirror-skills.ps1 в коммите (так узнаются и его worktree в других
// папках). В других репозиториях журнал не пишется и ничего не спрашивается; новых changes.md мод не создаёт.
// Никогда не удаляет текущую ветку, main (и базовую ветку PR), ветки с незакоммиченными или невлитыми изменениями.
// Удаления идут из самого мода через $.process.run, а не через инструменты PowerShell и Bash, поэтому delete-guard
// второй раз не спрашивает: подтверждение здесь своё. gh для тестов подменяется переменной MERGED_CLEANUP_GH_STUB
// (путь к заглушке .ps1); без неё вызывается настоящий gh.

import type { EngineInterface, Register } from 'claude-code'

type Run = { exitCode: number; stdout: string; stderr: string }
type Pr = { state: string; headRefName: string; baseRefName: string; mergedAt?: string; title?: string; url?: string; mergeCommit?: { oid?: string } | null }

const JOURNAL = 'D:\\MyProject\\skill-audit\\changes.md'
const AGENT_RULES_REMOTE = /github\.com[:/]Iturup1606\/agent-rules(\.git)?\/?$/i

async function sh($: EngineInterface, argv: string[], cwd?: string, timeoutMs = 60000): Promise<Run> {
  try {
    const r = await $.process.run(argv, { cwd, timeoutMs })
    return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr }
  } catch (err) {
    return { exitCode: -1, stdout: '', stderr: err instanceof Error ? err.message : String(err) }
  }
}

async function git($: EngineInterface, cwd: string, args: string[]): Promise<Run> {
  return sh($, ['git', '-C', cwd, ...args])
}

async function gh($: EngineInterface, cwd: string, args: string[]): Promise<Run> {
  const stub = await $.env.get('MERGED_CLEANUP_GH_STUB')
  return stub
    ? sh($, ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', stub, ...args], cwd)
    : sh($, ['gh', ...args], cwd)
}

const short = (s: string, n = 200) => s.trim().replace(/\s+/g, ' ').slice(0, n)

function size(bytes: number): string {
  const u = ['Б', 'КБ', 'МБ', 'ГБ']
  let n = bytes, k = 0
  while (n >= 1024 && k < u.length - 1) { n /= 1024; k++ }
  return `${k === 0 ? n : n.toFixed(1).replace(/\.0$/, '').replace('.', ',')} ${u[k]}`
}

function plural(n: number): string {
  const d10 = n % 10, d100 = n % 100
  return `${n} ${d10 === 1 && d100 !== 11 ? 'файл' : d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14) ? 'файла' : 'файлов'}`
}

// Число файлов и вес папки: PowerShell с выводом в UTF-8.
async function folderSize($: EngineInterface, path: string): Promise<{ files: number; bytes: number } | null> {
  const lit = JSON.stringify(path).replace(/'/g, "''")
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    `$p = ConvertFrom-Json '${lit}'`,
    "$f = @(Get-ChildItem -LiteralPath $p -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\\\\\.git(\\\\|$)' })",
    "ConvertTo-Json -Compress @{ files = $f.Count; bytes = [long](($f | Measure-Object Length -Sum).Sum) }",
  ].join('\n')
  const r = await sh($, ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script])
  if (r.exitCode !== 0) return null
  try { const o = JSON.parse(r.stdout.trim()); return { files: Number(o.files) || 0, bytes: Number(o.bytes) || 0 } } catch { return null }
}

// Влита ли ветка: её вершина — предок origin/<base>, либо все файлы, которые она меняла, в origin/<base> такие же.
async function mergedInto($: EngineInterface, root: string, tip: string, base: string): Promise<{ ok: boolean; why: string }> {
  if ((await git($, root, ['merge-base', '--is-ancestor', tip, base])).exitCode === 0) return { ok: true, why: 'вершина входит в ' + base }
  const mb = await git($, root, ['merge-base', tip, base])
  if (mb.exitCode !== 0) return { ok: false, why: `нет общей истории с ${base}` }
  const files = (await git($, root, ['diff', '--name-only', mb.stdout.trim(), tip])).stdout.split(/\r?\n/).filter(Boolean)
  if (!files.length) return { ok: true, why: 'ветка ничего не меняла' }
  const same = await git($, root, ['diff', '--quiet', tip, base, '--', ...files])
  if (same.exitCode === 0) return { ok: true, why: `все изменения ветки уже в ${base} (squash)` }
  const diff = (await git($, root, ['diff', '--name-only', tip, base, '--', ...files])).stdout.split(/\r?\n/).filter(Boolean)
  return { ok: false, why: `в ветке есть изменения, которых нет в ${base}: ${diff.slice(0, 5).join(', ')}${diff.length > 5 ? ` и ещё ${diff.length - 5}` : ''}` }
}

// Agent-rules: origin на github.com/Iturup1606/agent-rules и scripts/mirror-skills.ps1 в коммите (HEAD).
// Имя папки не используется: worktree agent-rules лежат в других папках.
export async function isAgentRules($: EngineInterface, root: string): Promise<boolean> {
  const url = (await git($, root, ['remote', 'get-url', 'origin'])).stdout.trim()
  if (!AGENT_RULES_REMOTE.test(url)) return false
  const tracked = await git($, root, ['ls-tree', '--name-only', 'HEAD', 'scripts/mirror-skills.ps1'])
  return tracked.exitCode === 0 && tracked.stdout.trim() === 'scripts/mirror-skills.ps1'
}

// Строка в журнал D:\MyProject\skill-audit\changes.md (UTF-8 без BOM, CRLF). Файла нет — не создаёт.
async function appendJournal($: EngineInterface, row: string): Promise<string> {
  const exists = (await sh($, ['powershell.exe', '-NoProfile', '-Command', `Test-Path -LiteralPath '${JOURNAL}' -PathType Leaf`])).stdout.trim() === 'True'
  if (!exists) return `журнала ${JOURNAL} нет, не создавал. Строка для записи: ${row}`
  const lit = JSON.stringify({ path: JOURNAL, text: row + '\r\n' }).replace(/'/g, "''")
  const r = await sh($, ['powershell.exe', '-NoProfile', '-Command', `$a = ConvertFrom-Json '${lit}'; [IO.File]::AppendAllText($a.path, $a.text, (New-Object Text.UTF8Encoding($false)))`])
  return r.exitCode === 0 ? `строка записана в ${JOURNAL}` : `строку в журнал записать не удалось: ${short(r.stderr)}. Строка: ${row}`
}

// Подтверждение в чате (2026-10-19): в VS Code вопрос $.ui.ask delete-guard трижды вернул «Удалить», хотя владелец
// собирался нажать «Отмена». Кнопкам больше не верим. /merged показывает, что удалится, одноразовый код из 4 цифр
// (новый на каждый запуск) и строку «удаляй ветку <код> <имя>» («… и на сервере» — ещё и ветку на origin).
// Засчитывается только строка из сообщения человека (origin.kind из HUMAN_ORIGINS) с кодом последнего запуска;
// тогда мод сам ставит /merged <номер> в очередь, и тот удаляет, проверив всё заново. Подтверждение одноразовое
// и живёт CONFIRM_TTL_MS. Всё пишется в D:\claude-mods\_logs\merged-cleanup.log.
const MOD = 'merged-cleanup'
const CONFIRM_TTL_MS = 10 * 60 * 1000
const HUMAN_ORIGINS = new Set(['composer', 'bridge', 'sdk'])
const CONFIRM_LINE = /^\s*удаляй\s+ветку\s+(\d{4})\s+(\S+?)(\s+и\s+на\s+сервере)?\s*$/gimu

type Pending = { code: string; pr: string; branch: string; remote: boolean; at: number }
type Confirmed = { pr: string; branch: string; remote: boolean; at: number }

const norm = (s: string) => s.trim().replace(/^['"«]+|['"»]+$/g, '').toLowerCase()

function newCode(): string {
  return String(Math.floor(Math.random() * 10000)).padStart(4, '0')
}

// Ожидание и подтверждение — свои у каждой сессии (0.3.1): $.store общий для всех сессий, и 19.10.2026 отказ
// другой сессии вытеснил ожидающий отказ delete-guard (delete-guard.log 11:16). Ключ: <имя>:<id сессии>.
async function sessionKey($: EngineInterface, name: string): Promise<string> {
  let id = 'без-id'
  try { id = await $.session.id() } catch { /* в тестах без подмены id нет */ }
  return `${name}:${id}`
}

// Запись своей сессии; заодно стирает пустые и просроченные записи всех сессий и общие ключи 0.3.0.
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

async function readStore<T extends { at: number }>($: EngineInterface, key: string): Promise<T | null> {
  const v = await $.store.get(await sessionKey($, key)) as T | null | undefined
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

// Вся уборка; возвращает текст для переписки.
async function cleanup($: EngineInterface, args: string): Promise<string> {
  const num = args.trim().replace(/^#/, '')
  if (!/^\d+$/.test(num)) return 'Укажи номер PR: /merged <номер>, например /merged 99.'
  const top = await sh($, ['git', 'rev-parse', '--show-toplevel'])
  if (top.exitCode !== 0) return 'Здесь не репозиторий git: открой сессию в папке репозитория.'
  const root = top.stdout.trim()

  const view = await gh($, root, ['pr', 'view', num, '--json', 'state,headRefName,baseRefName,mergedAt,title,url,mergeCommit'])
  if (view.exitCode !== 0) return `Не смог прочитать PR #${num} через gh: ${short(view.stderr || view.stdout)}. Ничего не трогал.`
  let pr: Pr
  try { pr = JSON.parse(view.stdout) as Pr } catch { return `gh ответил непонятно: ${short(view.stdout)}. Ничего не трогал.` }
  if (pr.state !== 'MERGED') return `PR #${num} в статусе ${pr.state}, не MERGED. Ничего не трогал.`

  const branch = pr.headRefName, baseName = pr.baseRefName || 'main'
  await git($, root, ['fetch', 'origin', '--prune'])
  const base = `origin/${baseName}`
  const current = (await git($, root, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim()
  const localTip = await git($, root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
  const remoteHas = (await git($, root, ['ls-remote', '--heads', 'origin', branch])).stdout.trim() !== ''
  const remoteTip = remoteHas ? (await git($, root, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`])).stdout.trim() : ''
  const wtList = (await git($, root, ['worktree', 'list', '--porcelain'])).stdout.split(/\r?\n\r?\n/)
  const wtBlock = wtList.find(b => b.split(/\r?\n/).includes(`branch refs/heads/${branch}`))
  const wtPath = wtBlock ? wtBlock.split(/\r?\n/)[0].replace(/^worktree /, '').replace(/\//g, '\\') : ''
  const isMainWt = wtBlock !== undefined && wtBlock === wtList[0]

  const refuse: string[] = []
  let mergedWhy = ''
  const lines: string[] = [`PR #${num} «${pr.title ?? ''}» смерджен ${pr.mergedAt ?? ''}, ветка ${branch} → ${baseName}.`]
  if (branch === current) refuse.push(`ветка ${branch} сейчас текущая в ${root}`)
  if ([baseName, 'main', 'master'].includes(branch)) refuse.push(`ветку ${branch} (основную) мод не удаляет`)
  if (isMainWt) refuse.push(`ветка ${branch} открыта в основной папке репозитория`)
  if (wtPath) {
    const st = await git($, wtPath, ['status', '--porcelain'])
    const dirty = st.stdout.split(/\r?\n/).filter(Boolean)
    if (st.exitCode !== 0) refuse.push(`worktree ${wtPath}: состояние не прочитать`)
    else if (dirty.length) refuse.push(`в worktree ${wtPath} незакоммиченные изменения: ${dirty.length}`)
  }
  const tip = localTip.exitCode === 0 ? localTip.stdout.trim() : remoteTip
  if (!tip) refuse.push(`ветки ${branch} нет ни локально, ни на сервере`)
  else {
    const m = await mergedInto($, root, tip, base)
    if (!m.ok) refuse.push(`ветка ${branch} не влита: ${m.why}`)
    else { lines.push(`Влита: ${m.why}.`); mergedWhy = m.why }
    if (localTip.exitCode === 0 && remoteTip && localTip.stdout.trim() !== remoteTip) {
      const ahead = await mergedInto($, root, localTip.stdout.trim(), base)
      if (!ahead.ok) refuse.push(`локальная ветка ${branch} отличается от серверной и не влита`)
    }
  }
  if (refuse.length) return [...lines, 'Ничего не удаляю:', ...refuse.map(r => `- ${r}`)].join('\n')

  const what: string[] = []
  if (wtPath) {
    const s = await folderSize($, wtPath)
    what.push(`- worktree ${wtPath}: ${s ? `${plural(s.files)}, ${size(s.bytes)}` : 'размер не посчитать'}`)
  }
  if (localTip.exitCode === 0) what.push(`- локальная ветка ${branch} (вершина ${tip.slice(0, 7)})`)
  if (remoteHas) what.push(`- ветка ${branch} на сервере origin (по желанию)`)
  if (!what.length) return [...lines, 'Удалять нечего: ни worktree, ни ветки уже нет.'].join('\n')

  const ok = await readStore<Confirmed>($, 'confirmed')
  if (!ok || ok.pr !== num || ok.branch !== norm(branch)) {
    const code = newCode()
    await sput($, 'pending', { code, pr: num, branch: norm(branch), remote: remoteHas, at: Date.now() } satisfies Pending)
    await guardLog($, `/merged ${num}: код ${code}, ждёт подтверждения в чате`)
    return [...lines, 'Будет удалено:', ...what,
      `Ничего не удалял: удаление только после подтверждения в чате, кнопкам не верю. Код ${code}.`,
      'Чтобы удалить, владелец сам пишет в чат одну строку (код действует только для этого запуска):',
      `удаляй ветку ${code} ${branch}`,
      ...(remoteHas ? [`удаляй ветку ${code} ${branch} и на сервере`, '(вторая строка удаляет ещё и ветку на сервере origin)'] : [])].join('\n')
  }
  await sput($, 'confirmed', null)                                  // одноразово: следующий /merged снова спросит
  const withRemote = ok.remote && remoteHas
  await guardLog($, `/merged ${num}: подтверждено в чате${withRemote ? ' (и на сервере)' : ''}, удаляю`)

  const done: string[] = [], failed: string[] = []
  if (wtPath) {
    const r = await git($, root, ['worktree', 'remove', wtPath])
    ;(r.exitCode === 0 ? done : failed).push(r.exitCode === 0 ? `worktree ${wtPath}` : `worktree ${wtPath}: ${short(r.stderr)}`)
  }
  if (localTip.exitCode === 0 && !failed.length) {
    const r = await git($, root, ['branch', '-D', branch])        // влитость проверена выше; -d не узнаёт squash
    ;(r.exitCode === 0 ? done : failed).push(r.exitCode === 0 ? `ветка ${branch} локально` : `ветка ${branch}: ${short(r.stderr)}`)
  }
  if (withRemote && !failed.length) {
    const r = await git($, root, ['push', 'origin', '--delete', branch])
    ;(r.exitCode === 0 ? done : failed).push(r.exitCode === 0 ? `ветка ${branch} на сервере` : `ветка ${branch} на сервере: ${short(r.stderr)}`)
  }
  const rootWin = root.replace(/\//g, '\\')
  const undo = `git -C ${rootWin} branch ${branch} ${tip}` + (wtPath ? `; git -C ${rootWin} worktree add ${wtPath} ${branch}` : '')
  const result = [...lines, `Удалено: ${done.join(', ') || 'ничего'}.`, ...(failed.length ? [`Не удалось: ${failed.join('; ')}.`] : []), `Вернуть: ${undo}.`]
  if (!done.length || !(await isAgentRules($, root))) return result.join('\n')

  // Журнал agent-rules: та же форма, что у записей об уборке после мерджа в D:\MyProject\skill-audit\changes.md.
  const stamp = (await sh($, ['powershell.exe', '-NoProfile', '-Command', "Get-Date -Format 'yyyy-MM-dd HH:mm'"])).stdout.trim()
  const when = (pr.mergedAt ?? '').replace(/^(\d{4}-\d\d-\d\d)T(\d\d:\d\d).*$/, '$1 $2 UTC')
  const commit = pr.mergeCommit?.oid ? `, коммит ${pr.mergeCommit.oid.slice(0, 7)}` : ''
  const cell = (s: string) => s.replace(/\|/g, '/').replace(/\r?\n/g, ' ')
  const row = `| ${stamp} | merged | ${cell(`PR #${num} смерджен (${when}${commit}), ${mergedWhy}; удалены ${done.join(', ')} (вершина ${tip.slice(0, 7)})${failed.length ? `; не удалось: ${failed.join('; ')}` : ''}`)} | /merged после проверки MERGED и влитости | ${cell(`git -C ${rootWin} branch ${branch} ${tip.slice(0, 7)} (пока коммит не вычищен сборщиком мусора)${wtPath ? `; git -C ${rootWin} worktree add ${wtPath} ${branch}` : ''}; содержимое возвращать не нужно: оно в ${baseName}`)} |`
  return [...result, await appendJournal($, row)].join('\n')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'merged', description: 'Уборка после мерджа: /merged <номер PR> удаляет worktree и ветку, если PR смерджен и ветка влита' })
    return next(e)
  })
  on('command.run', { command: 'merged' }, async ($, e) => ({ text: await cleanup($, e.args) }))
  // Строка «удаляй ветку <код> <имя>» из сообщения человека: подтверждает и ставит /merged <номер> в очередь
  // (после возврата хука: внутри хука, которого ждёт ход, $.command.run отклоняется). Сообщение не меняет.
  on('prompt.submit', async ($, e, next) => {
    const pr = await acceptLines($, e.text, e.origin?.kind ?? 'нет')
    if (!pr) return next(e)
    try {
      $.clock.after(0, () => { void $.command.run({ command: 'merged', args: pr }).catch(err => guardLog($, `/merged ${pr}: не запустился (${String(err).slice(0, 160)})`)) })
    } catch (err) {
      await guardLog($, `/merged ${pr}: таймер не поставлен (${String(err).slice(0, 160)})`)
    }
    return next({ ...e, context: [...(e.context ?? []), `merged-cleanup: подтверждение принято, /merged ${pr} запущен заново и удалит то, что показал.`] })
  }).catch(($, e, next) => next(e))
}

// Строки подтверждения из сообщения; номер PR, если подтверждение принято, иначе null.
async function acceptLines($: EngineInterface, text: string, kind: string): Promise<string | null> {
  const lines = [...text.matchAll(CONFIRM_LINE)]
  if (!lines.length) return null
  const human = HUMAN_ORIGINS.has(kind)
  const p = await readStore<Pending>($, 'pending')
  const notes: string[] = []
  for (const m of lines) {
    const why = !human ? 'не человек' : !p ? 'нет ожидающего запуска' : m[1] !== p.code ? `код ${m[1]} не тот` : norm(m[2]) !== p.branch ? `в запуске ветка ${p.branch}` : ''
    if (why || !p) { notes.push(`не принято ${m[1]} ${m[2]} (${why})`); continue }
    const remote = Boolean(m[3]) && p.remote
    await sput($, 'confirmed', { pr: p.pr, branch: p.branch, remote, at: Date.now() } satisfies Confirmed)
    await sput($, 'pending', null)
    await guardLog($, `чат (origin ${kind}): принято, PR #${p.pr}, ветка ${p.branch}${remote ? ' и на сервере' : ''}`)
    return p.pr
  }
  await guardLog($, `чат (origin ${kind}): ${notes.join('; ')}`.slice(0, 600))
  return null
}
