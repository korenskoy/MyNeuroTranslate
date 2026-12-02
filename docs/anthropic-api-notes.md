# Anthropic API: заметки для адаптера

Источник — документация Claude API по состоянию на ноябрь 2026. Имена методов, типов и полей сверяй с типами установленного `@anthropic-ai/sdk` в `node_modules`, не угадывай.

## Клиент

- Пакет `@anthropic-ai/sdk`, клиент создаётся только в background.
- `new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 })`. Без `dangerouslyAllowBrowser` SDK может отказаться работать в браузерном окружении. С ним SDK отправляет заголовок `anthropic-dangerous-direct-browser-access: true` — API требует его для запросов из браузера (CORS). Проверь в коде SDK, что заголовок действительно добавляется.
- ID моделей — точные строки без дат: `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-fable-5-2` и т. д.

## Список моделей

- `for await (const m of client.models.list())` — список листается автоматически.
- Поля: `id`, `display_name`, `max_input_tokens`, `max_tokens` (предел ответа), `capabilities`.
- `capabilities` — вложенный нетипизированный объект, в листьях `supported: boolean`. Примеры: `capabilities.effort.supported`, `capabilities.effort.low.supported`, `capabilities.thinking.types.adaptive.supported`.

## Параметры запроса

- **Не отправлять** `temperature`, `top_p`, `top_k`: текущие модели отвечают 400.
- **Не отправлять** `thinking`: без него модель работает в режиме по умолчанию. У Opus 5.5 рассуждения всегда включены, `{type: "disabled"}` даёт 400.
- **Без префилла** (последнего сообщения с ролью assistant): текущие модели отвечают 400.
- **Effort:** `output_config: { effort: "low" }` — только если `capabilities.effort.supported` и `capabilities.effort.low.supported`. У Haiku 4.5 и Sonnet 4.5 effort нет. По умолчанию у Opus 5.5 и Haiku 5.5 effort `medium`, у Sonnet 5.5 — `high`, поэтому `low` задаём явно (значение берётся из профиля).
- **`max_tokens`:** `min(желаемое, model.max_tokens)`. Токены рассуждений входят в `max_tokens` и оплачиваются как выходные. Не занижать: обрезанный ответ дороже повтора.

## Стриминг

- `client.messages.stream({...})` — итерация по событиям. Текст — события `content_block_delta` с `delta.type === "text_delta"`.
- Блоки `thinking` (текст в них по умолчанию пустой) и `fallback` пропускать.
- `await stream.finalMessage()` → `stop_reason`, `usage` (`input_tokens`, `output_tokens`, `cache_read_input_tokens`, …), `model` (модель, которая фактически ответила).

## Отказ и серверный fallback

- Отказ: HTTP 200, `stop_reason === "refusal"`. `stop_details` может быть `null` — ветвиться только по `stop_reason`.
- Серверный fallback включать только для моделей, которые его поддерживают: `claude-opus-5-5`, `claude-opus-5`, `claude-sonnet-5-5`, `claude-fable-5-1`, `claude-fable-5-2`. Вызов: `client.beta.messages.stream({ ..., betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })`. Для остальных моделей (в том числе Haiku 5.5) — обычный `client.messages.stream` без `fallbacks`.
- При fallback повтор идёт в том же стриме. Уже полученный текст остаётся в силе. Точка переключения — блок `fallback` (`content_block_start` с `content_block.type === "fallback"`), дальше другая модель продолжает текст.
- Если и fallback-модель отказала, итоговый `stop_reason` — `"refusal"`.
- Стоимость при fallback — по `usage.iterations`: каждая попытка по цене своей модели (у попытки fallback `type === "fallback_message"`). Модель итогового ответа — `finalMessage.model`.

## Ошибки

Классы SDK, от частного к общему: `Anthropic.AuthenticationError` (401), `Anthropic.PermissionDeniedError` (403), `Anthropic.RateLimitError` (429), `Anthropic.BadRequestError` (400), `Anthropic.APIError` (поле `status`), `Anthropic.APIConnectionError` (сеть). Не сравнивать тексты сообщений об ошибках. SDK сам повторяет 408, 409, 429, 5xx и сетевые ошибки (`maxRetries`) с учётом `retry-after`.

## Цены (USD за 1M токенов: вход / выход)

| Модель | Вход | Выход |
|---|---|---|
| `claude-fable-5-2` | 8.00 | 40.00 |
| `claude-opus-5-5` | 4.00 | 20.00 |
| `claude-opus-5` | 5.00 | 25.00 |
| `claude-opus-4-8` | 5.00 | 25.00 |
| `claude-sonnet-5-5` | 2.00 | 10.00 |
| `claude-sonnet-5` | 2.00 | 10.00 |
| `claude-sonnet-4-6` | 3.00 | 15.00 |
| `claude-haiku-5-5` | 0.10 | 0.50 — при промпте до 100K токенов; длиннее — 0.50 / 2.50 |
| `claude-haiku-4-5` | 1.00 | 5.00 |

Чтение из кэша промпта стоит 0.025× для Fable 5.1 и 5.2 и 0.05× для Opus 5.5 и Sonnet 5.5. Для остальных моделей действует ставка 0.1×. Запись в кэш на 5 минут стоит 1.25× цены входа. [Тарифы Anthropic](https://platform.claude.com/docs/en/build-with-claude/prompt-caching).

## Кэширование промпта (этап 5)

- Адаптер добавляет `cache_control: { type: "ephemeral" }` на блоке system с оценкой от 512 токенов.
- Фактический порог API зависит от модели. Anthropic пропускает кэширование, если префикс короче порога.
- Для замера проверьте `usage.cache_read_input_tokens > 0` на повторных запросах. [Ручная проверка](manual-checks.md#anthropic-с-тестовым-ключом).
