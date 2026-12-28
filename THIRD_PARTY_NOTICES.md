# Third-Party Notices

## MoonshotAI/kimi-code

Portions of the Kimi integration UI in this project are adapted from the open-source
[MoonshotAI/kimi-code](https://github.com/MoonshotAI/kimi-code) project, including the
working-indicator motion, menu/card entrance timing, and parts of the local-server
protocol client behavior.

The upstream project is released under the MIT License:

```
MIT License

Copyright (c) Moonshot AI

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```


## OpenCode 2

The OpenCode chat kernel runs the official OpenCode 2 standalone runtime
(`@opencode/cli-darwin-arm64`) bundled under
`vendor/opencode-runtime/` together with its MIT license and version metadata.
The app can also pull newer official OpenCode 2 releases into its own user data
directory at runtime.

Upstream project: https://github.com/anomalyco/opencode
License: MIT
Bundled version: 2.6.6

## whisper.cpp

Voice input runs the `whisper-cli` binary built from whisper.cpp, bundled under
`voice-runtime/bin/` together with its MIT license. Speech models are downloaded
on first use and are not part of this repository.

Upstream project: https://github.com/ggml-org/whisper.cpp
License: MIT

## Darkline

The PDF editor opened from "编辑 PDF" is Darkline, bundled unmodified under
`vendor/darkline/Darkline.app` (installed with `npm run fetch:darkline` from the
official macOS release) and its official web build under `vendor/darkline-web`
(installed with `npm run fetch:darkline-web`, including the WebAssembly OCR models).
It is dual-licensed under MIT or Apache-2.0, at your option.

Upstream project: https://github.com/anomalyco/darkline
License: MIT OR Apache-2.0
Bundled version: 1.3.1 (web build 1.3.1+2f11e759c7c3)

## pinyin-pro (data)

`electron/shared/pinyin-data.mjs` is a reading table generated from pinyin-pro 3.29.5
(tone-less primary and polyphonic readings for CJK U+4E00..U+9FFF). Only the generated
data is included; pinyin-pro itself is not bundled.

Upstream project: https://github.com/zh-lx/pinyin-pro
License: MIT
Version: 3.29.5

## Arke (design ideas)

The asset query syntax, match-class ranking with frecency, multi-key sorting, folder-size
walk, per-folder view memory, and folder watch batching under `electron/shared/asset-query.mjs`,
`electron/services/frecency-service.js`, `electron/services/asset-watch-service.js` and
`electron/services/asset-service.js` are adapted from the design of Arke
(no source code copied).

Upstream project: https://github.com/Koimsurai/Arke
License: AGPL-3.0

## TeXCraft

The LaTeX workspace tab embeds TeXCraft's web build (`0.40.2`, WASM) under
`vendor/texcraft-web`, fetched from the upstream GitHub release by
`scripts/fetch-texcraft.mjs` and packaged as the `texcraft-web` resource.
The bundled build is **modified**: Simplified Chinese interface catalog
(`i18n/zh.tsv`), host font injection, the inline AI edit box and its context
menu entry, an Overleaf rail button, and the removal of the Accounts settings
page. The modified build is distributed under the Apache License 2.0 (or MIT),
with the upstream `LICENSE-APACHE`, `LICENSE-MIT` and `NOTICE` files shipped
alongside it in `vendor/texcraft-web/`.

Upstream project: https://github.com/skadge/texcraft
License: Apache-2.0 OR MIT (see `vendor/texcraft-web/NOTICE` for bundled
third-party components such as retex, craft-libs, Lucide icons, Harper, etc.)
Bundled version: 0.40.2 (web build, modified)

## Papilot

The LaTeX workspace's build and Overleaf backend uses an unmodified copy of
the Papilot npm package (`papilot@0.18.0`) under `vendor/papilot`, installed
by `scripts/fetch-papilot.mjs` and packaged as the `papilot` resource.
Its local server, review/build engine and bundled assets are redistributed
under the MIT License.

Upstream project: https://github.com/PapilotAI/papilot
License: MIT
Bundled version: 0.18.0

```
MIT License

Copyright (c) 2026 Cui Chen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## PaperDeck (portal readers)

`electron/services/submission-portals.js` adapts the page-context readers for
OpenReview, IEEE Research Exchange, Springer Nature and Elsevier from
[PaperDeck](https://github.com/elianafang/PaperDeck). Only the portal-reading
scripts are reused; submission records stay in BongProject's own database.

Upstream project: https://github.com/elianafang/PaperDeck
License: MIT

```
MIT License

Copyright (c) PaperDeck contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## magic-scraper

Magic Scraper (`magic-scraper-v3`) is mounted as a local MCP server for AI sessions
(`magic-scraper-mcp --compact`). It is installed into the local virtual environment
`<userData>/magic-scraper-venv` on demand rather than bundled into the app archive.
Its Python runtime dependencies keep their own licenses.

Upstream project: https://github.com/Abomination81/magic-scraper
License: MIT

## Planner & Habit modules (migrated from BongMaster, MIT) — additional runtime packages
- `date-fns` (MIT) — date arithmetic/formatting for calendar, reminders and habits.
- `vuedraggable` (MIT) and `sortablejs` (MIT) — drag-and-drop lists/boards/habit sorting.
- `tyme4ts` (MIT) — lunar calendar / solar terms / almanac helpers.
- `@fortawesome/fontawesome-free` (CC BY 4.0 icons / MIT code, Font Awesome 6.4.0) — locally bundled line icons (`fas`/`far`) replacing BongMaster's CDN stylesheet.

## Bundled Office plugins (PPT / Word / Excel / PDF)

The app bundles local document skill packages and scripts under `bundled-plugins/office/`:
- `kimi-word`, `kimi-excel`, `kimi-pdf` skills and Python scripts, and the `pptx-surgical` scripts plus slide design reference documents used by the local PPT plugin — originated from Moonshot AI's Kimi desktop local skills (`Copyright (c) Moonshot AI`; each package's own `LICENSE.txt` / license terms are kept alongside the files). Included for local offline document processing inside BongProject; platform-specific Kimi cloud delivery steps are bypassed at runtime.
- The local PPT plugin also resolves `kimi-slides` (local preview/screenshot utility) from the user's own `/Applications/Kimi.app` installation at runtime when present, copying it into the user's local data directory (`<userData>/hub-ai/office-plugins/bin/`); this binary is not committed to this public repository.
- Their runtime Python packages (`python-docx`, `python-pptx`, `openpyxl`, `pandas`, `xlsxwriter`, `reportlab`, `pypdf`, `pdfplumber`, `pikepdf`, `markdown2`, `pygments`, `pillow`, `matplotlib`, `lxml`) keep their respective open-source licenses and are installed into `<userData>/office-plugins-venv` via `uv` on first run.

- `kdocs` skill (MIT, Kingsoft Office / 金山办公) and `outlook` skill guidance (MIT, Moonshot AI) are bundled under `bundled-plugins/office/` for local WPS Cloud Docs and Outlook integration. `kdocs-cli` is installed at runtime from the official WPS CDN via the bundled SHA256-verified `setup.sh` into `<userData>/kdocs-cli`. The Outlook MCP runtime uses `@softeria/ms-365-mcp-server` (MIT, Softeria, https://github.com/Softeria/ms-365-mcp-server) installed into `<userData>/outlook-mcp-runtime` on first run (not committed to this repository). Official Outlook/WPS icon artwork comes from the plugin manifest `iconUrl` assets for offline display.
