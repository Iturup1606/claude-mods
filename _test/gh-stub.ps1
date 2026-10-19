# Заглушка gh для тестов merged-cleanup: отвечает только на `gh pr view <номер> --json ...` из выдуманной таблицы.
# Настоящий gh не вызывается, в сеть не ходит.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$prs = @{
  '11' = @{ state = 'OPEN';   headRefName = 'feature-open';     baseRefName = 'main'; title = 'Фича C (открыт)';   url = 'https://example.invalid/pull/11' }
  '12' = @{ state = 'MERGED'; headRefName = 'feature-merged';   baseRefName = 'main'; title = 'Фича A';            url = 'https://example.invalid/pull/12'; mergedAt = '2026-10-13T08:00:00Z' }
  '13' = @{ state = 'MERGED'; headRefName = 'feature-unmerged'; baseRefName = 'main'; title = 'Фича B (не влита)'; url = 'https://example.invalid/pull/13'; mergedAt = '2026-10-13T08:05:00Z' }
}
if ($args.Count -ge 3 -and $args[0] -eq 'pr' -and $args[1] -eq 'view') {
  $n = "$($args[2])".TrimStart('#')
  if ($prs.ContainsKey($n)) { $prs[$n] | ConvertTo-Json -Compress; exit 0 }
  [Console]::Error.WriteLine("no pull requests found for #$n"); exit 1
}
[Console]::Error.WriteLine("gh-stub: не умею: $($args -join ' ')"); exit 1
