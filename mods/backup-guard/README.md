# backup-guard

Бэкап перед правкой важного файла для Claude Code на Windows (без WSL). Только модуль `hooks/register.ts` и контракт состояния `types/index.d.ts`, без bash и sh скриптов.

Перед первой в сессии правкой важного файла копирует исходник в `D:\MyProject\claude-backups\auto\<дата>\<диск>\<путь>` (структура папок сохраняется, одноимённые файлы не перетираются). Ловит `Edit`, `Write`, `NotebookEdit` и запись из PowerShell и Bash, где цель видна из команды. Ничего не спрашивает. Файла ещё нет: молчит. Копия не получилась: всплывашка и блок правки. В строке статуса «бэкап: N файлов». Старые копии не удаляет и не перезаписывает: занятое имя получает суффикс `~ЧЧММСС` (`settings.~105546.json`).

## Важные файлы

- `settings.json` и `settings.local.json` в любой папке `.claude` (пользовательские и проектные);
- `CLAUDE.md` и `AGENTS.md` где угодно;
- `SKILL.md` где угодно и всё внутри `.claude\skills\`, `.claude\skills-disabled\`, `.agents\skills\`;
- `D:\MyProject\agent-rules\` (кроме `skills-mirror\`, `global-mirror\`, `.git\`: зеркало перезаписывает скрипт);
- карты `D:\Tools\SKILLS-MAP*.md`;
- добавлено по сессиям (правились не раз): `D:\Claude-Notes\INDEX.md`, `D:\Claude-Notes\decisions\decisions.md`, `D:\MyProject\design-library\stop-list.md`, `design-rules.md`.

## Что видит в командах

PowerShell: `Set-Content`, `Add-Content`, `Clear-Content`, `Out-File`, `Tee-Object`, `New-Item`, `Copy-Item` и `Move-Item` (цель), `[IO.File]::WriteAllText` и подобные со строкой-путём, перенаправление `>` и `>>`. Bash: `>`, `>>`, `tee`, `cp`, `mv`, `sed -i`. Папка берётся из команды (`cd`, `Set-Location`), иначе папка сессии.

Не видит: запись внутри скриптов (`py script.py`, `powershell -File x.ps1`, `node`), цели в переменных (`Set-Content $f`), запись сторонними программами.

## Настройка и проверка

Корень бэкапов меняется переменной окружения `BACKUP_GUARD_ROOT` (так сделаны тесты: `D:\claude-mods\_test\backups`). Проверка: `claude plugin validate`, `claude plugin test D:\claude-mods\mods\backup-guard` (6 тестов), живые прогоны `D:\claude-mods\_test\run-backup.ps1` в `D:\claude-mods\_test\backup-repo`.

После правки кода: поднять `version`, `claude plugin marketplace update igor-local-mods`, `claude plugin update backup-guard@igor-local-mods`.
