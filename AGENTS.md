# AGENTS.md

Планировщик маршрута по Барановичам (Беларусь): до 7 адресов, пешком, на велосипеде или на машине, с поиском самого короткого порядка обхода. Веб-страница для телефона, без аккаунтов и базы данных, только на бесплатных сервисах. Интерфейс и документация на русском, комментарии в коде на английском.

**Стек (версии точные, без `^`):** Node `24.x`, `solid-js` и `@solidjs/web` 2.0.6, `@solidjs/vite-plugin` 3.0.1, `vite` 8.4.6, `vitest` 5.1.2, `typescript` 5.9.3, `maplibre-gl` 6.23.1, функции Vercel в `api/`.

## Что читать

| Задача | Документ |
|---|---|
| Запуск, деплой, как пользоваться | [README.md](README.md) |
| Где что лежит, потоки данных, контракт `/api/*` | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Почему сделано так, что уже отвергнуто | [docs/DECISIONS.md](docs/DECISIONS.md) |
| Что не проверено, бэклог, обновление данных и версий | [docs/MAINTENANCE.md](docs/MAINTENANCE.md) |

## Инварианты

1. **Координаты везде `LngLat = [lng, lat]`** (`src/types/geo.ts`). Порядок `lat, lng` допустим только в тексте для человека (`coordinatesSuggestion`) и внутри `decodePolyline6`.
2. **Solid 2.0, не 1.x и не React.** До правки компонентов прочитайте `node_modules/solid-js/skills/solid-2.0/SKILL.md`; полный API в `solid-2.0-cheatsheet/SKILL.md`, коды ошибок в `reactivity-diagnostics/SKILL.md` (та же папка `skills/`). Главное: `createEffect(compute, apply)`; `onSettled` вместо `onMount`; сигнал после записи читается старым до микрозадачи; не деструктурировать props; не писать в сигналы в теле компонента, memo и compute; не глушить предупреждения через `untrack`.
3. **`ORS_API_KEY` живёт только на сервере.** Никогда не добавляйте префикс `VITE_`: ключ попадёт в клиентский код.
4. **`POST /api/reverse`**, не `GET`: координаты пользователя не должны попадать в URL и журналы.
5. **`maplibre-gl` импортирует только `src/map/controller.ts`**, а его загружает `import()` в `MapView.tsx`. `setWorkerUrl(workerUrl)` обязателен: без него production-сборка не покажет карту.
6. **Valhalla: предел расстояния до дороги задаёт `search_cutoff`, не `radius`.** `radius` точку в озере не отклоняет.
7. **`snappedLocations[0] === null` проверяется до `optimizeOrder`**, если старт от GPS: иначе ошибка обвинит адреса, а не место пользователя.
8. **Матрица и маршрут не запрашиваются одновременно**: одна очередь в `src/services/planner.ts`.
9. `src/core/` без DOM, сети, времени и случайных чисел. `src/core/house-number.ts` без импортов: его загружает скрипт индекса прямо в Node.
10. В `api/` и `src/types/` импорты с расширением `.js`. Имя `api/tsconfig.json` менять нельзя: его ищет сборщик Vercel.

## Проверка

```bash
npm run typecheck   # три проекта TypeScript
npm run test        # Vitest, без сети и без ключа
npm run build
npm run check:api   # живые сервисы, нужен .env; не чаще раза в минуту
```

Первые три обязательны после любой правки, `check:api` после правок `api/`. Изменения интерфейса проверяйте в браузере на 390×844 и 360×640: автотестов компонентов нет.

## Запрещено

- Печатать, копировать или коммитить `ORS_API_KEY` и `.env`.
- Писать в журнал или хранить координаты, добавлять `localStorage`, `sessionStorage`, аналитику.
- Добавлять платные сервисы, публичные ключи в клиенте, Pelias, `api.openrouteservice.org`.
- Поднимать TypeScript до 7.x без проверки из [docs/MAINTENANCE.md](docs/MAINTENANCE.md#обновление-зависимостей).
- Править `public/data/baranovichi-addresses.json` руками: его создаёт `npm run build:index`.
- Убирать подписи OpenStreetMap, OpenMapTiles, OpenFreeMap, HeiGIT и Valhalla.
- Коммитить, публиковать и деплоить без явного разрешения владельца. `git push` в `main` сразу обновляет сайт.

Документация меняется вместе с кодом: исправьте каждое утверждение, которое стало неверным.
