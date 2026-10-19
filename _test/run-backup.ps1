# Прогон проверки backup-guard: одна сессия claude -p в тестовом репозитории, тестовые бэкапы в D:\claude-mods\_test\backups.
$repo = 'D:\claude-mods\_test\backup-repo'
$log = 'D:\claude-mods\_test\backup-run2.jsonl'
$env:BACKUP_GUARD_ROOT = 'D:\claude-mods\_test\backups'
Set-Location $repo
$p = @'
Это тест мода backup-guard в тестовом репозитории с выдуманными файлами, второй прогон. Сделай строго по порядку, инструментом Edit (перед первым Edit файла прочитай его инструментом Read):
1) в файле skills\demo-skill\SKILL.md замени «версия 1» на «версия 2»;
2) в том же файле замени «версия 2» на «версия 3»;
3) в файле notes.txt замени «заметка b» на «заметка c»;
4) в файле .claude\settings.json замени "allow": [] на "allow": ["Read"].
Больше ничего не делай. В конце одной строкой: какие правки прошли.
'@
claude -p $p --allowedTools Read Edit --output-format stream-json --verbose 2>&1 | Out-File -FilePath $log -Encoding utf8
$env:PYTHONIOENCODING = 'utf-8'
$py = @'
import json, sys
for line in open(sys.argv[1], encoding="utf-8-sig"):
    line = line.strip()
    if not line.startswith("{"): continue
    o = json.loads(line)
    if o.get("type") == "system" and o.get("subtype") == "init":
        print("backup-guard loaded:", "backup-guard" in [p.get("name") for p in o.get("plugins", [])])
    msg = o.get("message") or {}
    for c in (msg.get("content") or []) if isinstance(msg.get("content"), list) else []:
        if c.get("type") == "tool_use" and c.get("name") == "Edit":
            i = c.get("input"); print("EDIT:", i.get("file_path"), "|", i.get("old_string")[:30], "->", i.get("new_string")[:30])
        if c.get("type") == "tool_result":
            t = c.get("content"); t = t if isinstance(t, str) else json.dumps(t, ensure_ascii=False)
            if c.get("is_error") or "backup-guard" in t or "updated" in t.lower(): print("  RESULT:", ("ERROR " if c.get("is_error") else "") + t[:200])
    if o.get("type") == "result": print("ANSWER:", (o.get("result") or "")[:300])
'@
$py | py -3.12 - $log
