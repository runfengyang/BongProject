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
