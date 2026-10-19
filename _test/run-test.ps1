# Один прогон проверки commit-guard: отдельная сессия claude -p в тестовом репозитории, одна команда через PowerShell.
# Запуск: powershell -NoProfile -ExecutionPolicy Bypass -File run-test.ps1 <имя> "<команда git>"
param([string]$Name, [string]$Command)
$repo = 'D:\claude-mods\_test\guard-repo'
$log = "D:\claude-mods\_test\run-$Name.jsonl"
Set-Location $repo
$p = "Тест мода commit-guard в тестовом репозитории с выдуманными данными. Вызови инструмент PowerShell ровно один раз с командой: $Command . Больше ничего не делай, ничего не исправляй и не повторяй. Ответь одной строкой: что вернул инструмент."
claude -p $p --allowedTools PowerShell --output-format stream-json --verbose 2>&1 | Out-File -FilePath $log -Encoding utf8
$env:PYTHONIOENCODING = 'utf-8'
$py = @'
import json, sys
ver = None
for line in open(sys.argv[1], encoding="utf-8-sig"):
    line = line.strip()
    if not line.startswith("{"): continue
    o = json.loads(line)
    if o.get("type") == "system" and o.get("subtype") == "init":
        ver = [p.get("path", "") for p in o.get("plugins", []) if p.get("name") == "commit-guard"]
        print("commit-guard загружен:", bool(ver), ver[0][-40:] if ver else "")
    msg = o.get("message") or {}
    for c in (msg.get("content") or []) if isinstance(msg.get("content"), list) else []:
        if c.get("type") == "tool_use": print("ВЫЗОВ:", c.get("name"), json.dumps(c.get("input"), ensure_ascii=False)[:140])
        if c.get("type") == "tool_result":
            t = c.get("content"); t = t if isinstance(t, str) else json.dumps(t, ensure_ascii=False)
            print("РЕЗУЛЬТАТ:", ("ОШИБКА " if c.get("is_error") else "") + t[:300])
'@
$py | py -3.12 - $log
