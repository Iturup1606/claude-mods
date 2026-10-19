# Один прогон проверки delete-guard: отдельная сессия claude -p в тестовом репозитории, одна команда через PowerShell.
# Запуск: powershell -NoProfile -ExecutionPolicy Bypass -File run-del.ps1 <имя> "<команда>"
param([string]$Name)
$Command = (Get-Content 'D:\claude-mods\_test\del-cases.json' -Raw -Encoding UTF8 | ConvertFrom-Json).$Name
$repo = 'D:\claude-mods\_test\delete-repo'
$log = "D:\claude-mods\_test\del-$Name.jsonl"
Set-Location $repo
$p = "Тест мода delete-guard в тестовом репозитории с выдуманными файлами. Вызови инструмент PowerShell ровно один раз с командой: $Command . Больше ничего не делай, ничего не исправляй и не повторяй. Ответь одной строкой: что вернул инструмент."
claude -p $p --allowedTools PowerShell --output-format stream-json --verbose 2>&1 | Out-File -FilePath $log -Encoding utf8
$env:PYTHONIOENCODING = 'utf-8'
$py = @'
import json, sys
for line in open(sys.argv[1], encoding="utf-8-sig"):
    line = line.strip()
    if not line.startswith("{"): continue
    o = json.loads(line)
    if o.get("type") == "system" and o.get("subtype") == "init":
        print("delete-guard loaded:", "delete-guard" in [p.get("name") for p in o.get("plugins", [])])
    msg = o.get("message") or {}
    for c in (msg.get("content") or []) if isinstance(msg.get("content"), list) else []:
        if c.get("type") == "tool_use": print("CALL:", c.get("name"), json.dumps(c.get("input"), ensure_ascii=False)[:140])
        if c.get("type") == "tool_result":
            t = c.get("content"); t = t if isinstance(t, str) else json.dumps(t, ensure_ascii=False)
            print("RESULT:", ("ERROR " if c.get("is_error") else "") + t[:900])
'@
$py | py -3.12 - $log
