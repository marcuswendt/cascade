# @field/cascade-kit

Shared helpers for [Cascade](https://github.com/marcuswendt/cascade) sketch projects: OKLCH colour and palettes, seeded random and noise, paper, pen plots, frames to MP4, Cairn and Observatory data, a code-keyed disk cache, API key lookup, and borrowed nodes.

Pure ESM, Node 26 or newer, no runtime dependencies.

## Install

```sh
npm install @field/cascade-kit
```

Cascade projects made with `cascade new` and the [cascade-commons](https://github.com/marcuswendt/cascade-commons) library already depend on it.

## Subpath exports

```js
import { oklch } from '@field/cascade-kit/colour';
```

| Import | What it holds |
| --- | --- |
| `@field/cascade-kit` | everything below, re-exported |
| `@field/cascade-kit/colour` | OKLCH colour |
| `@field/cascade-kit/palette` | palettes |
| `@field/cascade-kit/random` | seeded random |
| `@field/cascade-kit/noise` | seeded noise |
| `@field/cascade-kit/paper` | paper sizes and margins |
| `@field/cascade-kit/pen` | pen plot paths and SVG |
| `@field/cascade-kit/cache` | code-keyed disk cache |
| `@field/cascade-kit/cairn` | Cairn data |
| `@field/cascade-kit/observatory` | Observatory data |
| `@field/cascade-kit/video` | frames to MP4 |
| `@field/cascade-kit/nodes` | borrowed nodes |
| `@field/cascade-kit/keys` | API keys: process env, then project `.env`, then a shared env file (`CASCADE_SHARED_ENV`) |

A small CLI ships as `cascade-kit`.

## Links

- Cascade: https://github.com/marcuswendt/cascade
- Cascade Commons (graphs and nodes to start from): https://github.com/marcuswendt/cascade-commons
- Site: https://cascade.field.io

MIT, FIELD.IO.
