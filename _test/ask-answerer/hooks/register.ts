// ТОЛЬКО ДЛЯ ТЕСТОВ: отвечает на диалог AskUserQuestion кнопкой из переменной TEST_ASK_ANSWER и пишет вопрос
// в файл TEST_ASK_LOG, чтобы тест видел, что показал мод. Грузится через --plugin-dir, не ставится.
import type { Register } from 'claude-code'

export const register: Register = on => {
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e) => {
    const want = (await $.env.get('TEST_ASK_ANSWER')) ?? ''
    const log = await $.env.get('TEST_ASK_LOG')
    const q = e.questions[0]
    if (log) await $.process.run(['powershell.exe', '-NoProfile', '-Command', `[IO.File]::AppendAllText('${log.replace(/'/g, "''")}', [Console]::In.ReadToEnd(), (New-Object Text.UTF8Encoding($false)))`], { stdin: `=== вопрос ===\n${q.question}\nкнопки: ${q.options.map(o => o.label).join(' | ')}\nответ: ${want}\n` })
    return { result: { questions: e.questions, answers: { [q.question]: want } } }
  })
}
