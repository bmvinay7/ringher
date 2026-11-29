# RingHer

Put a real 3D ring on a real hand photo, at the right size, and render it photoreal on your Mac.

![RingHer final render with the sample ring](docs/sample-render.png)

## Why I built this

I am a creative director, not a career engineer. I needed a real ring on real hand photos for product ads.

Every AI image tool and web try-on that I tried changed the ring. The shape moved, the size was wrong, or the screen on the ring turned into something else. For a product ad, that is not usable.

So I followed an idea from Alex Barashkov: don't ask AI to design for you, ask it to build you the tool. I built my own app with real controls, in two days, with Claude Code. The ring stays the real 3D model. The AI helped me write the tool, not paint the ring.

## Features

- Hand detection with MediaPipe. RingHer finds the index finger on every hand in the photo.
- Finger edges are refined from the photo, so the ring sits on the real finger width.
- Ring size from US 6 to US 12.
- KeyShot-style 3D rotation handles to turn and tilt the ring on the finger.
- Many rings in one photo.
- A screen label (an image on the ring's screen) for rings that have a screen.
- Render all finishes: one render for each finish, plus a contact sheet.
- Before and after compare: hold `\` to see the original photo.
- Copy and paste a look from one ring to another.
- Live preview in three.js, then a final photoreal render in headless Blender, composited onto the photo with real shadows.
- Optional AI metal pass. It is off by default (see below).

## Requirements

- macOS on Apple Silicon (arm64). The packaged build targets arm64 only.
- Node.js 22.12 or newer (Vite 8 needs `^20.19.0 || >=22.12.0`; 22.12+ is the safe choice for all dependencies).
- Blender. RingHer uses `RINGHER_BLENDER` if you set it, or else the first `/Applications/Blender*.app`. The pipeline was built and tested with Blender 5.2 LTS. Older versions are not tested. The render uses Cycles on the GPU (Metal).
- Python 3 with `numpy`, `opencv-python`, `scipy` and `pillow`, for the composite step:

  ```sh
  pip3 install numpy opencv-python scipy pillow
  ```

  RingHer looks for a `python3` that has these packages. To use a specific one, set `RING_FITTER_PYTHON=/path/to/python3`.

The live preview and the PNG export work without Blender. Only the final render needs Blender and Python.

## Install

```sh
git clone https://github.com/bmvinay7/ringher.git
cd ringher
npm install
```

## Run

Start the Mac app in development mode (hot reload):

```sh
npm run app:dev
```

This uses a Vite dev server on port 3002. If no dev server runs, it starts one and stops it when you close the app.

Other commands:

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts only the web page (Vite) in a browser. |
| `npm run render:server` | Starts only the local render backend (127.0.0.1). |
| `npm test` | Runs the checks and unit tests. |
| `npm run app:build` | Builds the page and packages the Mac app (`electron-builder --mac dir --arm64`). The app goes to `.toolcraft/release/`. |

The packaged app is not signed with a Developer ID (ad hoc signing only). macOS can block it on first open. Right-click the app and select Open.

In development, final renders go to `renders/` in the project folder. In the packaged app, they go to a folder in your Documents folder.

## Bring your own ring

RingHer ships with a generic sample ring. To use your own ring, export it as a GLB file. The parts of the model must follow a naming convention, so that RingHer knows which part is metal, which part is glass, and where the screen is.

### Ring part convention

RingHer renders any ring GLB that follows a small naming convention. The full rules are in [pipeline/RING_PARTS.md](pipeline/RING_PARTS.md).

| Part | Name prefix (node, mesh or material) | Needed | Renders as |
| --- | --- | --- | --- |
| Band | `ring_band` | yes | polished metal (the chosen finish) |
| Bezel | `ring_bezel` | no | polished metal |
| Glass | `ring_glass` | no | black glass; its flat top face is the screen canvas |
| Liner | `ring_liner` | no | dark matte |

- One node named `ring` defines the frame, in millimetres (give it scale 0.001 for a real-size GLB in metres).
- The hole axis is local X, the hole centre is the origin, the screen faces +Z, and the side marker is on -Y.
- Export without Draco compression, and turn off "+Y Up" in the Blender glTF exporter.
- Put the file in `public/ring/`, set `RING_MODEL_FILE` in `src/ring/ring-model.ts`, then run `python3 pipeline/scripts/make_ring_local.py public/ring/<file>.glb`.

## How the render works

1. MediaPipe Hand Landmarker finds the hands and the index fingers in the photo. RingHer then refines the finger edges from the photo pixels.
2. You place and size each ring in the live three.js preview.
3. For the final render, RingHer sends the photo and each ring pose to a local backend (127.0.0.1 only).
4. The backend runs Blender headless (`blender -b -P`) for each ring. It renders a beauty pass, two shadow passes (with and without the ring), and a UV pass for the screen label.
5. A Python composite step puts the ring and its shadow onto the original photo.

### Optional AI metal pass

The AI metal pass is off by default. When you switch it on, RingHer sends a crop of the render to the Codex CLI that comes inside ChatGPT.app (`/Applications/ChatGPT.app`) to improve the look of the metal. A shape lock step then keeps the ring outline from the 3D model, so the AI cannot change the shape. If the Codex CLI is not found, or the pass fails, RingHer keeps the Blender result.

This pass sends image data to an outside service. Do not switch it on for photos that you cannot share.

## Limits and known issues

- macOS on Apple Silicon only. Windows and Linux are not supported.
- Blender must be at `/Applications/Blender.app`. Other paths are not detected.
- Hand detection works best with a clear view of the hand. Fingers that are cut off, blurred, or behind objects can fail.
- The ring goes on the index finger. Other fingers are not detected automatically.
- The final render is slow on large photos, because each ring runs four Blender passes.
- The AI metal pass depends on ChatGPT.app and can change in the future.

## Licence

- The RingHer app code is MIT licensed: Copyright (c) 2026 Vinay B M. See `LICENSE-APP.txt`.
- Exception: `pipeline/scripts/build_render.py` runs inside Blender and uses the Blender Python API. It is licensed GPL-2.0-or-later, as Blender asks for scripts that use its API.
- RingHer is built on Toolcraft by Pixel Point, MIT licensed. See `LICENSE.md` and `NOTICE.md`.
- Third-party code and assets keep their own licences. See `THIRD_PARTY_NOTICES.md`.

## Credits

- [Toolcraft](https://github.com/pixel-point/toolcraft) by Pixel Point, the base of this app.
- Alex Barashkov, for the idea: ask AI to build you the tool.
- [MediaPipe](https://github.com/google-ai-edge/mediapipe) by Google, for hand detection.
- [three.js](https://threejs.org/) for the live preview.
- [Blender](https://www.blender.org/) for the final render.
- [Electron](https://www.electronjs.org/) for the Mac app.
- [Mediabunny](https://github.com/Vanilagy/mediabunny) by Vanilagy, for video export.
- Studio HDRI "Studio Small 08" by Sergej Majboroda, from [Poly Haven](https://polyhaven.com/a/studio_small_08) (CC0).
- Built with [Claude Code](https://claude.com/claude-code).
