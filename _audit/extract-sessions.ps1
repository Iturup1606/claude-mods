# Только чтение: выжимка сообщений пользователя из сессий Claude Code (.jsonl) в D:\claude-mods\_audit.
# Пропускает подагентов (папки subagents), ответы инструментов и служебные вставки.
# Запуск: powershell -NoProfile -ExecutionPolicy Bypass -File extract-sessions.ps1
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:USERPROFILE '.claude\projects'
$out = 'D:\claude-mods\_audit'
New-Item -ItemType Directory -Force $out | Out-Null

function Clean([string]$t) {
    $t = [regex]::Replace($t, '(?s)<system-reminder>.*?</system-reminder>', '')
    $t = [regex]::Replace($t, '(?s)<ide_selection>.*?</ide_selection>', '')
    $t = [regex]::Replace($t, '(?s)<ide_opened_file>.*?</ide_opened_file>', '')
    return $t.Trim()
}

$sessions = Get-ChildItem $root -Recurse -File -Filter *.jsonl | Where-Object { $_.FullName -notmatch '\\subagents\\' } |
    Sort-Object LastWriteTime -Descending
$rows = @()
foreach ($f in $sessions) {
    $msgs = New-Object System.Collections.Generic.List[object]
    $cmds = New-Object System.Collections.Generic.List[string]
    foreach ($line in [IO.File]::ReadLines($f.FullName)) {
        if ($line -notmatch '"type":"user"') { continue }
        if ($line -match '"tool_use_id"') { continue }          # ответ инструмента
        if ($line -match '"isMeta":true') { continue }
        try { $o = $line | ConvertFrom-Json } catch { continue }
        if ($o.isSidechain) { continue }
        $c = $o.message.content
        $text = if ($c -is [string]) { $c } else { (@($c) | Where-Object { $_.type -eq 'text' } | ForEach-Object { $_.text }) -join "`n" }
        if (-not $text) { continue }
        if ($text -match '<command-name>(/[^<]+)</command-name>') { $cmds.Add($Matches[1]); continue }
        if ($text -match '^<(local-command|task-notification|bash-|command-)') { continue }
        $t = Clean $text
        if ($t.Length -eq 0 -or $t.StartsWith('[SYSTEM NOTIFICATION')) { continue }
        $msgs.Add([pscustomobject]@{ ts = $o.timestamp; text = $t })
    }
    $rows += [pscustomobject]@{
        file = $f.FullName.Substring($root.Length + 1); modified = $f.LastWriteTime.ToString('yyyy-MM-dd HH:mm')
        sizeKB = [int]($f.Length / 1KB); userMessages = $msgs.Count; slashCommands = $cmds.ToArray(); messages = $msgs.ToArray()
    }
}
$rows | ConvertTo-Json -Depth 6 | Set-Content -Path (Join-Path $out 'sessions.json') -Encoding UTF8
"сессий: $($rows.Count); записано: $out\sessions.json"
