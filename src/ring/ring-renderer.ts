import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  CubeCamera,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  Group,
  HalfFloatType,
  LatheGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearSRGBColorSpace,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Matrix3,
  NoToneMapping,
  PCFShadowMap,
  ShadowMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  RepeatWrapping,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  TextureLoader,
  Vector2,
  Vector3,
  WebGLCubeRenderTarget,
  WebGLRenderer,
  type BufferGeometry,
  type Material,
  type Object3D,
  type WebGLRenderTarget,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";

import {
  RING_HOLE_CENTRE_MM,
  transformPoint,
  type CameraSpec,
  type RingPose,
} from "./pose";
import type { AreaLight, DerivedLook, EdgeRing, ReflectionCard } from "./ring-look";
import { RING_FRAME, RING_FRAME_NODE, RING_MODEL_FILE, RING_PART_KINDS } from "./ring-model";
import { deformRingPoint } from "./ring-size";
import { labelCentreMm, labelHalfSizeMm } from "./screen-label";
import { loadScreenImage } from "./screen-source";
import { customScreenId, SCREEN_UI_WHITE_LINEAR, screenUiFile, type RingScreen } from "./screen-ui";

const RING_INNER_RADIUS_MM = RING_FRAME.innerDiameterMm / 2;
/** Holdout neck under the band, along the ring X axis from the band centre, mm. */
const NECK_HALF_MM = RING_FRAME.bandHalfWidthMm + 0.6;
const NECK_FLARE_MM = RING_FRAME.bandHalfWidthMm + 1.4;

/** Length of the ring X axis that one repeat of the brush texture covers, mm. */
const BRUSH_TEXTURE_SPAN_MM = 5;
/** Distance of the light cards from the ring, mm. */
const CARD_DISTANCE_MM = 300;
/**
 * Direct light intensity for a radiance of 1. The reflection cards in the
 * environment are the highlights now. The direct lights add only a small crisp accent.
 */
const DIRECT_LIGHT_GAIN = 0.2;
/** Ring colour tint of the Blender composite (params_template comp.tint), applied before the roll-off. */
const COMP_TINT = [1.03, 1, 0.96] as const;
/** Rows of the edge ring cylinder (smooth band edges). */
const EDGE_RING_ROWS = 24;
/** Depth of the brush lines at full amount, mm (the Blender bump distance). */
const BRUSH_DEPTH_MM = 0.1;

export type RingRect = Readonly<{ x: number; y: number; width: number; height: number }>;

export type RingRenderRequest = Readonly<{
  camera: CameraSpec;
  /** Region of the photo to render, photo px. */
  crop: RingRect;
  /** Light and material values, shared with the Blender final render. */
  look: DerivedLook;
  /** Output size of the crop region, pixels. */
  outputHeight: number;
  outputWidth: number;
  pose: RingPose;
  /** Position of the band along the ring X axis of the finger frame, mm. */
  neckOffsetMm: number;
  /** Ring inner diameter divided by the finger width (sets the holdout radius). */
  sizeFactor: number;
  /** Sub-pixel shift of this frame, output pixels. Averaged frames give clean edges. */
  jitter?: readonly [number, number];
  /** Opacity of the key light shadow on the finger, 0 = off. */
  shadowOpacity?: number;
  /** Shadow softness, 0 = sharp, 1 = soft (the key light softness). */
  shadowSoftness?: number;
  /** UI on the screen glass. Missing or "off" keeps the black glass. */
  screen?: RingScreen;
  /**
   * Ring id for the per-ring cache of the environment and the finger holdout.
   * Several rings in one photo each keep their own, so a switch between rings
   * does not build the environment again. Missing = one shared default entry.
   */
  cacheId?: string;
}>;

/** Most rings that keep a cached environment and holdout. The oldest entry is freed first. */
export const MAX_RING_CACHES = 6;

type RingCache = {
  envKey: string;
  envTarget: WebGLRenderTarget | null;
  holdoutKey: string;
  holdout: BufferGeometry | null;
};

function normaliseName(name: string): string {
  return name.replace(/[^a-z0-9]/gi, "").toLowerCase();
}

/**
 * A glTF scene node as far as the loader code needs it. Children stay
 * `unknown` here: the recursive three.js node types are only cast where used.
 */
type GltfNode = Readonly<{
  children: readonly unknown[];
  isMesh?: boolean;
  matrixWorld: Matrix4;
  name: string;
  userData: Readonly<Record<string, unknown>>;
}>;

function originalName(node: GltfNode): string {
  return typeof node.userData.name === "string" ? node.userData.name : node.name;
}

/** All nodes under `root` (root first). */
function descendants(root: GltfNode): GltfNode[] {
  const out: GltfNode[] = [];
  const stack: GltfNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as GltfNode;
    out.push(node);
    for (const child of node.children) stack.push(child as GltfNode);
  }
  return out;
}

/** The node that owns the ring frame (RING_FRAME_NODE), or null. */
function findRingNode(root: GltfNode): GltfNode | null {
  const wanted = normaliseName(RING_FRAME_NODE);
  return descendants(root).find((node) => normaliseName(originalName(node)) === wanted) ?? null;
}

/** Render kind of one mesh by the ring-part convention: node, mesh or material name prefix. */
function partKindOf(names: readonly string[]) {
  const keys = names.map(normaliseName);
  for (const [prefix, kind] of RING_PART_KINDS) {
    const key = normaliseName(prefix);
    if (keys.some((name) => name.startsWith(key))) return kind;
  }
  return null;
}

/**
 * Finger holdout: a lathe profile about the ring X axis through the hole
 * centre. It necks to the ring inner radius under the band and has the finger
 * radius outside the band, as the approved Blender holdout.
 */
function createFingerProfileGeometry(
  fingerRadius: number,
  neck: boolean,
  neckOffset = 0,
  innerRadius = RING_INNER_RADIUS_MM,
): BufferGeometry {
  const neckRadius = Math.min(innerRadius - 0.05, fingerRadius);
  const profile: (readonly [number, number])[] = neck
    ? [
        [-45, fingerRadius],
        [neckOffset - NECK_FLARE_MM, fingerRadius],
        [neckOffset - NECK_HALF_MM, neckRadius],
        [neckOffset + NECK_HALF_MM, neckRadius],
        [neckOffset + NECK_FLARE_MM, fingerRadius],
        [45, fingerRadius],
      ]
    : [
        [-45, fingerRadius],
        [45, fingerRadius],
      ];
  const geometry = new LatheGeometry(
    profile.map(([dx, radius]) => new Vector2(radius, dx)),
    96,
  );
  geometry.rotateZ(-Math.PI / 2); // lathe axis Y becomes the ring X axis
  geometry.translate(...RING_HOLE_CENTRE_MM);
  return geometry;
}

const PROJECTED_PHOTO_VERTEX = /* glsl */ `
  varying vec4 vPhotoClip;
  uniform mat4 photoProjection;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vPhotoClip = photoProjection * world;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;
const PROJECTED_PHOTO_FRAGMENT = /* glsl */ `
  varying vec4 vPhotoClip;
  uniform sampler2D photo;
  uniform float gain;
  uniform float contrast;
  void main() {
    vec2 uv = clamp(vPhotoClip.xy / vPhotoClip.w * 0.5 + 0.5, 0.0, 1.0);
    gl_FragColor = vec4(pow(texture2D(photo, uv).rgb, vec3(contrast)) * gain, 1.0);
  }
`;

/** Studio HDRI on a sphere, with the equirectangular lookup of the Blender world. */
const STUDIO_VERTEX = /* glsl */ `
  varying vec3 vDirection;
  void main() {
    vDirection = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const STUDIO_FRAGMENT = /* glsl */ `
  varying vec3 vDirection;
  uniform sampler2D map;
  uniform float strength;
  uniform float rotation;
  uniform vec3 tint;
  void main() {
    // Blender mapping: rotate 90 degrees about X (camera +Y becomes the studio
    // up axis), then turn about the studio up axis.
    vec3 d = normalize(vDirection);
    vec3 e = vec3(d.x, -d.z, d.y);
    float c = cos(rotation);
    float s = sin(rotation);
    e = vec3(e.x * c - e.y * s, e.x * s + e.y * c, e.z);
    float u = 0.5 - atan(e.y, e.x) / 6.28318530718;
    float v = atan(e.z, length(e.xy)) / 3.14159265359 + 0.5;
    gl_FragColor = vec4(min(texture2D(map, vec2(u, v)).rgb, vec3(60.0)) * strength * tint, 1.0);
  }
`;

/**
 * Black glass of the screen, as in the Blender render: no reflection of the
 * scene (the dome of the glass turns a sharp environment into lines). One
 * analytic soft card on the reflection vector plus a soft gradient from the
 * glass edge nearest to the card, times the Fresnel term of glass.
 * `position` is in ring-local mm.
 */
const GLASS_VERTEX = /* glsl */ `
  varying vec3 vWorldPosition;
  varying vec3 vWorldNormal;
  varying vec2 vRingXY;
  varying float vRingNormalZ;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorldPosition = world.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vRingXY = position.xy;
    vRingNormalZ = normal.z;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;
const GLASS_FRAGMENT = /* glsl */ `
  varying vec3 vWorldPosition;
  varying vec3 vWorldNormal;
  varying vec2 vRingXY;
  varying float vRingNormalZ;
  uniform vec3 base;
  uniform vec3 sheenColor;
  uniform vec3 sheenDir;
  uniform float cosInner;
  uniform float cosOuter;
  uniform float ambient;
  uniform float edgeGain;
  uniform float edgeStart;
  uniform float lobeGain;
  uniform vec3 edgeAxis;
  // Screen label (src/ring/screen-label.ts labelUvAt): centre and half size in ring-local mm,
  // uiTurn = (cos, sin) of minus the label rotation. The texture has flipY, so the image top is +Y.
  uniform sampler2D uiMap;
  uniform float uiGain;
  uniform vec2 uiCentre;
  uniform vec2 uiHalf;
  uniform vec2 uiTurn;
  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 i = normalize(cameraPosition - vWorldPosition);
    float ndi = dot(n, i);
    if (ndi < 0.0) { n = -n; ndi = -ndi; }
    vec3 r = 2.0 * ndi * n - i;
    float amount = lobeGain * smoothstep(cosOuter, cosInner, dot(r, sheenDir));
    // edgeAxis.xy is the key direction in the glass plane divided by the screen extent, z is the offset.
    float along = dot(vRingXY, edgeAxis.xy) - edgeAxis.z;
    amount = max(amount, edgeGain * smoothstep(edgeStart, 1.1, along));
    float fresnel = 1.0 + 24.0 * pow(1.0 - ndi, 5.0);
    vec3 colour = base + (sheenColor * amount + vec3(ambient)) * fresnel;
    if (uiGain > 0.0) {
      // OLED: the UI adds light on the top face only (as the Blender UV pass), black adds nothing.
      vec2 d = vRingXY - uiCentre;
      vec2 q = vec2(d.x * uiTurn.x - d.y * uiTurn.y, d.x * uiTurn.y + d.y * uiTurn.x);
      vec2 uv = (q + uiHalf) / (2.0 * uiHalf);
      float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0) * step(0.3, vRingNormalZ);
      vec4 texel = texture2D(uiMap, clamp(uv, 0.0, 1.0));
      // Transparent parts of a screen image are black glass.
      colour += texel.rgb * texel.a * uiGain * inside;
    }
    gl_FragColor = vec4(colour, 1.0);
    #include <colorspace_fragment>
  }
`;
/** Screen top of the ring model in ring-local mm: [min X, min Y], [max X, max Y]. */
const SCREEN_BOUNDS_MM = RING_FRAME.screenBoundsMm;

/** Fine lines for the brushed grain: the height changes along U only. */
function createBrushTexture(): Texture {
  const width = 2048;
  const canvas = new OffscreenCanvas(width, 4);
  const context = canvas.getContext("2d");
  if (context) {
    const image = context.createImageData(width, 4);
    // Three octaves of value noise, periods of about 0.6, 0.2 and 0.07 mm.
    let seed = 12345;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const octave = (cells: number): number[] => {
      const knots = Array.from({ length: cells }, random);
      return Array.from({ length: width }, (_, x) => {
        const t = (x / width) * cells;
        const i = Math.floor(t);
        const f = t - i;
        const smooth = f * f * (3 - 2 * f);
        return knots[i % cells] * (1 - smooth) + knots[(i + 1) % cells] * smooth;
      });
    };
    const a = octave(8);
    const b = octave(26);
    const c = octave(72);
    for (let x = 0; x < width; x += 1) {
      const value = Math.round(255 * (0.45 * a[x] + 0.35 * b[x] + 0.2 * c[x]));
      for (let y = 0; y < 4; y += 1) {
        const index = (y * width + x) * 4;
        image.data[index] = value;
        image.data[index + 1] = value;
        image.data[index + 2] = value;
        image.data[index + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
  }
  const texture = new Texture(canvas);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Adds the brush frame to one steel part: a tangent that turns around the ring
 * axis (axis x normal, as the Blender "around" tangent), so the anisotropic
 * highlights run along the band, and a U coordinate along X for the brush
 * lines. The CAD texture coordinates are not used.
 */
function addBrushFrame(geometry: BufferGeometry, toRing: Matrix4): void {
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  if (!position || !normal) return;
  const linear = new Matrix3().setFromMatrix4(toRing);
  const toLocal = new Matrix3().copy(linear).invert();
  const tangents = new Float32Array(position.count * 4);
  const uvs = new Float32Array(position.count * 2);
  const p = new Vector3();
  const n = new Vector3();
  const t = new Vector3();
  for (let index = 0; index < position.count; index += 1) {
    p.fromBufferAttribute(position, index).applyMatrix4(toRing);
    n.fromBufferAttribute(normal, index).applyMatrix3(linear).normalize();
    // axis x normal = (0, -n.z, n.y)
    t.set(0, -n.z, n.y);
    if (t.lengthSq() < 0.0016) {
      // Side wall of the band (the normal is along the axis): use the direction around the axis.
      t.set(0, -(p.z - RING_HOLE_CENTRE_MM[2]), p.y - RING_HOLE_CENTRE_MM[1]);
      t.addScaledVector(n, -t.dot(n));
      if (t.lengthSq() < 1e-6) t.set(0, 1, 0);
    }
    t.normalize().applyMatrix3(toLocal).normalize();
    tangents.set([t.x, t.y, t.z, 1], index * 4);
    uvs[index * 2] = p.x / BRUSH_TEXTURE_SPAN_MM;
    uvs[index * 2 + 1] =
      Math.atan2(p.z - RING_HOLE_CENTRE_MM[2], p.y - RING_HOLE_CENTRE_MM[1]) / (2 * Math.PI);
  }
  geometry.setAttribute("tangent", new BufferAttribute(tangents, 4));
  geometry.setAttribute("uv", new BufferAttribute(uvs, 2));
}

/**
 * One shared WebGL renderer for the live preview and for export. It draws the
 * CAD ring with a finger holdout on a transparent background. The photo is the
 * environment: a blurred wrap of the photo, the sharp photo behind the ring,
 * the photo projected on a finger proxy, and one soft neutral key card.
 */
export class RingRenderer {
  private static instance: RingRenderer | null = null;

  static get(): RingRenderer {
    RingRenderer.instance ??= new RingRenderer();
    return RingRenderer.instance;
  }

  readonly canvas: OffscreenCanvas;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(23, 16 / 9, 10, 5000);
  private readonly ringGroup = new Group();
  private readonly holdout: Mesh;
  /** The finger surface that shows the key light shadow of the ring. */
  private readonly shadowCatcher: Mesh<BufferGeometry, ShadowMaterial>;
  private readonly steel = new MeshPhysicalMaterial({ metalness: 1, roughness: 0.11 });
  private readonly brushTexture = createBrushTexture();
  private readonly dark = new MeshStandardMaterial({ metalness: 0, roughness: 0.3 });
  private readonly glass = new ShaderMaterial({
    fragmentShader: GLASS_FRAGMENT,
    uniforms: {
      ambient: { value: 0.0006 },
      base: { value: new Vector3(0.0003, 0.0003, 0.0003) },
      cosInner: { value: 0.99 },
      cosOuter: { value: 0.77 },
      edgeAxis: { value: new Vector3(0, 0, 0) },
      edgeGain: { value: 0 },
      edgeStart: { value: 0.3 },
      lobeGain: { value: 1 },
      sheenColor: { value: new Vector3(0, 0, 0) },
      sheenDir: { value: new Vector3(0, 1, 0) },
      uiGain: { value: 0 },
      uiMap: { value: null as Texture | null },
      uiCentre: { value: new Vector2(0, 0) },
      uiHalf: { value: new Vector2(1, 1) },
      uiTurn: { value: new Vector2(1, 0) },
    },
    vertexShader: GLASS_VERTEX,
  });
  /** Highlight roll-off of the steel, as the Blender composite: x is the start, y is the white level. */
  private readonly shoulder = { value: new Vector2(0.5, 0.95) };
  /** Contrast gamma of the reflected photo (look.reflection.gamma). */
  private readonly photoGamma = { value: 1 };

  private readonly envScene = new Scene();
  private readonly cubeTarget = new WebGLCubeRenderTarget(256, {
    generateMipmaps: false,
    magFilter: LinearFilter,
    minFilter: LinearFilter,
    type: HalfFloatType,
  });
  private readonly cubeCamera = new CubeCamera(1, 30000, this.cubeTarget);
  private readonly pmrem: PMREMGenerator;
  /** Per-ring environment and holdout, in least recently used order. */
  private readonly caches = new Map<string, RingCache>();
  /** Holdout geometry made by the constructor, freed at the first render. */
  private spareHoldout: BufferGeometry | null = null;
  private readonly sky: Mesh<SphereGeometry, MeshBasicMaterial>;
  private readonly photoSky: Mesh<SphereGeometry, MeshBasicMaterial>;
  private readonly studioSky: Mesh<SphereGeometry, ShaderMaterial>;
  private readonly rimCard: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly card: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly keyCard: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly fillCard: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly washCard: Mesh<PlaneGeometry, MeshBasicMaterial>;
  /** Hot core of the key wash: a narrow bright strip inside the wide wash (Blender `core_radiance`). */
  private readonly washCoreCard: Mesh<PlaneGeometry, MeshBasicMaterial>;
  /** Edge ring: a thin band of light around the ring in the image plane (Blender `refl_ring`). */
  private readonly edgeRing: Mesh<CylinderGeometry, MeshBasicMaterial>;
  private readonly fingerProxy: Mesh<BufferGeometry, ShaderMaterial>;

  /** Direct lights for the key and the rim: the sharp highlights that the blurred cards cannot give. */
  private readonly keyLight = new DirectionalLight(0xffffff, 0);
  private readonly rimLight = new DirectionalLight(0xffffff, 0);
  private photoTexture: Texture | null = null;
  private wrapTexture: Texture | null = null;
  private skyTexture: Texture | null = null;
  private studioReady = false;
  /** Exposure of the cards and the sky for the loaded photo. */
  private level = 0.9;
  /** Mean colour of the photo, linear, with a maximum of 1. */
  private photoMean: [number, number, number] = [1, 1, 1];
  private softTexture: Texture | null = null;
  private photoKey = "";
  /** Band shift of the ring geometry now, mm (ring size). */
  private ringShift = 0;
  /** Screen UI textures by file name. A texture is in the map once it has loaded. */
  private readonly uiTextures = new Map<string, Texture>();
  private readonly uiLoading = new Set<string>();
  private loadPromise: Promise<void> | null = null;
  private loaded = false;

  private constructor() {
    this.canvas = new OffscreenCanvas(4, 4);
    this.renderer = new WebGLRenderer({
      alpha: true,
      antialias: true,
      canvas: this.canvas,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(1);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.toneMapping = NoToneMapping;
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.pmrem = new PMREMGenerator(this.renderer);

    this.dark.color.setRGB(0.03, 0.03, 0.028, LinearSRGBColorSpace);
    // Film-like roll-off of the bright reflections, before the output colour space.
    this.steel.onBeforeCompile = (shader) => {
      shader.uniforms.ringShoulder = this.shoulder;
      shader.fragmentShader = shader.fragmentShader
        .replace("void main() {", "uniform vec2 ringShoulder;\nvoid main() {")
        .replace(
          "#include <tonemapping_fragment>",
          `gl_FragColor.rgb *= vec3(${COMP_TINT.map((value) => value.toFixed(3)).join(", ")});
          {
            // Roll-off on the brightest channel, RGB scaled together (composite.py shoulder_mode "max").
            float span = ringShoulder.y - ringShoulder.x;
            float peak = max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b));
            float rolled = ringShoulder.x + span * (1.0 - exp(-max(peak - ringShoulder.x, 0.0) / span));
            gl_FragColor.rgb *= peak > ringShoulder.x ? rolled / peak : 1.0;
          }
          #include <tonemapping_fragment>`,
        );
    };

    this.ringGroup.matrixAutoUpdate = false;
    this.scene.add(this.ringGroup, this.keyLight, this.keyLight.target, this.rimLight, this.rimLight.target);

    // Depth-only finger: hides the band where it passes behind the finger.
    this.holdout = new Mesh(
      createFingerProfileGeometry(RING_INNER_RADIUS_MM / 0.85, true),
      new MeshBasicMaterial({ colorWrite: false, side: DoubleSide }),
    );
    this.holdout.matrixAutoUpdate = false;
    this.holdout.renderOrder = -1;
    this.spareHoldout = this.holdout.geometry;
    this.scene.add(this.holdout);

    // Real shadow of the ring from the key light, on the same finger shape.
    // It is drawn after the ring and only where the finger is in front of nothing else.
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.shadowCatcher = new Mesh(
      this.holdout.geometry,
      new ShadowMaterial({ depthWrite: false, opacity: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    );
    this.shadowCatcher.matrixAutoUpdate = false;
    this.shadowCatcher.receiveShadow = true;
    this.shadowCatcher.renderOrder = 5;
    this.shadowCatcher.visible = false;
    this.scene.add(this.shadowCatcher);
    const shadow = this.keyLight.shadow;
    shadow.mapSize.set(2048, 2048);
    shadow.bias = -0.0004;
    shadow.normalBias = 0.03;

    this.sky = new Mesh(
      new SphereGeometry(9000, 48, 24),
      new MeshBasicMaterial({ side: BackSide }),
    );
    // The blurred photo and the studio add to the neutral sky.
    this.photoSky = new Mesh(
      new SphereGeometry(8800, 48, 24),
      new MeshBasicMaterial({ blending: AdditiveBlending, depthWrite: false, side: BackSide, transparent: true }),
    );
    this.studioSky = new Mesh(
      new SphereGeometry(8600, 48, 24),
      new ShaderMaterial({
        blending: AdditiveBlending,
        depthWrite: false,
        fragmentShader: STUDIO_FRAGMENT,
        side: BackSide,
        transparent: true,
        uniforms: {
          map: { value: null },
          rotation: { value: 0 },
          strength: { value: 0 },
          tint: { value: new Vector3(1, 1, 1) },
        },
        vertexShader: STUDIO_VERTEX,
      }),
    );
    this.studioSky.visible = false;
    this.card = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial());
    // Contrast gamma on the photo behind the ring, as the Blender card (refl_gamma).
    this.card.material.onBeforeCompile = (shader) => {
      shader.uniforms.photoGamma = this.photoGamma;
      shader.fragmentShader = shader.fragmentShader
        .replace("void main() {", "uniform float photoGamma;\nvoid main() {")
        .replace("#include <map_fragment>", "#include <map_fragment>\ndiffuseColor.rgb = pow(max(diffuseColor.rgb, vec3(0.0)), vec3(photoGamma));");
    };
    // Light cards have soft edges, so the flat glass shows no hard card lines.
    const glow = new OffscreenCanvas(128, 128);
    const glowContext = glow.getContext("2d");
    if (glowContext) {
      const falloff = glowContext.createRadialGradient(64, 64, 0, 64, 64, 64);
      falloff.addColorStop(0, "rgba(255,255,255,1)");
      falloff.addColorStop(0.45, "rgba(255,255,255,0.85)");
      falloff.addColorStop(1, "rgba(255,255,255,0)");
      glowContext.fillStyle = falloff;
      glowContext.fillRect(0, 0, 128, 128);
    }
    const glowTexture = new Texture(glow);
    glowTexture.needsUpdate = true;
    const cardMaterial = () =>
      new MeshBasicMaterial({ alphaMap: glowTexture, depthWrite: false, transparent: true });
    this.keyCard = new Mesh(new PlaneGeometry(1, 1), cardMaterial());
    this.rimCard = new Mesh(new PlaneGeometry(1, 1), cardMaterial());
    this.fillCard = new Mesh(new PlaneGeometry(1, 1), cardMaterial());
    // The key wash adds to what is behind it (the photo card), as in the Blender render.
    const washMaterial = cardMaterial();
    washMaterial.blending = AdditiveBlending;
    washMaterial.depthTest = false;
    this.washCard = new Mesh(new PlaneGeometry(1, 1), washMaterial);
    this.washCard.renderOrder = 10;
    const coreMaterial = cardMaterial();
    coreMaterial.blending = AdditiveBlending;
    coreMaterial.depthTest = false;
    this.washCoreCard = new Mesh(new PlaneGeometry(1, 1), coreMaterial);
    this.washCoreCard.renderOrder = 11;
    // Open cylinder around the camera axis; the vertex colours carry the band edges and the key side boost.
    this.edgeRing = new Mesh(
      new CylinderGeometry(1, 1, 1, 96, EDGE_RING_ROWS, true),
      new MeshBasicMaterial({
        blending: AdditiveBlending,
        depthTest: false,
        depthWrite: false,
        side: DoubleSide,
        transparent: true,
        vertexColors: true,
      }),
    );
    this.edgeRing.renderOrder = 12;
    this.fingerProxy = new Mesh(
      new CylinderGeometry(1, 1, 1),
      new ShaderMaterial({
        fragmentShader: PROJECTED_PHOTO_FRAGMENT,
        side: DoubleSide,
        uniforms: {
          contrast: { value: 1 },
          gain: { value: 1 },
          photo: { value: null },
          photoProjection: { value: new Matrix4() },
        },
        vertexShader: PROJECTED_PHOTO_VERTEX,
      }),
    );
    this.fingerProxy.matrixAutoUpdate = false;
    this.envScene.add(
      this.sky,
      this.photoSky,
      this.studioSky,
      this.card,
      this.keyCard,
      this.rimCard,
      this.fillCard,
      this.washCard,
      this.washCoreCard,
      this.edgeRing,
      this.fingerProxy,
    );
    this.steel.bumpMap = this.brushTexture;
    this.steel.bumpScale = 0;
  }

  /** Moves the band points for the ring size (see ring-size.ts). */
  private applyRingShift(shift: number): void {
    if (Math.abs(shift - this.ringShift) < 1e-6) return;
    this.ringShift = shift;
    for (const child of this.ringGroup.children) {
      const part = child as Mesh;
      const base = part.userData.basePositions as Float32Array | undefined;
      if (!base) continue;
      const position = part.geometry.getAttribute("position");
      const array = position.array as Float32Array;
      for (let i = 0; i < base.length; i += 3) {
        const q = deformRingPoint([base[i], base[i + 1], base[i + 2]], shift);
        array[i] = q[0];
        array[i + 1] = q[1];
        array[i + 2] = q[2];
      }
      position.needsUpdate = true;
      part.geometry.computeBoundingSphere();
    }
  }

  /** Image of a screen: built-in file or library bytes, as a texture source URL. */
  private async screenUrl(screen: RingScreen): Promise<{ url: string; revoke: boolean } | null> {
    const file = screenUiFile(screen.id);
    if (file) return { revoke: false, url: `${import.meta.env.BASE_URL}ring/ui/${file}` };
    const custom = customScreenId(screen.id);
    if (!custom) return null;
    const image = await loadScreenImage(custom);
    if (!image) return null;
    const blob = new Blob([image.bytes.slice().buffer], { type: image.mimeType || "image/png" });
    return { revoke: true, url: URL.createObjectURL(blob) };
  }

  /** Sets the screen label uniforms. Starts the texture load once; draws again when it arrives. */
  private applyScreen(screen: RingScreen | undefined): void {
    const glass = this.glass.uniforms;
    glass.uiGain.value = 0;
    if (!screen || screen.id === "off") return;
    const texture = this.uiTextures.get(screen.id);
    if (!texture) {
      if (this.uiLoading.has(screen.id)) return;
      const key = screen.id;
      this.uiLoading.add(key);
      void this.screenUrl(screen)
        .then(async (source) => {
          if (!source) return;
          try {
            const loaded = await new TextureLoader().loadAsync(source.url);
            loaded.colorSpace = SRGBColorSpace;
            loaded.generateMipmaps = true;
            loaded.minFilter = LinearMipmapLinearFilter;
            loaded.magFilter = LinearFilter;
            loaded.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
            loaded.needsUpdate = true;
            this.uiTextures.set(key, loaded);
            this.onEnvironmentChange?.();
          } finally {
            if (source.revoke) URL.revokeObjectURL(source.url);
          }
        })
        .catch(() => undefined)
        .finally(() => this.uiLoading.delete(key));
      return;
    }
    const image = texture.image as { width?: number; height?: number } | undefined;
    const aspect = image?.width && image.height ? image.width / image.height : 0;
    const [hw, hh] = labelHalfSizeMm(screen.label, aspect);
    const [cx, cy] = labelCentreMm(screen.label);
    const turn = (-screen.label.rotationDeg * Math.PI) / 180;
    glass.uiMap.value = texture;
    glass.uiCentre.value.set(cx, cy);
    glass.uiHalf.value.set(Math.max(1e-4, hw), Math.max(1e-4, hh));
    glass.uiTurn.value.set(Math.cos(turn), Math.sin(turn));
    glass.uiGain.value = SCREEN_UI_WHITE_LINEAR * Math.max(0, screen.brightness);
  }

  /** Drops a cached library screen texture (the library changed). */
  forgetScreen(id: string): void {
    const texture = this.uiTextures.get(id);
    texture?.dispose();
    this.uiTextures.delete(id);
  }

  get isReady(): boolean {
    return this.loaded && this.photoTexture !== null;
  }

  /**
   * Loads the ring model once (RING_MODEL_FILE). The ring frame is the local
   * frame of the RING_FRAME_NODE node, in mm. Without that node the scene root
   * is the frame and the file is taken as metres.
   */
  load(): Promise<void> {
    this.loadPromise ??= new GLTFLoader()
      .loadAsync(`${import.meta.env.BASE_URL}ring/${RING_MODEL_FILE}`)
      .then((gltf) => {
        gltf.scene.updateMatrixWorld(true);
        const sceneRoot = gltf.scene as unknown as GltfNode;
        const ringNode = findRingNode(sceneRoot) ?? sceneRoot;
        const toRing = new Matrix4().copy(ringNode.matrixWorld).invert();
        if (ringNode === sceneRoot) toRing.premultiply(new Matrix4().makeScale(1000, 1000, 1000));
        for (const node of descendants(ringNode)) {
          if (!node.isMesh) continue;
          const mesh = node as unknown as Mesh;
          const sourceMaterial = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as Material;
          const kind = partKindOf([originalName(node), mesh.geometry.name, sourceMaterial.name]);
          if (!kind) continue; // parts without a ring-part name are not rendered
          const partMatrix = new Matrix4().multiplyMatrices(toRing, mesh.matrixWorld);
          // All parts in ring-local millimetres: the glass shader reads them, and
          // the ring size moves the band points in this frame.
          const geometry = mesh.geometry.clone().applyMatrix4(partMatrix);
          if (kind === "steel") addBrushFrame(geometry, new Matrix4());
          const part = new Mesh(geometry, this[kind]);
          part.matrixAutoUpdate = false;
          part.castShadow = true;
          part.userData.basePositions = Float32Array.from(geometry.getAttribute("position").array as ArrayLike<number>);
          this.ringGroup.add(part);
        }
        this.loaded = true;
        // The studio HDRI of the Blender render. The preview works without it.
        void new HDRLoader()
          .loadAsync(`${import.meta.env.BASE_URL}ring/studio_small_08_2k.hdr`)
          .then((texture) => {
            texture.minFilter = LinearFilter;
            texture.magFilter = LinearFilter;
            texture.wrapS = RepeatWrapping;
            texture.needsUpdate = true;
            this.studioSky.material.uniforms.map.value = texture;
            this.studioReady = true;
            this.invalidateEnvironments();
            this.onEnvironmentChange?.();
          })
          .catch(() => undefined);
      });
    return this.loadPromise;
  }

  /** Called when the environment changed without a new request (the studio file arrived). */
  onEnvironmentChange: (() => void) | null = null;

  /** Sets the photo that the metal reflects. `key` identifies the image. */
  setPhoto(key: string, image: HTMLImageElement | ImageBitmap): void {
    if (key === this.photoKey) return;
    this.photoKey = key;
    this.invalidateEnvironments();
    this.photoTexture?.dispose();
    this.wrapTexture?.dispose();

    const photoTexture = new Texture(image);
    photoTexture.colorSpace = SRGBColorSpace;
    photoTexture.generateMipmaps = false;
    photoTexture.minFilter = LinearFilter;
    photoTexture.needsUpdate = true;
    this.photoTexture = photoTexture;

    // Surroundings that the photo does not show: a neutral studio gradient
    // (bright above, dark below) plus a blurred wrap of the photo. The two
    // parts are separate layers, so Ambient and Photo reflection are independent.
    const probe = new OffscreenCanvas(64, 64);
    const probeContext = probe.getContext("2d");
    let level = 0.9;
    if (probeContext) {
      probeContext.drawImage(image, 0, 0, 64, 64);
      const pixels = probeContext.getImageData(0, 0, 64, 64).data;
      let sum = 0;
      const mean = [0, 0, 0];
      for (let index = 0; index < pixels.length; index += 4) {
        const luma = (0.2126 * pixels[index] + 0.7152 * pixels[index + 1] + 0.0722 * pixels[index + 2]) / 255;
        sum += luma ** 2.2;
        for (let channel = 0; channel < 3; channel += 1) mean[channel] += (pixels[index + channel] / 255) ** 2.2;
      }
      level = Math.min(1.25, Math.max(0.5, 0.55 + 1.6 * (sum / (pixels.length / 4))));
      const top = Math.max(mean[0], mean[1], mean[2], 1e-6);
      this.photoMean = [mean[0] / top, mean[1] / top, mean[2] / top];
    }
    this.level = level;
    if (!this.skyTexture) {
      const sky = new OffscreenCanvas(8, 256);
      const skyContext = sky.getContext("2d");
      if (skyContext) {
        const gradient = skyContext.createLinearGradient(0, 0, 0, 256);
        gradient.addColorStop(0, "#f2f2f2");
        gradient.addColorStop(0.42, "#a8a8a8");
        gradient.addColorStop(0.58, "#6e6e6e");
        gradient.addColorStop(1, "#3a3a3a");
        skyContext.fillStyle = gradient;
        skyContext.fillRect(0, 0, 8, 256);
      }
      this.skyTexture = new Texture(sky);
      this.skyTexture.colorSpace = SRGBColorSpace;
      this.skyTexture.needsUpdate = true;
      this.sky.material.map = this.skyTexture;
      this.sky.material.needsUpdate = true;
    }
    const wrap = new OffscreenCanvas(512, 256);
    const context = wrap.getContext("2d");
    if (context) {
      context.filter = "blur(5px)";
      context.drawImage(image, 0, 0, 256, 256);
      context.translate(512, 0);
      context.scale(-1, 1);
      context.drawImage(image, 0, 0, 256, 256);
      context.setTransform(1, 0, 0, 1, 0, 0);
    }
    const wrapTexture = new Texture(wrap);
    wrapTexture.colorSpace = SRGBColorSpace;
    wrapTexture.needsUpdate = true;
    this.wrapTexture = wrapTexture;

    this.photoSky.material.map = wrapTexture;
    this.photoSky.material.needsUpdate = true;
    this.card.material.map = photoTexture;
    this.card.material.needsUpdate = true;
    // Skin in the metal: a soft copy of the photo, so skin lines do not turn
    // into hard stripes on the curved band.
    const soft = new OffscreenCanvas(
      512,
      Math.max(1, Math.round((512 * image.height) / image.width)),
    );
    const softContext = soft.getContext("2d");
    if (softContext) {
      softContext.filter = "blur(4px)";
      softContext.drawImage(image, 0, 0, soft.width, soft.height);
    }
    this.softTexture?.dispose();
    const softTexture = new Texture(soft);
    softTexture.colorSpace = SRGBColorSpace;
    softTexture.needsUpdate = true;
    this.softTexture = softTexture;
    this.fingerProxy.material.uniforms.photo.value = softTexture;
  }

  /** Every cached environment is built again at its next use. */
  private invalidateEnvironments(): void {
    for (const entry of this.caches.values()) entry.envKey = "";
  }

  /** Cache entry of a ring. A use moves it to the end; more than MAX_RING_CACHES frees the oldest. */
  private cacheFor(id: string): RingCache {
    let entry = this.caches.get(id);
    if (entry) {
      this.caches.delete(id);
    } else {
      entry = { envKey: "", envTarget: null, holdout: null, holdoutKey: "" };
    }
    this.caches.set(id, entry);
    // The default entry (no cacheId, for example the export) does not count toward the limit.
    const ringIds = [...this.caches.keys()].filter((key) => key !== "");
    for (let index = 0; ringIds.length - index > MAX_RING_CACHES; index += 1) {
      if (ringIds[index] !== id) this.forgetRing(ringIds[index]);
    }
    return entry;
  }

  /** Frees the cached environment and holdout of a ring (the ring was removed). */
  forgetRing(id: string): void {
    const entry = this.caches.get(id);
    if (!entry) return;
    this.caches.delete(id);
    entry.envTarget?.dispose();
    entry.holdout?.dispose();
  }

  private updateEnvironment(request: RingRenderRequest, centre: Vector3, entry: RingCache): void {
    const { camera, look, pose } = request;
    const { reflection } = look;
    const lights = [reflection.keyCard, reflection.rimCard, reflection.fillCard].flatMap((light) => [
      ...light.dir,
      ...light.color,
      light.radiance,
      light.sizeMm,
    ]);
    lights.push(
      ...reflection.wash.dir,
      reflection.wash.radiance,
      reflection.wash.outerDeg,
      reflection.wash.coreRadiance,
      reflection.wash.coreOuterDeg,
      reflection.edgeRing.radiance,
      reflection.edgeRing.base,
      ...reflection.edgeRing.keyDir,
      ...reflection.edgeRing.color,
      reflection.plateEnvMetal,
      reflection.plateCard,
      reflection.fingerProxy,
      reflection.hdriMetal,
      reflection.skyMetal,
      reflection.plateTint,
    );
    const key = [
      this.photoKey,
      this.studioReady,
      ...[...lights, look.hdriRotDeg].map((value) =>
        value.toFixed(3),
      ),
      camera.width,
      camera.height,
      camera.focalMmFf,
      request.sizeFactor,
      ...pose.fingerMatrix.map((value) => value.toFixed(2)),
      centre.x.toFixed(1),
      centre.y.toFixed(1),
      centre.z.toFixed(1),
    ].join("|");
    if (key === entry.envKey && entry.envTarget) {
      this.scene.environment = entry.envTarget.texture;
      return;
    }
    entry.envKey = key;

    const tanHalf = Math.tan((pose.fovVerticalDeg * Math.PI) / 360);
    const aspect = camera.width / camera.height;

    this.sky.position.copy(centre);
    // Sharp photo on a card behind the ring: what the grazing surfaces see.
    const cardDepth = -centre.z + 14;
    this.card.position.set(0, 0, -cardDepth);
    this.card.scale.set(2 * cardDepth * tanHalf * aspect, 2 * cardDepth * tanHalf, 1);
    // Same level as the Blender card; the shader applies the same contrast gamma.
    const cardLevel = Math.min(1, reflection.plateCard);
    this.card.material.color.setRGB(cardLevel, cardLevel, cardLevel, LinearSRGBColorSpace);
    // Sky layers. 0.62 and 0.38 are the shares of the gradient and of the photo.
    // The metal has its own, darker environment (look.reflection).
    const { level } = this;
    // 0.5: the preview sky is a bright neutral gradient, the Blender sky ramp is dim.
    const skyLevel = 1.5 * level * 0.62 * 0.5 * reflection.skyMetal;
    this.sky.material.color.setRGB(skyLevel, skyLevel, skyLevel, LinearSRGBColorSpace);
    const photoLevel = 1.5 * level * 0.38 * reflection.plateEnvMetal;
    this.photoSky.position.copy(centre);
    this.photoSky.material.color.setRGB(photoLevel, photoLevel, photoLevel, LinearSRGBColorSpace);
    this.photoSky.visible = photoLevel > 0;
    this.studioSky.position.copy(centre);
    this.studioSky.visible = this.studioReady && reflection.hdriMetal > 0;
    this.studioSky.material.uniforms.strength.value = reflection.hdriMetal * 0.75 * level;
    this.studioSky.material.uniforms.rotation.value = (look.hdriRotDeg * Math.PI) / 180;
    // Fill card and studio take a share of the mean photo colour.
    const tint = this.photoMean.map((value) => 1 - reflection.plateTint + reflection.plateTint * value);
    this.studioSky.material.uniforms.tint.value.set(tint[0], tint[1], tint[2]);

    // Key, rim and fill cards: the same direction, colour, size and radiance as
    // the Blender reflection cards.
    const place = (card: Mesh<PlaneGeometry, MeshBasicMaterial>, light: ReflectionCard) => {
      const side = light.sizeMm * (CARD_DISTANCE_MM / light.distMm) * 1.4;
      const gain = level * light.radiance;
      card.visible = light.radiance > 0;
      card.scale.set(side, side, 1);
      card.position
        .copy(centre)
        .add(new Vector3(...light.dir).multiplyScalar(CARD_DISTANCE_MM));
      card.lookAt(centre);
      card.material.color.setRGB(
        gain * light.color[0],
        gain * light.color[1],
        gain * light.color[2],
        LinearSRGBColorSpace,
      );
    };
    place(this.keyCard, reflection.keyCard);
    place(this.rimCard, reflection.rimCard);
    // A dim fill behind the camera: what the camera-facing metal sees.
    place(this.fillCard, {
      ...reflection.fillCard,
      color: [tint[0], tint[1], tint[2]],
    });
    // Key wash: a wide soft card on the key side, a little behind the ring.
    const { wash } = reflection;
    const washSide = 2 * CARD_DISTANCE_MM * Math.tan((Math.min(80, wash.outerDeg) * Math.PI) / 180);
    const washGain = level * wash.radiance;
    this.washCard.visible = wash.radiance > 0;
    this.washCard.scale.set(washSide, washSide, 1);
    this.washCard.position.copy(centre).add(new Vector3(...wash.dir).multiplyScalar(CARD_DISTANCE_MM));
    this.washCard.lookAt(centre);
    this.washCard.material.color.setRGB(
      washGain * wash.color[0],
      washGain * wash.color[1],
      washGain * wash.color[2],
      LinearSRGBColorSpace,
    );
    const coreSide = 2 * CARD_DISTANCE_MM * Math.tan((Math.min(80, wash.coreOuterDeg) * Math.PI) / 180) * 1.4;
    const coreGain = level * wash.coreRadiance;
    this.washCoreCard.visible = wash.coreRadiance > 0;
    this.washCoreCard.scale.set(coreSide, coreSide, 1);
    this.washCoreCard.position.copy(this.washCard.position);
    this.washCoreCard.lookAt(centre);
    this.washCoreCard.material.color.setRGB(
      coreGain * wash.color[0],
      coreGain * wash.color[1],
      coreGain * wash.color[2],
      LinearSRGBColorSpace,
    );
    this.placeEdgeRing(reflection.edgeRing, centre, level);

    // Finger proxy with the photo projected from the camera: skin in the metal.
    const fingerRadius = pose.innerDiameterMm / 2 / request.sizeFactor;
    this.fingerProxy.geometry.dispose();
    this.fingerProxy.geometry = createFingerProfileGeometry(fingerRadius, false);
    this.fingerProxy.matrix.fromArray(pose.fingerMatrix);
    const full = new PerspectiveCamera(pose.fovVerticalDeg, aspect, 1, 30000);
    full.updateProjectionMatrix();
    this.fingerProxy.material.uniforms.photoProjection.value.copy(full.projectionMatrix);
    this.fingerProxy.material.uniforms.gain.value = Math.min(1.5, reflection.fingerProxy / 0.6);
    // The same contrast gamma as the Blender reflection of the photo: dark skin shadows in the metal.
    this.fingerProxy.material.uniforms.contrast.value = reflection.gamma;
    this.photoGamma.value = reflection.gamma;

    // The probe sits above the screen, outside the finger, so the lower half
    // of the environment is skin and the upper half is the surroundings.
    this.cubeCamera.position.set(
      ...transformPoint(pose.matrix, RING_FRAME.probeMm),
    );
    this.envScene.updateMatrixWorld(true);
    this.fingerProxy.matrixWorld.copy(this.fingerProxy.matrix);
    this.cubeCamera.update(this.renderer, this.envScene);
    const next = this.pmrem.fromCubemap(this.cubeTarget.texture);
    entry.envTarget?.dispose();
    entry.envTarget = next;
    this.scene.environment = next.texture;
  }

  /**
   * The edge ring as an open cylinder of radius CARD_DISTANCE_MM around the camera axis
   * through the ring centre. Rows span the elevation band plus its soft edges; each vertex
   * colour is radiance * band(elevation) * (base + (1 - base) * max(0, azimuth . key)^power).
   */
  private placeEdgeRing(ring: EdgeRing, centre: Vector3, level: number): void {
    const mesh = this.edgeRing;
    mesh.visible = ring.radiance > 0;
    if (!mesh.visible) return;
    const rad = Math.PI / 180;
    const low = (ring.lowDeg - ring.softDeg) * rad;
    const high = (ring.highDeg + ring.softDeg) * rad;
    const geometry = mesh.geometry;
    const position = geometry.getAttribute("position");
    let colors = geometry.getAttribute("color") as BufferAttribute | undefined;
    if (!colors) {
      colors = new BufferAttribute(new Float32Array(position.count * 3), 3);
      geometry.setAttribute("color", colors);
    }
    const kx = ring.keyDir[0];
    const ky = ring.keyDir[1];
    const planar = Math.hypot(kx, ky);
    const base = planar > 1e-4 ? ring.base : 1;
    const smooth = (a: number, b: number, x: number) => {
      const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    const gain = level * ring.radiance;
    // The rows are spaced evenly in height: the band keeps its angles through atan.
    const bottom = Math.tan(low);
    const top = Math.tan(high);
    for (let i = 0; i < position.count; i += 1) {
      // CylinderGeometry: y from -0.5 to 0.5 is the height, x and z go around.
      const elevation = Math.atan(bottom + (position.getY(i) + 0.5) * (top - bottom));
      const ex = position.getX(i);
      const ey = -position.getZ(i);
      const along = planar > 1e-4 ? Math.max(0, (ex * kx + ey * ky) / planar) : 0;
      const band =
        smooth((ring.lowDeg - ring.softDeg) * rad, ring.lowDeg * rad, elevation) *
        smooth((ring.highDeg + ring.softDeg) * rad, ring.highDeg * rad, elevation);
      const value = gain * band * (base + (1 - base) * along ** ring.keyPower);
      colors.setXYZ(i, value * ring.color[0], value * ring.color[1], value * ring.color[2]);
    }
    colors.needsUpdate = true;
    mesh.rotation.set(Math.PI / 2, 0, 0);
    mesh.scale.set(CARD_DISTANCE_MM, CARD_DISTANCE_MM * (top - bottom), CARD_DISTANCE_MM);
    mesh.position.set(centre.x, centre.y, centre.z + (CARD_DISTANCE_MM * (top + bottom)) / 2);
  }

  /** Renders the ring region. Returns the shared canvas, or null if not ready. */
  render(request: RingRenderRequest): OffscreenCanvas | null {
    if (!this.loaded || !this.photoTexture) return null;
    const { camera, crop, pose } = request;
    const width = Math.max(1, Math.round(request.outputWidth));
    const height = Math.max(1, Math.round(request.outputHeight));
    const scaleX = width / crop.width;
    const scaleY = height / crop.height;

    const { look } = request;
    this.steel.color.setRGB(look.steelBase[0], look.steelBase[1], look.steelBase[2], LinearSRGBColorSpace);
    this.steel.roughness = look.steelRough;
    // Brushed grain: anisotropy (rough along the ring X axis) plus fine lines.
    const hadGrain = this.steel.anisotropy > 0;
    this.steel.anisotropy = look.steelAniso;
    this.steel.bumpScale = look.steelBrush * BRUSH_DEPTH_MM;
    if (hadGrain !== look.steelAniso > 0) this.steel.needsUpdate = true;
    this.shoulder.value.set(look.comp.shoulder[0], look.comp.shoulder[1]);
    // Glass sheen: the same values as the Blender glass.
    const sheen = look.glassSheen;
    const glass = this.glass.uniforms;
    glass.sheenColor.value.set(
      sheen.color[0] * sheen.strength,
      sheen.color[1] * sheen.strength,
      sheen.color[2] * sheen.strength,
    );
    glass.sheenDir.value.set(...sheen.dir).normalize();
    glass.cosInner.value = Math.cos((sheen.innerDeg * Math.PI) / 180);
    glass.cosOuter.value = Math.cos((sheen.outerDeg * Math.PI) / 180);
    glass.ambient.value = sheen.ambient;
    glass.lobeGain.value = sheen.lobe;
    // Key direction in the glass plane (ring-local XY), for the edge gradient.
    const m = pose.matrix;
    const lx = m[0] * sheen.dir[0] + m[1] * sheen.dir[1] + m[2] * sheen.dir[2];
    const ly = m[4] * sheen.dir[0] + m[5] * sheen.dir[1] + m[6] * sheen.dir[2];
    const planar = Math.hypot(lx, ly);
    if (planar > 1e-4 && sheen.edge > 0) {
      const ux = lx / planar;
      const uy = ly / planar;
      const [low, high] = SCREEN_BOUNDS_MM;
      const extent = (Math.abs(ux) * (high[0] - low[0])) / 2 + (Math.abs(uy) * (high[1] - low[1])) / 2;
      const offset = (((low[0] + high[0]) / 2) * ux + ((low[1] + high[1]) / 2) * uy) / extent;
      glass.edgeAxis.value.set(ux / extent, uy / extent, offset);
      glass.edgeGain.value = sheen.edge;
    } else {
      glass.edgeGain.value = 0;
    }
    glass.edgeStart.value = sheen.edgeStart;
    this.applyScreen(request.screen);

    this.applyRingShift(pose.ringShiftMm);
    this.ringGroup.matrix.fromArray(pose.matrix);
    const innerRadius = pose.innerDiameterMm / 2;
    const cache = this.cacheFor(request.cacheId ?? "");
    const holdoutKey = `${request.sizeFactor.toFixed(4)}|${request.neckOffsetMm.toFixed(2)}|${innerRadius.toFixed(3)}`;
    if (holdoutKey !== cache.holdoutKey || !cache.holdout) {
      cache.holdoutKey = holdoutKey;
      cache.holdout?.dispose();
      cache.holdout = createFingerProfileGeometry(
        innerRadius / request.sizeFactor,
        true,
        request.neckOffsetMm,
        innerRadius,
      );
    }
    this.holdout.geometry = cache.holdout;
    if (this.spareHoldout) {
      this.spareHoldout.dispose();
      this.spareHoldout = null;
    }
    this.holdout.matrix.fromArray(pose.fingerMatrix);
    this.shadowCatcher.geometry = this.holdout.geometry;
    this.shadowCatcher.matrix.fromArray(pose.fingerMatrix);

    const centre = new Vector3(...transformPoint(pose.matrix, RING_HOLE_CENTRE_MM));
    this.updateEnvironment(request, centre, cache);
    const aim = (light: DirectionalLight, source: AreaLight) => {
      light.target.position.copy(centre);
      light.position.copy(centre).add(new Vector3(...source.dir).multiplyScalar(CARD_DISTANCE_MM));
      light.color.setRGB(source.color[0], source.color[1], source.color[2], LinearSRGBColorSpace);
      // Softness must not change the level: undo the radiance rise of a small light.
      const strength = source.radiance * (source.sizeMm / source.referenceSizeMm) ** 2;
      light.intensity = Math.min(16, DIRECT_LIGHT_GAIN * this.level * strength);
      light.target.updateMatrixWorld();
      light.updateMatrixWorld();
    };
    aim(this.keyLight, look.key);
    aim(this.rimLight, look.rim);

    // Key light shadow on the finger. The shadow box follows the ring.
    const shadowOpacity = request.shadowOpacity ?? 0;
    const castShadow = shadowOpacity > 0.001;
    if (this.keyLight.castShadow !== castShadow) this.keyLight.castShadow = castShadow;
    this.shadowCatcher.visible = castShadow;
    if (castShadow) {
      this.shadowCatcher.material.opacity = Math.min(1, shadowOpacity);
      const box = this.keyLight.shadow.camera;
      box.left = -32;
      box.right = 32;
      box.top = 32;
      box.bottom = -32;
      box.near = CARD_DISTANCE_MM - 80;
      box.far = CARD_DISTANCE_MM + 80;
      box.updateProjectionMatrix();
      // Softer key light, softer shadow edge (filter radius in shadow map texels).
      this.keyLight.shadow.radius = 1.5 + 10 * Math.min(1, Math.max(0, request.shadowSoftness ?? 0.5));
      this.keyLight.shadow.needsUpdate = true;
    }

    this.renderer.setSize(width, height, false);
    this.camera.fov = pose.fovVerticalDeg;
    this.camera.aspect = camera.width / camera.height;
    this.camera.near = Math.max(5, -centre.z - 150);
    this.camera.far = -centre.z + 400;
    const [jitterX, jitterY] = request.jitter ?? [0, 0];
    this.camera.setViewOffset(
      camera.width * scaleX,
      camera.height * scaleY,
      crop.x * scaleX + jitterX,
      crop.y * scaleY + jitterY,
      width,
      height,
    );
    this.camera.updateProjectionMatrix();
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.scene, this.camera);
    return this.canvas;
  }
}
