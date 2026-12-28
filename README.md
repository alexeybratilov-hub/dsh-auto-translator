# dsh-auto-translator — автоматический переводчик плагинов DSH

> Подробная установка, обновление и удаление: [INSTALL.md](INSTALL.md). Требуется DSH `^0.4.0-rc.1`.

Локальный плагин DeepSeek Harness, который переводит видимые китайские строки интерфейса плагинов на русский через установленную рядом Ollama и хранит память переводов вне пакетов плагинов. Обновление или переустановка плагина не стирает переводы: неизменённые строки берутся из памяти без вызова модели, переводятся только новые и изменённые строки.

Плагин установлен в профиль `desktop` и активен. Это именно плагин (Host + Client), а не навык: пользовательский скилл не создавался. Для ручного управления приложен обычный CLI-компаньон `scripts/translator.mjs`.

## Что решено

- В меню выбора режимов `dsh-windows-mcp` регистрировал предустановку с жёстко зашитыми китайскими `name: "电脑操控"` и `description: "Windows 桌面操控子智能体"`, а `dsh-design-studio` — с `name: "设计模式"` и китайским описанием. DSH показывает такие `name`/`description` как есть и не локализует их своим словарём.
- Теперь в живом интерфейсе вместо них: **Управление компьютером** — «Субагент для управления рабочим столом Windows», и **Режим дизайна** — русское описание. Заголовок сессии и чип в новом сеансе тоже русские.
- Исходники и `node_modules` сторонних плагинов не патчились: перевод происходит на слое отображения, поэтому обновление плагина ничего не ломает.

## Как работает

1. **Client** (`src/client.js`, `src/client-core.js` → собранный `client.js`) ставит `MutationObserver` на документ и ищет текстовые узлы и UI-атрибуты с иероглифами (Han). Атрибуты: `title`, `aria-label`, `placeholder`, `alt`. Окружающие пробелы и переводы строк сохраняются.
2. При старте клиент забирает каталог памяти `GET /dsh-auto-translator/api/catalog` и применяет готовые переводы моментально. Новые строки уходят пакетами до 3 штук в `POST /dsh-auto-translator/api/translate`; очередь последовательная, одинаковые строки дедуплицируются, пока идёт перевод, пользователь видит оригинал.
3. **Host** (`index.js`, `lib/service.js`) проверяет память переводов. Попадание возвращается без вызова модели. Промах переводит `lib/ollama.js` и сохраняет результат в память.
4. **Память переводов** (`lib/tm.js`): `~/.dsh/plugin-data/dsh-auto-translator/translations.json`, ключ — SHA-256 от `(язык, NFC-нормализованный trim исходника)`. Файл пишется атомарно (temp + rename), предыдущая версия — `translations.json.bak`; при повреждении main память восстанавливается из `.bak`. Удалённые из UI строки остаются в памяти и переиспользуются, если вернутся.
5. **Инкрементальность при обновлении плагина.** Строка не изменилась → тот же ключ → ответ из памяти, модель не вызывается. Строка изменилась или новая → новый ключ → переводится только она. Память лежит в `~/.dsh/plugin-data`, а не в папке плагина, поэтому переживает обновление, переустановку и перезапуск DSH.

## Локальные модели

- Основная: `hf.co/tencent/HY-MT1.5-1.8B-GGUF:Q8_0`.
- Резервная: `hf.co/empero-ai/Qwen3.8-9B-Distill-GGUF:Qwen3.8-9B-Q4_K_M.gguf`.
- Адрес по умолчанию: `http://127.0.0.1:11434`. `lib/config.js` принимает только HTTP-loopback (`127.0.0.1`, `localhost`, `::1`); облачные адреса отклоняются. Секретов и внешних вызовов в коде нет.

### HY-MT1.5: важная деталь установленной GGUF

Автошаблон, который Ollama сгенерировал для этого GGUF, оказался испорчен: `/api/chat` отвечал `onse` вместо перевода. Карточка модели даёт ручной шаблон со спецтокенами `<｜hy_begin▁of▁sentence｜><｜hy_User｜>…<｜hy_Assistant｜>`. Плагин использует `/api/generate` с `raw: true` и сам собирает этот prompt, не изменяя вашу модель в Ollama:

```
<｜hy_begin▁of▁sentence｜><｜hy_User｜>[参考下面的翻译：
термин 翻译成 перевод

]将以下文本翻译为俄语，注意只需要输出翻译后的结果，不要额外解释：

<исходник><｜hy_Assistant｜>
```

Параметры из карточки: `temperature 0.7`, `top_k 20`, `top_p 0.6`, `repeat_penalty 1.05`, `num_ctx 8192`. Прогретый короткий ответ на CPU — обычно 1–2,5 с.

Чтобы новая строка переводилась терминами интерфейса DSH, `lib/glossary.js` добавляет документированный блок терминологической интервенции только для встретившихся терминов (длинные фразы приоритетнее: `插件设置 → настройки плагина`, `搜索插件 → поиск плагинов`, `插件加载失败 → ошибка загрузки плагина`, `会话 → сессия`, `预览 → предпросмотр` и др.). Лишняя конечная точка у подписи без пунктуации в исходнике снимается.

### Резерв Qwen3.8-9B

Включается только если основная модель отсутствует, вернула ошибку/таймаут/невалидный ответ (пусто, остался китайский, нет кириллицы, потерян плейсхолдер). Запрос идёт в `/api/chat` с `think: false`, `temperature 0`, `num_ctx 4096` и строгим системным промптом «только перевод». Облака нет: если обе модели недоступны, строка остаётся оригиналом, ошибка видна в `/status`.

Живой замер на этой машине: холодный запуск Qwen3.8-9B + перевод `插件加载失败` занял **183,7 с** и вернул `Ошибка загрузки плагина`. Поэтому резервный таймаут по умолчанию увеличен до 360 с; HY-MT остаётся основным.

## Что не переводится

Чат и транскрипт (`[data-chat-flow]`, `[data-chat-node-key]`, `[data-chat-group-key]`, `[data-chat-flow-key]`, `[data-submission-echo]`, `[data-text-interaction-surface]`), очередь сообщений, редактируемые области (`contenteditable`), `input/textarea/select/option`, `pre/code/kbd/samp/var`, `script/style/noscript/template`, SVG/canvas/iframe/video/audio, контейнеры превью/документов, элементы с `translate="no"`, классом `.notranslate` или `data-auto-translator-skip`. Проверено синтетикой в живом DSH: китайский внутри `data-chat-node-key`, `contenteditable`, `code` и skip-блока остался нетронутым, а обычные узлы и атрибуты перевелись.

## API Host-плагина

Все маршруты под тем же origin и штатной авторизацией DSH; снаружи без входа недоступны (как и остальные маршруты DSH).

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/dsh-auto-translator/api/status` | здоровье Ollama, модели, память, очередь, последние ошибки |
| GET | `/dsh-auto-translator/api/catalog` | все записи памяти для `ru` |
| POST | `/dsh-auto-translator/api/translate` | `{ strings: [...] }` → результаты по уникальным строкам |
| POST | `/dsh-auto-translator/api/override` | `{ source, translation }` → ручное закрепление |
| POST | `/dsh-auto-translator/api/retry` | `{ source? , all?, includeManual? }` → забыть машинные записи |

Статусы записей: `machine` (машинный перевод) и `manual` (ручной/семя, `origin: "seed" | "user"`). Ручная правка не перезаписывается моделью; `retry` без `includeManual` её пропускает.

## Конфигурация

Патч бандла `cordis.patch.yml` вставляет строку `dsh-auto-translator`. Переопределить в `~/.dsh/profiles/desktop/cordis.patch.yml`:

```yaml
- id: dsh-auto-translator
  name: dsh-auto-translator
  config:
    baseUrl: http://127.0.0.1:11434        # только loopback HTTP
    primaryModel: hf.co/tencent/HY-MT1.5-1.8B-GGUF:Q8_0
    fallbackModel: hf.co/empero-ai/Qwen3.8-9B-Distill-GGUF:Qwen3.8-9B-Q4_K_M.gguf
    targetLang: ru                          # пока поддерживается только ru
    requestTimeoutMs: 120000                # таймаут основной HY-MT
    fallbackTimeoutMs: 360000               # холодный Qwen3.8 на CPU ~3 мин
    maxStringChars: 4000
    numCtx: 8192                            # контекст HY-MT
    fallbackNumCtx: 4096                    # контекст резервной модели
    keepAlive: 10m
    dataDir: C:/Users/<user>/.dsh/plugin-data/dsh-auto-translator  # необязательно
```

## CLI-компаньон

Использует ту же память и те же модели, работает без авторизации DSH, пока DSH закрыт или открыт (файл памяти читается на старте процесса):

```powershell
node C:/path/to/dsh-workspace/dsh-auto-translator/scripts/translator.mjs status
node C:/path/to/dsh-workspace/dsh-auto-translator/scripts/translator.mjs models
node C:/path/to/dsh-workspace/dsh-auto-translator/scripts/translator.mjs translate "插件设置"
node C:/path/to/dsh-workspace/dsh-auto-translator/scripts/translator.mjs override "插件设置" "Настройки плагина"
node C:/path/to/dsh-workspace/dsh-auto-translator/scripts/translator.mjs retry "插件设置" --include-manual
node C:/path/to/dsh-workspace/dsh-auto-translator/scripts/translator.mjs retry --all
node C:/path/to/dsh-workspace/dsh-auto-translator/scripts/translator.mjs list плагин
node C:/path/to/dsh-workspace/dsh-auto-translator/scripts/translator.mjs export C:/backup/at-translations.json
```

Резервная копия памяти — каталог `~/.dsh/plugin-data/dsh-auto-translator/` (`translations.json` + `translations.json.bak`). Восстановление: вернуть файл при остановленном DSH или импортировать записи через `POST /override`.

## Установка и проверка

Установите release-архив `dsh-auto-translator-1.0.0.tgz` (или папку из исходников) в нужный профиль DSH и перезапустите DSH/обновите страницу. Ollama должен быть запущен на `baseUrl`. Подробные шаги — в [INSTALL.md](INSTALL.md).

```powershell
cd C:/path/to/dsh-workspace/dsh-auto-translator
node scripts/build.mjs
node --test tests/*.test.mjs
npm run check
```

36 тестов: память и восстановление из `.bak`, инкрементальность и переживание перезапуска, семена и ручные правки, fallback/таймаут/недоступность Ollama, сериализация очереди, дедупликация, плейсхолдеры, пунктуация, глоссарий, фильтры клиента и регистрация бандла.

Живая проверка в DSH: меню режимов полностью русское; новые строки `插件加载失败`, `复制会话链接`, `导出插件配置`, `重置搜索设置` перевелись HY-MT автоматически; после `location.reload()` переводы применяются из памяти, число вызовов модели не растёт.

## Ограничения

- Модель 1.8B иногда выбирает неидеальную формулировку; глоссарий и ручное закрепление решают это без правки кода. `retry --all` забывает машинные записи, но сохраняет закреплённые.
- Пока только цель `ru`; `targetLang` иной отклоняется конфигом.
- Переводится только видимый текст с иероглифами Han и перечисленные атрибуты; изображения/OCR и содержимое canvas не переводятся.
- Холодный резерв Qwen3.8-9B на CPU без дискретной GPU медленный (~3 мин), поэтому он только резерв.
- Плагин не является заменой локализации пакетов: строки подменяются в DOM при отображении; экспорт данных из плагина остаётся на исходном языке.
