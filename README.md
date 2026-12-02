# torii-tosuoverlay

> **Disclaimer & Non-Affiliation Notice**
>
> `torii-tosuoverlay` is an independent community fork of [tosu](https://github.com/tosuapp/tosu), licensed under the **GNU General Public License v3.0** ([LICENSE](./LICENSE)).
>
> This project is **not affiliated with, endorsed by, sponsored by, or officially connected with ppy Pty Ltd**, the upstream `tosuapp` team, or any other third-party developer or publisher. All third-party product names, file formats, and trademarks are the property of their respective owners and are referenced strictly for technical interoperability.

## What this fork does

`torii-tosuoverlay` adds native support for **Torii** (`torii.exe` / `osu-torii.exe`) on Windows without memory scanning or fragile RAM offsets:

- Connects directly to Torii's read-only, same-user Windows Named Pipe (`\\.\pipe\Torii.Overlay.v1.<pid>`).
- Never depends on Torii memory offsets, so it keeps working across future Torii updates.
- Caches the active beatmap locally so `/files/beatmap/file`, star rating, live/FC PP, strain graphs, BPM, mods, and speed rate calculations all work out of the box.
- Exposes the standard v2 (`/json/v2`, `/websocket/v2`, `/websocket/v2/precise`), v1 (`/json`, `/ws`), and counter dashboard (`http://127.0.0.1:24050/`) endpoints for external stream overlays and analysis tools.
- Disables the upstream auto-updater so this fork will not silently overwrite itself with an upstream build that lacks Torii support.

## Quick start (Windows)

1. Download the latest release ZIP from the [Releases](https://github.com/ShikkesoraSIM/torii-tosuoverlay/releases) page and extract it to its own folder (not inside `%TEMP%` or a OneDrive-synced folder).
2. In Torii, open **Settings -> Online -> Integrations** and make sure **Allow local analysis overlays (Windows)** is enabled.
3. Run `tosu.exe` from the extracted folder.
4. Open [http://127.0.0.1:24050](http://127.0.0.1:24050) to manage counters or connect OBS / third-party overlays (such as Mania Map Analyzer Overlay).

## Building from source

```bash
pnpm install
pnpm --filter tosu run compile:win
```

The standalone Windows binary is output to `packages/tosu/dist/tosu.exe`.

## License & Upstream Credits

This repository is a derivative work of [tosuapp/tosu](https://github.com/tosuapp/tosu) and remains licensed under **GPL-3.0**. See [LICENSE](./LICENSE) for the full license text and upstream copyright notices.
