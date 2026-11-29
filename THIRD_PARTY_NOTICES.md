# Third-party notices

RingHer uses the third-party code and assets below. Each one keeps its own licence. The versions are the versions in `package-lock.json` at the time of writing. The licences were checked on 2026-11-29 against the sources listed.

## Bundled assets

These files are copied into the app (`public/` and `pipeline/assets/`).

### MediaPipe Tasks Vision: WebAssembly runtime

- Files: `public/ring/hand/vision_wasm_internal.wasm`, `public/ring/hand/vision_wasm_internal.js`
- From: npm package `@mediapipe/tasks-vision` 1.2.3, Google
- Licence: Apache License 2.0 (the `license` field in the package's `package.json`; the MediaPipe repository is Apache 2.0)
- Source: https://github.com/google-ai-edge/mediapipe (licence: https://github.com/google-ai-edge/mediapipe/blob/master/LICENSE), https://www.npmjs.com/package/@mediapipe/tasks-vision
- Redistribution: permitted. Keep the Apache 2.0 licence text and this notice. The npm package does not include a LICENSE file, so the repository must include the Apache 2.0 text (for example in `licenses/Apache-2.0.txt`).

### MediaPipe Hand Landmarker model

- File: `public/ring/hand/hand_landmarker.task`
- From: Google MediaPipe (Hand Landmarker, "Lite/Full" hand tracking model)
- Licence: Apache License 2.0, as stated in the Google model card PDF "Model Card Hand Tracking (Lite_Full) with Fairness Oct 2021"
- Source: model page https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker; model card mirror with the PDF: https://huggingface.co/litert-community/MediaPipe-HandLandmarker-Full
- Redistribution: permitted under Apache 2.0. The model card also lists intended uses and limits (fairness evaluation). Read it before use in a product.

### HDRI: Studio Small 08

- Files: `public/ring/studio_small_08_2k.hdr`, `pipeline/assets/hdri/studio_small_08_2k.hdr`
- Author: Sergej Majboroda, published by Poly Haven
- Licence: CC0 1.0 (public domain dedication)
- Source: https://polyhaven.com/a/studio_small_08 (licence: https://polyhaven.com/license)
- Redistribution: permitted, no attribution needed. Credit is given in the README as a courtesy.

### Inter font

- Package: `@fontsource-variable/inter` 5.3.0
- Licence: SIL Open Font License 1.1
- Source: https://github.com/rsms/inter, https://fontsource.org/fonts/inter
- Redistribution: permitted with the app. The font must not be sold by itself. Keep the OFL text.

## Key dependencies

### Toolcraft

- Author: Pixel Point
- Licence: MIT (Copyright (c) 2026 Pixel Point, see `LICENSE.md` and `NOTICE.md`)
- Source: https://github.com/pixel-point/toolcraft (npm: `@pixel-point/toolcraft`)
- Redistribution: permitted. Keep `LICENSE.md` with the Toolcraft copyright line.

### Mediabunny

- Version: 1.52.2, Copyright (c) 2026 Vanilagy
- Licence: Mozilla Public License 2.0 (MPL-2.0)
- Source: https://github.com/Vanilagy/mediabunny
- Redistribution: permitted in open and closed apps. MPL-2.0 is file-level copyleft: if you change Mediabunny's own source files and distribute them, you must publish those changed files under MPL-2.0. Code that only uses Mediabunny is not affected. Do not remove the licence headers in its files.

### three.js

- Version: 0.185.1
- Licence: MIT (Copyright (c) 2010-2026 three.js authors)
- Source: https://github.com/mrdoob/three.js
- Redistribution: permitted. Keep the MIT notice.

### Electron

- Version: 45.5.0 (development dependency, but its runtime is inside the packaged app)
- Licence: MIT
- Source: https://github.com/electron/electron
- Redistribution: permitted. A packaged Electron app also contains Chromium, Node.js and other components with their own licences. electron-builder puts `LICENSE.electron.txt` and `LICENSES.chromium.html` into the app bundle. Keep those files in any release build.

### MediaPipe Tasks Vision (JavaScript library)

- Version: 1.2.3
- Licence: Apache License 2.0
- Source: https://github.com/google-ai-edge/mediapipe

### Other runtime dependencies

| Package | Version | Licence |
| --- | --- | --- |
| @gltf-transform/core, @gltf-transform/extensions | 4.4.1 | MIT |
| meshoptimizer | 1.2.0 | MIT |
| fflate | 0.8.3 | MIT |
| @phosphor-icons/react | 2.1.10 | MIT |
| lucide-react | 0.511.0 | ISC |
| react, react-dom | 19.x | MIT |

The full list is in `package-lock.json`. Run `npx license-checker --production --summary` to list every licence.

## External tools (not bundled)

RingHer calls these tools on the user's Mac. It does not ship them.

- Blender (GNU GPL, https://www.blender.org/about/license/). RingHer runs Blender as a separate program. Renders that Blender makes belong to the user. But the Blender FAQ (https://www.blender.org/support/faq/) says that shared or published Python scripts that use the Blender Python API must be made available under the GNU GPL. One RingHer file runs inside Blender and uses `bpy`: `pipeline/scripts/build_render.py`. Release this file under GPL-2.0-or-later (with a header in the file), and keep the rest of the app MIT. The MIT code that only starts Blender as a separate process is not affected.
- Python packages numpy, opencv-python, scipy, Pillow (all permissive licences: BSD, Apache 2.0, MIT-CMU). The user installs them.
- Codex CLI inside ChatGPT.app, for the optional AI metal pass. It is off by default and is the user's own install, under OpenAI's terms.

## Redistribution risks

No bundled third-party asset above forbids redistribution. Check these items before a release:

1. Apache 2.0 text: add the full Apache 2.0 licence text for the MediaPipe wasm and model files, because the npm package does not include it.
2. Blender scripts: Blender states that published scripts that use its Python API must be GPL. Mark `build_render.py` as GPL-2.0-or-later before release (see above). Do not ship Blender itself.
3. Electron licence files: keep `LICENSE.electron.txt` and `LICENSES.chromium.html` in any packaged build.
4. Project assets that are not third-party open source: make sure the open-source repository does not contain a client's ring model, ring data, UI screen images or brand names. Replace them with the generic sample ring.
