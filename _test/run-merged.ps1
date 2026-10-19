# Прогон проверки merged-cleanup: отдельная сессия claude -p в D:\claude-mods\_test\merged-repo.
# gh подменён заглушкой (gh-stub.ps1), ответ на диалог даёт тестовый плагин ask-answerer.
# Запуск: powershell -NoProfile -ExecutionPolicy Bypass -File run-merged.ps1 <имя> "<аргумент /merged>" "<кнопка>"
param([string]$Name, [string]$Arg, [string]$Answer)
$T = 'D:\claude-mods\_test'
$repo = "$T\merged-repo"
$env:MERGED_CLEANUP_GH_STUB = "$T\gh-stub.ps1"
$env:TEST_ASK_ANSWER = $Answer
$env:TEST_ASK_LOG = "$T\merged-ask-$Name.log"
if (Test-Path $env:TEST_ASK_LOG) { Clear-Content $env:TEST_ASK_LOG }
Set-Location $repo
$out = claude -p "/merged $Arg" --plugin-dir "$T\ask-answerer" 2>&1 | ForEach-Object { $_.ToString() }
"--- ответ команды /merged $Arg (кнопка: $Answer):"
$out
if ((Test-Path $env:TEST_ASK_LOG) -and (Get-Item $env:TEST_ASK_LOG).Length -gt 0) { "--- что показал диалог:"; Get-Content $env:TEST_ASK_LOG -Encoding UTF8 }
"--- состояние:"
"worktree: " + ((git -C $repo worktree list) -join ' || ')
"локальные ветки: " + ((git -C $repo branch --format='%(refname:short)') -join ', ')
"на сервере: " + (((git -C $repo ls-remote --heads origin) | ForEach-Object { ($_ -split 'refs/heads/')[1] }) -join ', ')
"changes.md, последняя строка: " + (Get-Content "$repo\changes.md" -Encoding UTF8 | Select-Object -Last 1)
