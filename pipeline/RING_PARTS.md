# Ring-part convention

RingHer renders any ring GLB that follows these rules. The same file drives the live
three.js preview and the headless Blender final render.

## Frame

- One node named `ring` defines the ring frame. Its local units are millimetres.
  Give the node scale 0.001 if you want the GLB to be real size in metres
  (the sample ring does this).
- Without a `ring` node, the scene root is the frame and the GLB is read as metres.
- Hole axis = ring-local X. The hole centre is (0, 0, 0) unless you pass
  `--hole-centre x,y,z` to the converter.
- The screen (or the top of the ring) faces +Z.
- The side marker is on -Y. By default the app turns -Y toward the thumb.
- Keep the whole ring within 25 mm of the hole centre (render border).
- Keep a screen module within about 40 degrees of +Z around the hole axis: the
  US size change moves that zone along +Z without a change in shape and moves
  the band radially (`--head-end-deg`, `--band-start-deg`).

## Parts

Each mesh is one part. Its role comes from the node name, the mesh name or the
material name, the first one that starts with one of these prefixes (case does
not matter). Meshes without a known prefix are not rendered.

| Prefix       | Renders as                       | Needed   |
| ------------ | -------------------------------- | -------- |
| `ring_band`  | polished metal (the finish)      | yes      |
| `ring_bezel` | polished metal                   | no       |
| `ring_liner` | dark matte (inner sleeve, trim)  | no       |
| `ring_glass` | black glass; its flat top face (normal +Z, upper half of the glass) is the screen canvas | no |

Without `ring_glass` the converter writes a placeholder screen canvas and the ring has no lit screen. This no-glass path is not yet tested end to end.

## Use your own ring

1. Export your ring as GLB with the names above. Do not use Draco compression.
   In Blender, turn off "+Y Up" in the glTF exporter so the frame stays Z-up.
2. Copy it to `public/ring/` and set `RING_MODEL_FILE` in `src/ring/ring-model.ts`.
3. Run `python3 pipeline/scripts/make_ring_local.py public/ring/<file>.glb`.
   It writes `pipeline/assets/ring_local.npz`, `ring_local.json`, `ring_frame.json`
   and `src/ring/ring-model.generated.ts`, and prints the part bounding boxes.
4. Run `python3 pipeline/assets/ui/bake_ui.py` to draw the sample screen on the
   new screen canvas.

The sample ring is made by
`Blender -b -P pipeline/scripts/make_sample_ring.py -- public/ring/sample_ring.glb`.
