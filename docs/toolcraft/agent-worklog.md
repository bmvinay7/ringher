# Toolcraft App Agent Worklog

## Status

Mode: product

Active change: ringher-open-source-copy

This is a neutral template. Before first product delivery, replace this status with `Mode: product` and record concrete decisions. Keep later entries compact. Detailed requests and results belong in `docs/agent-journal/changes`; text command attempts live in `.toolcraft/journal/runs`.

## Decision Trail

### Change ID: ring-fitter-phase-1

- Request: build phase 1 of the ring fitter. The user marks the index finger on a hand photo, the app snaps a 3D ring model on it, each slider changes one thing, export at photo resolution.
- User-visible result: photo upload, three clicked marks (base knuckle, first joint, thumb side), two edge handles for the finger width, live three.js ring with finger holdout and contact shadow, Fit and Ring sliders, four finishes, PNG native, PNG 2x, Pose JSON, and the runtime Export PNG.
- Source checked: an earlier Python pose solver and Blender build script (ported into `src/ring/pose.ts` and `pipeline/scripts/build_render.py`).
- Decision: pose math is a TypeScript port in `src/ring/pose.ts`. Canvas sizing is `intrinsic-media`, the runtime shows the photo, the product draws only the ring layer. Marks are canvas handles (direct spatial edit), all numeric values are panel sliders (property edit).
- State mapping: marks live in the `finger.marks` value (one record for each photo file name, persisted by the runtime). Sliders are schema controls.
- Verification: `npx vitest run src/ring` passed. A scripted Chrome run on test plates gave a ring bounding box within 1 to 2.5 px of the reference poses.
- NOT DONE, kit contract: `appProductReadiness` is still `starter`. The acceptance matrix, control section inventory, performance config, renderer pipeline registration and app cover are not written. `npm run verify:delivery` was not run.
- Known blocker 1: `npm run ai:check` and `npm run test` stop with "Maximum call stack size exceeded" in `scripts/toolcraft-dom-type-children.mjs`. The kit checker recurses without end on three.js types (Object3D holds an array of Object3D) in product code. With the three.js module stubbed, the checker runs.
- Known blocker 2: `npm run typecheck` reports two errors in the signed kit files `src/toolcraft/runtime/react/timeline/*.tsx` (MotionStyle). Product files have no type errors.
- Deliberate deviation: `src/ring/ring-export.ts` owns the download of PNG native, PNG 2x and Pose JSON (OffscreenCanvas.convertToBlob, URL.createObjectURL, a temporary link). The kit reserves artifact download for its runtime export, which offers 2K, 4K and 8K only. The brief requires native and 2x. With the three.js module stubbed in a scratch copy, the kit boundary check reports 6 findings: 2 for this download (`ring-export.ts` createObjectURL and link creation) and 4 "lib.dom capability cannot be erased" findings (`ring-canvas.tsx` handle pointer events at 3 places, `ring-export.ts` photo hand-over). The 4 are not solved. `check-toolcraft-integrity.mjs` stops with the same stack overflow.
- Risks: media rotate and flip actions are not applied to the marks or the ring. Edge marks set the shadow mask, so wrong edges move the shadow edge.

### Change ID: ringher-open-source-copy

- Entry type: focused
- Request: make a clean open-source copy of RingHer that works end to end with a generic sample ring.
- Changed owner: new `pipeline/scripts/make_sample_ring.py` (procedural sample ring, Blender headless), new `pipeline/scripts/make_ring_local.py` (GLB to ring files converter), new `src/ring/ring-model.ts` and generated `src/ring/ring-model.generated.ts` (one ring config), `pipeline/RING_PARTS.md` (ring-part convention), `src/ring/pose.ts`, `ring-size.ts`, `ring-renderer.ts`, `screen-label.ts`, `screen-ui.ts`, `ring-export.ts`, `pipeline/scripts/build_render.py`, `server/render-backend.mjs`, `pipeline/assets/ui/bake_ui.py` (code-drawn sample clock screen).
- User-visible result: the app loads `public/ring/sample_ring.glb` (US 8 band with a small flat screen module). The ring parts are found by name (ring_band, ring_bezel, ring_liner, ring_glass). The AI metal pass is off unless `RINGHER_AI_METAL_PASS=1` and your own tool, reference and prompt are set.
- Verification: npm ci, npm run build, the docs check, `node --test scripts/*.test.mjs` and vitest; one backend final render with headless Blender (`docs/sample-render.png`).
- Risks: the Toolcraft integrity gate still stops on the known blockers below (checker recursion on three.js types, product boundary findings, edited signed timeline files).

Add one entry per coherent request. Give entries a stable `Change ID` and select the current one with `Active change: <id>` outside this section. Keep every entry inside this section; display order is not execution authority.

A first delivery records request, references, applied contracts, decisions, alternatives, state/output mapping, checks and risks. A later `Entry type: focused` records `Change ID`, `Request`, `Changed owner`, `User-visible result`, `Verification` and `Risks`. `Verification` describes the actual checks and their results; command mentions never authorize execution.

For a localized, user-authorized performance iteration, record only this separate domain authority in the selected entry:

```md
- Performance intent: performance-iteration
- Performance request evidence: "<verbatim exact Request quote>"
- Performance paths: ["performance-path:%5B...%5D"]
```

Missing performance intent means ordinary work. Performance evidence must be an exact nontrivial raw Request substring; paths must be unique canonical IDs. Unresolved localization creates no path authority. Run `npm run verify:delivery` for initial functional delivery or one authorized targeted iteration; full performance certification requires a separate explicit request.

## Decisions

### Renderer

- Decision: No product renderer yet.
- Reason: The starter is intentionally neutral.
- Evidence: Replace with concrete product schema, implementation and focused evidence before first delivery.

### View Interaction

- Decision: No spatial product view yet.
- Reason: The starter is intentionally neutral.
- Evidence: Replace with concrete product schema, implementation and focused evidence before first delivery.

### Interaction Ownership

- Decision: No product interaction ownership yet.
- Reason: The starter is intentionally neutral.
- Evidence: Replace with concrete product schema, implementation and focused evidence before first delivery.

### Timeline

- Decision: No product animation yet.
- Reason: The starter is intentionally neutral.
- Evidence: Replace with concrete product schema, implementation and focused evidence before first delivery.

### Layers

- Decision: No product layer workflow yet.
- Reason: The starter is intentionally neutral.
- Evidence: Replace with concrete product schema, implementation and focused evidence before first delivery.

### Controls

- Decision: No product control sections yet.
- Reason: The starter is intentionally neutral.
- Evidence: Replace with concrete product schema, implementation and focused evidence before first delivery.

### Export

- Decision: No product output yet.
- Reason: The starter is intentionally neutral.
- Evidence: Replace with concrete product schema, implementation and focused evidence before first delivery.

### Performance

- Decision: No product workload yet.
- Reason: The starter is intentionally neutral.
- Evidence: Replace with concrete product schema, implementation and focused evidence before first delivery.

Canonical control values and selected-entity isolation must follow runtime representations and the declared selection owner. Render-scale-enabled products record functional `renderScaleCoverage`; prose never substitutes for asserted backing-quality proof.

## Evidence

- Source reviewed: neutral starter schema and local Toolcraft docs.
- Contract applied: product decisions belong to the generated app; platform development history is not copied into this template.

## Verification

Protected receipts own initial/performance proof. Later edits record focused checks and text journal run IDs. Failed attempts and their retries remain separate; no screenshots, videos or binary traces are required by the journal.

## Risks

- Risk: Replace neutral decisions before first product delivery. Historical source revisions or message references that are unknown must remain explicitly unknown.

## Feature history (summary)

Later focused changes, in order: Light, Material and Photo match controls; look passes of the Blender render; select and adjust the ring on the canvas (move, twist, size, arrows, undo); Home page and projects (recent and all projects, rename, duplicate, delete to Trash); rotate 180 and live preview improvements; photo turn and flip with the marks; 3D rotation rings; ring size US 6 to 12; a quiet warning for wrong finger marks; Render all from Home; screen UI on the ring glass; own screens library and label handles; rename to RingHer; detected rings from finger edges with a start roll; Cmd+D duplicates the active ring; a sharp ring screen in the live view. Each change was checked with tsc, `npx vitest run src/ring server` and scripted runs of the dev and the packaged app in the background.
