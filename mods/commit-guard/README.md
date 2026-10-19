# commit-guard

Страж коммита и пуша для Claude Code на Windows (без WSL). Только модуль `hooks/register.ts`, без bash и sh скриптов. Ловит команды в инструментах PowerShell и Bash.

| Команда | Что проверяет | Если не так |
|---|---|---|
| `git commit` | в индексе нет `.env` (кроме `.env.example`, `.sample`, `.template`, `.dist`), нет файлов из `.gitignore`, нет ключей (`sk-…`, `gh?_…`, `api_key=…`, `context_dev_api_key=…`); если в корне репозитория есть `scripts\mirror-skills.ps1` (agent-rules), то `mirror-skills.ps1 -Check` должен вернуть 0 | команда не выполняется, причина в ответе, в строке статуса и всплывашке |
| `git add …` и `git commit` в одной команде, `git commit -a` | страж не видит, что попадёт в коммит | блок: сначала `git add` отдельной командой |
| `git push`, `gh pr create` | `gh repo view --json isPrivate` = true | блок: репозиторий публичный или приватность не проверить |
| `gh pr merge <номер>` | ваша строка `вливай <код> <номер>` в чате (с 0.2.0, кнопок нет) | блок с кодом из 4 цифр; без номера PR в команде блок без кода |

Подтверждение мерджа (с 0.2.0): кнопкам `$.ui.ask` в VS Code не доверяем (19.10.2026 вопрос стража трижды вернул «Удалить» вместо «Отмены»). Отказ показывает код, новый на каждую попытку, и строку `вливай <код> <номер>`. Засчитывается только строка из сообщения человека (`origin.kind` composer, bridge или sdk; не мод и не фоновая задача) с кодом последнего отказа. Подтверждение пропускает один мердж и живёт 10 минут. Журнал: `D:\claude-mods\_logs\commit-guard.log` (код, `origin.kind` сообщения, принято или нет).

Папка, где проверять, берётся из команды (`git -C <папка>`, `cd` / `Set-Location` перед git), иначе папка сессии. Сбой самой проверки блокирует команду, а не пропускает её.

Установлен из локального маркетплейса `D:\claude-mods` (`igor-local-mods`): `claude plugin install commit-guard@igor-local-mods`. После правки кода: поднять `version` в `.claude-plugin\plugin.json`, затем `claude plugin marketplace update igor-local-mods` и `claude plugin update commit-guard@igor-local-mods`, перезапустить Claude Code.

Проверка: `claude plugin validate D:\claude-mods\mods\commit-guard`, `claude plugin test D:\claude-mods\mods\commit-guard` (12 тестов: номер PR, код, без кода, старый код, чужой номер, строка от мода и фоновой задачи, один раз); живые тесты на `D:\claude-mods\_test\guard-repo` скриптом `D:\claude-mods\_test\run-test.ps1`.
