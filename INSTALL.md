# Установка dsh-auto-translator — локальный перевод UI DSH на русский

Пакет: `dsh-auto-translator` · версия `1.0.0` · совместимость с DSH `^0.4.0-rc.1`. Для DSH 0.4 требуется Node.js 24.22.3+ (или 26.13.1+).

## Требования

- Локальный Ollama на loopback `http://127.0.0.1:11434` и модели: основная HY-MT1.5-1.8B, резервная Qwen3.8-9B (см. README).
- Node.js ≥ 20 (рекомендуется 24.22.3+, как требует DSH 0.4).

## 1. Установка из GitHub Release (рекомендуется)

1. Скачайте на странице релизов
   [`dsh-auto-translator-1.0.0.tgz`](https://github.com/alexeybratilov-hub/dsh-auto-translator/releases/latest) и файл
   `SHA256SUMS` из того же релиза.
2. Проверьте целостность архива. В PowerShell:

   ```powershell
   $file = '.\dsh-auto-translator-1.0.0.tgz'
   (Get-FileHash $file -Algorithm SHA256).Hash.ToLower()
   Select-String -Path .\SHA256SUMS -Pattern ([regex]::Escape('dsh-auto-translator-1.0.0.tgz'))
   ```

   Строка в `SHA256SUMS` должна содержать тот же SHA-256 (сравнение без учёта регистра).
   В Linux/macOS: `sha256sum -c SHA256SUMS`.
3. Установите пакет в профиль DSH (обычно `desktop`):

   ```powershell
   dsh plugin --profile desktop add .\dsh-auto-translator-1.0.0.tgz
   ```

   Для другого профиля замените `desktop` на его имя. Если команда `dsh` недоступна в PATH, используйте Plugin Manager в DSH (Plugins → добавить плагин → локальный путь) или `plugin_manager` `action: install_bundle` с абсолютным путём к распакованной папке/архиву.
4. Перезапустите DSH (для клиентских плагинов также обновите страницу). В Plugins или через `plugin_manager list_plugins` убедитесь, что строка плагина активна (`active`).
5. Проверьте работу:
   - `GET /dsh-auto-translator/api/status` возвращает `ok: true`; после перезагрузки UI строки переведены, число вызовов модели не растёт при повторных просмотрах.

## 2. Установка из исходников

```powershell
git clone https://github.com/alexeybratilov-hub/dsh-auto-translator.git
cd dsh-auto-translator
dsh plugin --profile desktop add .
```

Для разработки/сборки: node scripts/build.mjs; npm run check (36 тестов).

## 3. Что нужно знать после установки

- После установки убедитесь, что Ollama запущен; перезагрузите UI DSH. Настройки можно переопределить в `cordis.patch.yml` (`baseUrl`, `primaryModel`, `fallbackModel`, `targetLang`, таймауты).
- Память переводов хранится в `~/.dsh/plugin-data/dsh-auto-translator/translations.json` и переживает обновления плагина.
- API плагина доступен под тем же origin DSH: `/dsh-auto-translator/api/status`, `/catalog`, `/translate`, `/override`, `/retry`.

## 4. Обновление и удаление

- **Обновление из релиза:** скачайте новый `.tgz` и `SHA256SUMS`, проверьте хеш. Если DSH не предлагает обновить пакет сам, удалите старую версию и установите новую:

  ```powershell
  dsh plugin --profile desktop remove dsh-auto-translator
  dsh plugin --profile desktop add .\dsh-auto-translator-1.0.0.tgz
  ```

  Пользовательские данные плагина при этом обычно сохраняются (см. раздел «Безопасность и данные»).
- **Обновление из git:** `git pull` в каталоге плагина, затем `dsh plugin --profile desktop add .` или перезагрузка профиля.
- **Удаление:** `dsh plugin --profile desktop remove dsh-auto-translator`; при необходимости удалите данные плагина вручную (см. ниже).

## 5. Безопасность и данные

- Запросы идут только на локальный HTTP-endpoint Ollama; облачных сервисов нет.
- Не публикуйте `translations.json`, если в нём могут быть ваши тексты; лимит тела запроса — 256 КБ.

## 6. Проверка и разработка

- `GET /dsh-auto-translator/api/status` возвращает `ok: true`; после перезагрузки UI строки переведены, число вызовов модели не растёт при повторных просмотрах.
- node scripts/build.mjs; npm run check (36 тестов).

## Лицензия

MIT. См. файл [LICENSE](LICENSE) в репозитории.
