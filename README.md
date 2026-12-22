<div align="center">

<img src="apps/launcher/src-tauri/icons/128x128@2x.png" width="96" alt="Tessera">

# Tessera

**Лаунчер модов на базе Mod Organizer 2.**
Ставит и обновляет модпаки, держит ваши моды отдельно от сборки и запускает игру в один клик.

> **Бета-версия.** Возможны ошибки и изменения в интерфейсе. Нашли проблему — [напишите об этом](https://github.com/ItsLyno/Tessera/issues).

[![Последняя версия](https://img.shields.io/github/v/release/ItsLyno/Tessera?filter=launcher-v*&label=%D0%BB%D0%B0%D1%83%D0%BD%D1%87%D0%B5%D1%80&color=f5e100&labelColor=111)](https://github.com/ItsLyno/Tessera/releases?q=launcher-v&expanded=true)
![Windows](https://img.shields.io/badge/Windows-x64-111?logo=windows&logoColor=white)
[![CI](https://github.com/ItsLyno/Tessera/actions/workflows/ci.yml/badge.svg)](https://github.com/ItsLyno/Tessera/actions/workflows/ci.yml)

[**Скачать**](https://github.com/ItsLyno/Tessera/releases?q=launcher-v&expanded=true) · [Руководство](docs/guide.md) · [Для авторов сборок](docs/building.md)

<img src="docs/assets/mods.webp" alt="Список модов сборки и выбор игры" width="900">

</div>

## Что умеет

- **Сборки одной кнопкой.** Портативный MO2 с настроенным инстансом и всеми модами из GitHub Releases. Обновление качает только изменённые моды, с докачкой и продолжением после сбоя.
- **Ваши моды не трогаются.** Всё, что вы поставили сами, остаётся на своём месте и переживает обновления сборки.
- **Любой MO2, не только сборка.** Лаунчер скачает чистый MO2 или подхватит ваш по пути.
- **Nexus Mods.** Каталог, «Mod Manager Download» (`nxm://`), проверка обновлений, установщики FOMOD — без открытия MO2.
- **Диагностика.** Проверка и починка файлов, сверка патча игры, разбор логов redscript / RED4ext / CET с указанием виновного мода, история списка модов.
- **Coop.** Отдельный профиль ровно с набором автора сборки.

Первая сборка — **LYNO//HARDWIRED** для Cyberpunk 2077. Поддержка других игр описана в [Multi-game](docs/multigame.md).

<p align="center"><img src="docs/assets/catalog.webp" alt="Каталог модов Nexus" width="900"></p>

## Как начать

1. Скачайте `Tessera_x.y.z_x64-setup.exe` из [релизов лаунчера](https://github.com/ItsLyno/Tessera/releases?q=launcher-v&expanded=true) и установите.
2. Выберите игру — лаунчер сам найдёт её в Steam, GOG или Epic.
3. Установите сборку или добавьте свой MO2 и нажмите **Играть**.

Дальше лаунчер обновляется сам. Подробно обо всех функциях — в [руководстве](docs/guide.md).

## Документация

| | |
|---|---|
| [Руководство игрока](docs/guide.md) | Проверка файлов, моды с Nexus, свои моды и FOMOD |
| [Как устроена сборка](docs/building.md) | Раздача, что попадает в пакет, основа и выключаемые моды, `lyno-pack` |
| [Выпуск сборки и лаунчера](docs/release-process.md) | Пошаговый выпуск, в том числе из лаунчера в режиме автора |
| [LYNO Economy](docs/lyno-economy.md) | Мод экономики для Cyberpunk 2077 |
| [Cyberpunk под MO2](docs/cyberpunk-mo2.md) · [Формат инстанса MO2](docs/mo2-instance.md) · [Добавить игру](docs/adding-a-game.md) | Справка для разработки (англ.) |

## Разработка

```sh
cargo test -p lyno-core -p lyno-pack     # ядро, включая сквозной тест сборка → установка → обновление
cd apps/launcher && pnpm install
pnpm dev                                 # UI в браузере на мок-данных
pnpm app                                 # приложение целиком (Windows), отдельно от установленного лаунчера
```

| Путь | Что это |
|---|---|
| `crates/core` | `lyno-core`: манифест, пакеты, загрузка, установка, план обновления, MO2, поиск игры |
| `crates/pack` | `lyno-pack`: упаковка инстанса MO2 в релиз |
| `apps/launcher` | Лаунчер: Tauri 2 + React + TypeScript + Tailwind |
| `apps/site` | Лендинг |
| `mods/` | Моды LYNO Economy |

Подписанный установщик собирает `launcher-release.yml` (см. [выпуск лаунчера](docs/release-process.md#лаунчер)). Тестовый — Actions → CI → Run workflow, артефакт `tessera-setup`.

## Лицензия

Код Tessera распространяется под [GPL-3.0 или более поздней версии](LICENSE). Моды, которые раздаёт сборка, под эту лицензию не попадают: у каждого мода остаётся лицензия его автора.
