import * as THREE from 'three';

export type AvatarGender = 'female' | 'male';

export type AvatarEmotion =
  | 'neutral'
  | 'curious'
  | 'excited'
  | 'thoughtful'
  | 'focused'
  | 'warm'
  | 'skeptical';

export type AvatarGesture =
  | 'nod'
  | 'shake_no'
  | 'tilt_curious'
  | 'lean_in'
  | 'shrug'
  | 'look_at_artifact';

export interface LiveAvatarRigCommand {
  id: string;
  emotion?: AvatarEmotion;
  gesture?: AvatarGesture;
  headYaw?: number;
  headPitch?: number;
  headRoll?: number;
  eyeGazeX?: number;
  eyeGazeY?: number;
  shoulderShift?: number;
  hairEnergy?: number;
  personaGender?: 'auto' | 'female' | 'male';
  hold?: boolean;
}

export interface AudioBandSample {
  bass: number;
  mid: number;
  treble: number;
  energy: number;
}

export interface ConstellationRenderFrameParams {
  width: number;
  height: number;
  dpr: number;
  splitLerp: number;
  t: number;
  dt: number;
  status: 'connecting' | 'listening' | 'speaking' | 'thinking' | 'error' | 'closed';
  mode: 'grill_me' | 'general';
  isMuted: boolean;
  gender: AvatarGender;
  inSample: AudioBandSample;
  outSample: AudioBandSample;
}

interface SpringValue {
  val: number;
  vel: number;
}

interface ConstellationStarNode {
  anchor: THREE.Object3D;
  sprite: THREE.Sprite;
  baseScale: number;
  phase: number;
}

interface AnimatedHairThread {
  line: THREE.Line;
  restPositions: Float32Array;
  phase: number;
  ampScale: number;
}

interface ProceduralRigInstance {
  gender: AvatarGender;
  root: THREE.Group;
  shoulderGroup: THREE.Group;
  neckGroup: THREE.Group;
  headGroup: THREE.Group;
  eyeGroup: THREE.Group;
  leftBrowGroup: THREE.Group;
  rightBrowGroup: THREE.Group;
  leftEyeCore: THREE.Sprite;
  leftEyeGlow: THREE.Sprite;
  rightEyeCore: THREE.Sprite;
  rightEyeGlow: THREE.Sprite;
  voiceAuraSprite: THREE.Sprite;
  voiceCrescentLine: THREE.Line;
  hairThreads: AnimatedHairThread[];
  constellationNodes: ConstellationStarNode[];
  constellationPairs: Array<[number, number]>;
  constellationLineGeo: THREE.BufferGeometry;
  constellationLineMat: THREE.LineBasicMaterial;
  cloudUniforms: {
    uTime: { value: number };
    uEnergy: { value: number };
    uHairEnergy: { value: number };
  };
  disposeFns: Array<() => void>;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function stepSpring(s: SpringValue, target: number, stiffness: number, damping: number, dt: number): number {
  const safeDt = clamp(dt, 0.001, 0.045);
  const force = (target - s.val) * stiffness;
  s.vel = (s.vel + force * safeDt) * Math.exp(-damping * safeDt);
  s.val += s.vel * safeDt;
  return s.val;
}

/** Crisp razor-tapered 4-point celestial diffraction flare texture */
function createStarlightTexture(size = 128): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;

  const aura = ctx.createRadialGradient(half, half, 0, half, half, half);
  aura.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  aura.addColorStop(0.05, 'rgba(224, 244, 255, 0.90)');
  aura.addColorStop(0.15, 'rgba(110, 195, 255, 0.34)');
  aura.addColorStop(0.42, 'rgba(56, 130, 246, 0.05)');
  aura.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = aura;
  ctx.fillRect(0, 0, size, size);

  const drawNeedle = (angleRad: number, length: number, width: number, alpha: number) => {
    ctx.save();
    ctx.translate(half, half);
    ctx.rotate(angleRad);
    const grad = ctx.createLinearGradient(-length, 0, length, 0);
    grad.addColorStop(0, 'rgba(147, 197, 253, 0)');
    grad.addColorStop(0.32, `rgba(186, 230, 253, ${(alpha * 0.45).toFixed(3)})`);
    grad.addColorStop(0.5, `rgba(255, 255, 255, ${alpha.toFixed(3)})`);
    grad.addColorStop(0.68, `rgba(186, 230, 253, ${(alpha * 0.45).toFixed(3)})`);
    grad.addColorStop(1, 'rgba(147, 197, 253, 0)');

    ctx.beginPath();
    ctx.moveTo(-length, 0);
    ctx.quadraticCurveTo(0, -width, length, 0);
    ctx.quadraticCurveTo(0, width, -length, 0);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();
  };

  drawNeedle(0, half * 0.98, half * 0.024, 0.95);
  drawNeedle(Math.PI * 0.5, half * 0.86, half * 0.02, 0.85);
  drawNeedle(Math.PI * 0.25, half * 0.3, half * 0.013, 0.32);
  drawNeedle(-Math.PI * 0.25, half * 0.3, half * 0.013, 0.32);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Soft circular radial bloom texture */
function createRadialGlowTexture(size = 128): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.18, 'rgba(215, 242, 255, 0.82)');
  grad.addColorStop(0.45, 'rgba(96, 175, 255, 0.32)');
  grad.addColorStop(0.78, 'rgba(37, 99, 235, 0.06)');
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Subtle distant spiral galaxy sprite for deep space periphery */
function createDistantGalaxyTexture(size = 256): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;

  const core = ctx.createRadialGradient(half, half, 0, half, half, half * 0.4);
  core.addColorStop(0, 'rgba(219, 234, 254, 0.68)');
  core.addColorStop(0.25, 'rgba(125, 211, 252, 0.22)');
  core.addColorStop(1, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, size, size);

  for (let arm = 0; arm < 2; arm++) {
    const baseAngle = arm * Math.PI;
    for (let i = 0; i < 180; i++) {
      const f = i / 180;
      const angle = baseAngle + f * Math.PI * 2.5 + (Math.random() - 0.5) * 0.45;
      const r = 8 + f * (half * 0.76) + (Math.random() - 0.5) * 14;
      const x = half + Math.cos(angle) * r;
      const y = half + Math.sin(angle) * r * 0.48;
      const a = (1 - f) * (0.1 + Math.random() * 0.26);
      ctx.fillStyle = `rgba(186, 230, 253, ${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, 0.7 + Math.random() * 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Tapered glowing light-calligraphy stroke from CatmullRomCurve3 (fades smoothly to 0 at both ends) */
function createTaperedSilkLine(
  controlPoints: THREE.Vector3[],
  segments: number,
  colorHex: number,
  maxOpacity: number
): { line: THREE.Line; dispose: () => void } {
  const curve = new THREE.CatmullRomCurve3(controlPoints, false, 'centripetal', 0.5);
  const pts = curve.getPoints(segments);
  const pos = new Float32Array(pts.length * 3);
  const taper = new Float32Array(pts.length);

  for (let i = 0; i < pts.length; i++) {
    pos[i * 3] = pts[i].x;
    pos[i * 3 + 1] = pts[i].y;
    pos[i * 3 + 2] = pts[i].z;
    const u = i / Math.max(1, pts.length - 1);
    taper[i] = Math.sin(u * Math.PI);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aTaper', new THREE.BufferAttribute(taper, 1));

  const color = new THREE.Color(colorHex);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: color },
      uOpacity: { value: maxOpacity },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: `
      attribute float aTaper;
      varying float vTaper;
      void main() {
        vTaper = aTaper;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vTaper;
      void main() {
        float a = pow(clamp(vTaper, 0.0, 1.0), 0.72) * uOpacity;
        if (a < 0.005) discard;
        gl_FragColor = vec4(uColor, a);
      }
    `,
  });

  const line = new THREE.Line(geo, mat);
  return {
    line,
    dispose: () => {
      geo.dispose();
      mat.dispose();
    },
  };
}

export class ConstellationThreeScene {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;

  private starTex: THREE.CanvasTexture;
  private glowTex: THREE.CanvasTexture;
  private galaxyTex: THREE.CanvasTexture;

  private starfieldUniforms = { uTime: { value: 0 }, uEnergy: { value: 0 } };
  private volumetricUniforms = { uTime: { value: 0 }, uEnergy: { value: 0 } };
  private dustUniforms = { uTime: { value: 0 }, uEnergy: { value: 0 } };
  private nebulaUniforms = { uTime: { value: 0 }, uEnergy: { value: 0 } };

  private ringGroup = new THREE.Group();
  private orbitRingConfigs: Array<{ pivot: THREE.Group; speed: number; baseTiltX: number; baseTiltZ: number }> = [];
  private galaxySprites: THREE.Sprite[] = [];
  private sceneDisposables: Array<() => void> = [];

  private rigs = new Map<AvatarGender, ProceduralRigInstance>();
  private activeGender: AvatarGender = 'female';
  private activeRig: ProceduralRigInstance;
  private disposed = false;

  // Rig springs & motion state
  private voicePulseSpring: SpringValue = { val: 0, vel: 0 };
  private browLiftSpring: SpringValue = { val: 0.05, vel: 0 };
  private browPinchSpring: SpringValue = { val: 0, vel: 0 };
  private yawSpring: SpringValue = { val: -0.15, vel: 0 };
  private pitchSpring: SpringValue = { val: 0.02, vel: 0 };
  private rollSpring: SpringValue = { val: 0, vel: 0 };
  private gazeXSpring: SpringValue = { val: 0, vel: 0 };
  private gazeYSpring: SpringValue = { val: 0, vel: 0 };
  private shoulderSpring: SpringValue = { val: 0, vel: 0 };
  private hairEnergySpring: SpringValue = { val: 0.3, vel: 0 };

  private smoothInEnergy = 0;
  private smoothOutEnergy = 0;
  private nextBlinkAt = 2.4;
  private blinkAmount = 0;
  private isDoubleBlinking = false;
  private lastSaccadeAt = 0;
  private saccadeTargetX = 0;
  private saccadeTargetY = 0;

  // Tool rig command state
  private activeEmotion: AvatarEmotion = 'neutral';
  private activeGesture: AvatarGesture | null = null;
  private gestureStartAt = 0;
  private gestureDuration = 1.6;
  private cmdYaw = 0;
  private cmdPitch = 0;
  private cmdRoll = 0;
  private cmdGazeX = 0;
  private cmdGazeY = 0;
  private cmdShoulder = 0;
  private cmdHairEnergy = 0.3;
  private cmdHoldUntil = 0;

  private lastW = 0;
  private lastH = 0;
  private lastDpr = 1;
  private tmpVecA = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.setClearColor(0x04070d, 1);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(34, 16 / 9, 0.04, 40);
    this.camera.position.set(0, 0.015, 0.78);
    this.camera.lookAt(0, 0.0, 0);

    this.starTex = createStarlightTexture(128);
    this.glowTex = createRadialGlowTexture(128);
    this.galaxyTex = createDistantGalaxyTexture(256);

    this.setupBackdropCosmos();
    this.setupVolumetricGalaxyClouds();
    this.setupMilkyWayRings();

    // Build both subtle Male & Female procedural celestial rigs cleanly
    const femaleRig = this.buildProceduralRig('female');
    const maleRig = this.buildProceduralRig('male');
    maleRig.root.visible = false;
    this.rigs.set('female', femaleRig);
    this.rigs.set('male', maleRig);
    this.activeRig = femaleRig;
  }

  private setupBackdropCosmos(): void {
    const haloMat = new THREE.SpriteMaterial({
      map: this.glowTex,
      color: 0x334155,
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const haloSprite = new THREE.Sprite(haloMat);
    haloSprite.position.set(0, 0.01, -0.95);
    haloSprite.scale.set(2.3, 1.9, 1);
    this.scene.add(haloSprite);
    this.sceneDisposables.push(() => haloMat.dispose());

    const galaxyPlacements: Array<[number, number, number, number, number]> = [
      [-0.78, 0.34, -2.1, 0.44, 0.25],
      [0.86, -0.14, -2.3, 0.56, -0.32],
      [-0.95, -0.36, -2.5, 0.38, 0.48],
    ];
    for (const [gx, gy, gz, gScale, rot] of galaxyPlacements) {
      const mat = new THREE.SpriteMaterial({
        map: this.galaxyTex,
        color: 0xbfdbfe,
        transparent: true,
        opacity: 0.25,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        rotation: rot,
      });
      const sp = new THREE.Sprite(mat);
      sp.position.set(gx, gy, gz);
      sp.scale.set(gScale, gScale, 1);
      this.scene.add(sp);
      this.galaxySprites.push(sp);
      this.sceneDisposables.push(() => mat.dispose());
    }

    const starCount = 480;
    const pos = new Float32Array(starCount * 3);
    const seed = new Float32Array(starCount);
    const size = new Float32Array(starCount);
    for (let i = 0; i < starCount; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 4.2;
      pos[i * 3 + 1] = (Math.random() - 0.5) * 2.6;
      pos[i * 3 + 2] = -0.35 - Math.random() * 2.8;
      seed[i] = Math.random() * Math.PI * 2;
      size[i] = Math.random() < 0.08 ? 4.2 + Math.random() * 4.5 : 1.3 + Math.random() * 2.2;
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    starGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));

    const starMat = new THREE.ShaderMaterial({
      uniforms: this.starfieldUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute float aSeed;
        attribute float aSize;
        uniform float uTime;
        uniform float uEnergy;
        varying float vAlpha;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = aSize * (1.2 + uEnergy * 0.25) / max(0.8, -mv.z * 0.5);
          vAlpha = 0.25 + 0.65 * (0.5 + 0.5 * sin(uTime * 1.4 + aSeed * 3.1));
        }
      `,
      fragmentShader: `
        varying float vAlpha;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c) * 2.0;
          if (d > 1.0) discard;
          float core = exp(-d * d * 5.2);
          gl_FragColor = vec4(vec3(0.82, 0.93, 1.0), core * vAlpha * 0.72);
        }
      `,
    });

    this.scene.add(new THREE.Points(starGeo, starMat));
    this.sceneDisposables.push(() => {
      starGeo.dispose();
      starMat.dispose();
    });
  }

  /** Layer 1: Staggered depth-layered domain-warped FBM liquid galaxy cloud core */
  private setupVolumetricGalaxyClouds(): void {
    const cloudConfigs = [
      { z: -0.22, w: 1.08, h: 0.92, seed: 1.2, alphaScale: 0.22, rotZ: 0.18 },
      { z: -0.09, w: 0.84, h: 0.76, seed: 4.7, alphaScale: 0.17, rotZ: -0.22 },
      { z: 0.01, w: 0.66, h: 0.64, seed: 8.3, alphaScale: 0.13, rotZ: 0.08 },
    ];

    for (const cfg of cloudConfigs) {
      const geo = new THREE.PlaneGeometry(cfg.w, cfg.h, 1, 1);
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: this.volumetricUniforms.uTime,
          uEnergy: this.volumetricUniforms.uEnergy,
          uSeed: { value: cfg.seed },
          uAlphaScale: { value: cfg.alphaScale },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform float uTime;
          uniform float uEnergy;
          uniform float uSeed;
          uniform float uAlphaScale;
          varying vec2 vUv;

          float h21(vec2 p) {
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
          }
          float n2(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x),
                       mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y);
          }
          float fbm(vec2 p) {
            float v = 0.0;
            float a = 0.54;
            mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
            for (int i = 0; i < 4; i++) {
              v += a * n2(p);
              p = rot * p * 2.02;
              a *= 0.48;
            }
            return v;
          }

          void main() {
            vec2 centered = (vUv - 0.5) * 2.0;
            float radial = length(vec2(centered.x * 1.05, centered.y * 0.92));
            float mask = exp(-radial * radial * 2.45);
            if (mask < 0.01) discard;

            float t = uTime * 0.16;
            vec2 p = centered * 2.1 + vec2(uSeed, -uSeed * 0.6);
            vec2 q = vec2(fbm(p + vec2(t, -t * 0.6)), fbm(p + vec2(5.2, 1.3) - vec2(t * 0.7, t * 0.5)));
            float r = fbm(p + 1.85 * q + vec2(0.0, -t * 0.85));

            // Liquid nebula filaments
            float ridge = pow(smoothstep(0.28, 0.88, r), 1.45);
            float silkSwirl = smoothstep(0.42, 0.82, length(q) * 0.72);

            vec3 cMidnight = vec3(0.025, 0.045, 0.085);
            vec3 cSapphire = vec3(0.22, 0.36, 0.56);
            vec3 cIndigo = vec3(0.32, 0.42, 0.60);
            vec3 cCyan = vec3(0.76, 0.88, 0.98);

            vec3 col = mix(cMidnight, cSapphire, ridge);
            col = mix(col, cIndigo, silkSwirl * 0.25);
            col += cCyan * pow(ridge, 2.2) * (0.38 + uEnergy * 0.32);

            float alpha = mask * (0.35 + ridge * 0.65) * uAlphaScale * (1.0 + uEnergy * 0.36);
            gl_FragColor = vec4(col, alpha);
          }
        `,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(0, 0.01, cfg.z);
      mesh.rotation.z = cfg.rotZ;
      this.scene.add(mesh);
      this.sceneDisposables.push(() => {
        geo.dispose();
        mat.dispose();
      });
    }
  }

  /** Layer 2: Lush sweeping 3D Milky Way nebula ribbons + stardust river + thin orbital astrolabe arcs */
  private setupMilkyWayRings(): void {
    this.ringGroup.position.set(0, 0.0, 0);
    this.scene.add(this.ringGroup);

    const bandConfigs = [
      { rx: 0.37, rz: 0.145, tiltX: 0.26, tiltZ: 0.38, width: 0.135, count: 2100, speed: 0.088, lineOpacity: 0.21, tint: 0 },
      { rx: 0.31, rz: 0.125, tiltX: -0.21, tiltZ: -0.35, width: 0.11, count: 1650, speed: -0.07, lineOpacity: 0.16, tint: 1 },
      { rx: 0.44, rz: 0.175, tiltX: 0.12, tiltZ: 0.21, width: 0.14, count: 1450, speed: 0.055, lineOpacity: 0.14, tint: 0.5 },
    ];

    for (const band of bandConfigs) {
      const pivot = new THREE.Group();
      pivot.rotation.set(band.tiltX, 0, band.tiltZ);
      this.ringGroup.add(pivot);
      this.orbitRingConfigs.push({
        pivot,
        speed: band.speed,
        baseTiltX: band.tiltX,
        baseTiltZ: band.tiltZ,
      });

      const segs = 96;
      const posArr = new Float32Array((segs + 1) * 2 * 3);
      const uvArr = new Float32Array((segs + 1) * 2 * 2);
      const indices: number[] = [];
      for (let i = 0; i <= segs; i++) {
        const u = i / segs;
        const theta = u * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        const innerScale = 1 - band.width;
        const outerScale = 1 + band.width;
        const vOff = Math.sin(theta * 3.0 + band.tiltZ * 4.0) * 0.012;

        const base = i * 6;
        posArr[base] = cosT * band.rx * innerScale;
        posArr[base + 1] = vOff;
        posArr[base + 2] = sinT * band.rz * innerScale;
        posArr[base + 3] = cosT * band.rx * outerScale;
        posArr[base + 4] = -vOff;
        posArr[base + 5] = sinT * band.rz * outerScale;

        const uvBase = i * 4;
        uvArr[uvBase] = u;
        uvArr[uvBase + 1] = 0;
        uvArr[uvBase + 2] = u;
        uvArr[uvBase + 3] = 1;

        if (i < segs) {
          const a = i * 2;
          const b = a + 1;
          const c = a + 2;
          const d = a + 3;
          indices.push(a, b, c, b, d, c);
        }
      }

      const ribbonGeo = new THREE.BufferGeometry();
      ribbonGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
      ribbonGeo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
      ribbonGeo.setIndex(indices);

      const ribbonMat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: this.nebulaUniforms.uTime,
          uEnergy: this.nebulaUniforms.uEnergy,
          uBandSeed: { value: band.tint * 4.7 + band.tiltX * 3.0 },
        },
        side: THREE.DoubleSide,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform float uTime;
          uniform float uEnergy;
          uniform float uBandSeed;
          varying vec2 vUv;

          float h21(vec2 p) {
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
          }
          float n2(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x),
                       mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y);
          }
          float fbm2(vec2 p) {
            float v = 0.0;
            float a = 0.55;
            for (int i = 0; i < 3; i++) {
              v += a * n2(p);
              p *= 2.07;
              a *= 0.48;
            }
            return v;
          }

          void main() {
            float crossDist = abs(vUv.y - 0.5) * 2.0;
            float radialEnv = pow(max(0.0, 1.0 - crossDist), 1.85);
            float angle = vUv.x * 6.2831853;
            vec2 flowCoord = vec2(cos(angle) * 2.4 + uTime * 0.14, sin(angle) * 2.4 - uTime * 0.11) + vec2(vUv.y * 2.8, uBandSeed);
            float n1 = fbm2(flowCoord);
            float n2Val = fbm2(flowCoord * 1.9 + vec2(n1 * 1.4, -uTime * 0.18));
            float wisp = smoothstep(0.22, 0.86, n2Val);

            vec3 colSapphire = vec3(0.28, 0.44, 0.64);
            vec3 colIce = vec3(0.84, 0.92, 0.99);
            vec3 colViolet = vec3(0.46, 0.56, 0.72);
            vec3 col = mix(colSapphire, colViolet, smoothstep(0.35, 0.75, n1) * 0.35);
            col = mix(col, colIce, smoothstep(0.45, 0.88, n2Val));

            float alpha = radialEnv * wisp * (0.26 + uEnergy * 0.16);
            if (alpha < 0.005) discard;
            gl_FragColor = vec4(col, alpha);
          }
        `,
      });
      pivot.add(new THREE.Mesh(ribbonGeo, ribbonMat));

      const linePositions: number[] = [];
      for (let i = 0; i < 128; i++) {
        const theta = (i / 128) * Math.PI * 2;
        linePositions.push(Math.cos(theta) * band.rx, 0, Math.sin(theta) * band.rz);
      }
      const loopGeo = new THREE.BufferGeometry();
      loopGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
      const loopMat = new THREE.LineBasicMaterial({
        color: 0xbae6fd,
        transparent: true,
        opacity: band.lineOpacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      pivot.add(new THREE.LineLoop(loopGeo, loopMat));

      const dustPos = new Float32Array(band.count * 3);
      const dustSeed = new Float32Array(band.count);
      const dustSize = new Float32Array(band.count);
      const dustBright = new Float32Array(band.count);

      for (let i = 0; i < band.count; i++) {
        const theta = Math.random() * Math.PI * 2;
        const gaussian = ((Math.random() + Math.random() + Math.random()) / 3 - 0.5) * 2;
        const radialOffset = gaussian * (band.width * 0.45);
        const vertOffset = ((Math.random() + Math.random()) / 2 - 0.5) * 0.026;

        const rX = band.rx + radialOffset;
        const rZ = band.rz + radialOffset * (band.rz / band.rx);

        dustPos[i * 3] = Math.cos(theta) * rX;
        dustPos[i * 3 + 1] = vertOffset;
        dustPos[i * 3 + 2] = Math.sin(theta) * rZ;

        dustSeed[i] = Math.random() * 100.0;
        const isSpark = Math.random() < 0.042;
        dustSize[i] = isSpark ? 4.8 + Math.random() * 4.2 : 1.0 + Math.random() * 2.2;
        dustBright[i] = isSpark ? 0.95 : 0.24 + Math.random() * 0.54;
      }

      const dustGeo = new THREE.BufferGeometry();
      dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
      dustGeo.setAttribute('aSeed', new THREE.BufferAttribute(dustSeed, 1));
      dustGeo.setAttribute('aSize', new THREE.BufferAttribute(dustSize, 1));
      dustGeo.setAttribute('aBright', new THREE.BufferAttribute(dustBright, 1));

      const dustMat = new THREE.ShaderMaterial({
        uniforms: this.dustUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `
          attribute float aSeed;
          attribute float aSize;
          attribute float aBright;
          uniform float uTime;
          uniform float uEnergy;
          varying float vAlpha;
          varying float vTint;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            gl_Position = projectionMatrix * mv;
            float dist = max(0.32, -mv.z);
            gl_PointSize = clamp(aSize * (1.0 + uEnergy * 0.35) / dist, 1.0, 12.0);
            float twinkle = 0.62 + 0.38 * sin(uTime * 2.4 + aSeed);
            vAlpha = aBright * twinkle * (0.76 + uEnergy * 0.34);
            vTint = fract(aSeed * 0.618);
          }
        `,
        fragmentShader: `
          varying float vAlpha;
          varying float vTint;
          void main() {
            vec2 c = gl_PointCoord - 0.5;
            float d = length(c) * 2.0;
            if (d > 1.0) discard;
            float soft = exp(-d * d * 4.8);
            vec3 c1 = vec3(0.68, 0.82, 0.96);
            vec3 c2 = vec3(0.96, 0.98, 1.0);
            vec3 col = mix(c1, c2, vTint);
            gl_FragColor = vec4(col, soft * vAlpha);
          }
        `,
      });
      pivot.add(new THREE.Points(dustGeo, dustMat));

      for (let s = 0; s < 5; s++) {
        const theta = (s / 5) * Math.PI * 2 + band.tiltZ;
        const spMat = new THREE.SpriteMaterial({
          map: this.starTex,
          color: 0xe0f2fe,
          transparent: true,
          opacity: 0.78,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const sp = new THREE.Sprite(spMat);
        sp.position.set(
          Math.cos(theta) * band.rx,
          (Math.random() - 0.5) * 0.012,
          Math.sin(theta) * band.rz
        );
        const sc = 0.018 + Math.random() * 0.014;
        sp.scale.set(sc, sc, 1);
        pivot.add(sp);
        this.sceneDisposables.push(() => spMat.dispose());
      }

      this.sceneDisposables.push(() => {
        ribbonGeo.dispose();
        ribbonMat.dispose();
        loopGeo.dispose();
        loopMat.dispose();
        dustGeo.dispose();
        dustMat.dispose();
      });
    }
  }

  /** Layers 3–5: Procedural Minimalist Celestial Bust Accent (No Cartoon Doll/Lips/Clothes!) */
  private buildProceduralRig(gender: AvatarGender): ProceduralRigInstance {
    const isMale = gender === 'male';
    const root = new THREE.Group();
    this.scene.add(root);

    const shoulderGroup = new THREE.Group();
    const neckGroup = new THREE.Group();
    neckGroup.position.set(0, -0.055, 0);
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.115, 0); // Center of head ≈ y = +0.06

    root.add(shoulderGroup);
    shoulderGroup.add(neckGroup);
    neckGroup.add(headGroup);

    const cloudUniforms = {
      uTime: { value: 0 },
      uEnergy: { value: 0 },
      uHairEnergy: { value: 0.3 },
    };
    const disposeFns: Array<() => void> = [];

    // Subtle facial proportion tuning (minimalist sculptural accent)
    const jawWidth = isMale ? 0.088 : 0.076;
    const cheekWidth = isMale ? 0.096 : 0.089;
    const headHeight = isMale ? 0.132 : 0.122;
    const shWidth = isMale ? 0.225 : 0.195;

    // -----------------------------------------------------------------
    // Layer 3: Sculpted Stardust-Cloud Silhouette Presence (head + shoulders)
    // -----------------------------------------------------------------
    const addCurlCloudPoints = (
      host: THREE.Group,
      count: number,
      sampleFn: (idx: number) => { x: number; y: number; z: number; size: number; alpha: number }
    ) => {
      const pos = new Float32Array(count * 3);
      const seed = new Float32Array(count);
      const size = new Float32Array(count);
      const bright = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        const s = sampleFn(i);
        pos[i * 3] = s.x;
        pos[i * 3 + 1] = s.y;
        pos[i * 3 + 2] = s.z;
        seed[i] = Math.random() * 6.28318;
        size[i] = s.size;
        bright[i] = s.alpha;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
      geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
      geo.setAttribute('aBright', new THREE.BufferAttribute(bright, 1));

      const mat = new THREE.ShaderMaterial({
        uniforms: cloudUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: `
          attribute float aSeed;
          attribute float aSize;
          attribute float aBright;
          uniform float uTime;
          uniform float uEnergy;
          uniform float uHairEnergy;
          varying float vAlpha;
          varying float vTint;
          void main() {
            vec3 p = position;
            float flow = uTime * (0.95 + uHairEnergy * 0.55);
            // Gentle fluid nebula drift keeping silhouette sculptural yet alive
            float driftScale = 0.0045 + uEnergy * 0.0065;
            p.x += sin(flow + aSeed * 3.0 + p.y * 16.0) * driftScale;
            p.y += cos(flow * 0.85 + aSeed * 2.5 + p.x * 14.0) * driftScale * 0.8;
            p.z += sin(flow * 0.7 + aSeed * 4.0) * driftScale;

            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = clamp(aSize * (1.0 + uEnergy * 0.35) / max(0.32, -mv.z), 1.0, 10.5);
            vAlpha = aBright * (0.72 + 0.28 * sin(uTime * 1.9 + aSeed * 5.0)) * (0.85 + uEnergy * 0.4);
            vTint = fract(aSeed * 0.618);
          }
        `,
        fragmentShader: `
          varying float vAlpha;
          varying float vTint;
          void main() {
            vec2 c = gl_PointCoord - 0.5;
            float d = length(c) * 2.0;
            if (d > 1.0) discard;
            float soft = exp(-d * d * 3.6);
            vec3 c1 = vec3(0.58, 0.75, 0.92);
            vec3 c2 = vec3(0.92, 0.96, 1.0);
            vec3 col = mix(c1, c2, vTint);
            gl_FragColor = vec4(col, soft * vAlpha);
          }
        `,
      });
      host.add(new THREE.Points(geo, mat));
      disposeFns.push(() => {
        geo.dispose();
        mat.dispose();
      });
    };

    // Head celestial stardust veil + flowing crown hair wisps
    addCurlCloudPoints(headGroup, 2100, (i) => {
      const modeRoll = i / 2100;
      if (modeRoll < 0.52) {
        // Silky shell along oval contour + soft interior mist (zero nose-cone / zero mouth cavity)
        const u = Math.random() * Math.PI * 2;
        const v = (Math.random() - 0.5) * Math.PI;
        const edgeBias = 0.86 + Math.random() * 0.18;
        const cosV = Math.cos(v);
        const rx = v > 0 ? cheekWidth : jawWidth + (cheekWidth - jawWidth) * Math.cos(v);
        const x = Math.sin(u) * cosV * rx * edgeBias;
        const y = Math.sin(v) * headHeight * edgeBias;
        const z = Math.cos(u) * cosV * 0.088 * edgeBias;
        const isRim = Math.abs(Math.cos(u)) < 0.45 ? 1.0 : 0.45;
        return {
          x,
          y,
          z,
          size: 1.5 + Math.random() * 2.6,
          alpha: (0.14 + isRim * 0.24) * (1 - Math.max(0, -y / headHeight) * 0.35),
        };
      } else {
        // Flowing liquid cosmic hair mist drifting off crown & behind ears/neck
        const t = Math.random();
        const side = Math.random() > 0.5 ? 1 : -1;
        const arcAngle = (Math.random() - 0.5) * 1.9;
        const lengthMult = isMale ? 0.52 : 1.05;
        const r = cheekWidth * (1.02 + t * 0.42 * lengthMult);
        const x = side * Math.abs(Math.sin(arcAngle * 0.7 + 0.45)) * r + (Math.random() - 0.5) * 0.025;
        const y = headHeight * (0.95 - t * (1.42 * lengthMult)) + (Math.random() - 0.5) * 0.022;
        const z = -0.025 - t * 0.07 + Math.cos(arcAngle) * 0.035;
        return {
          x,
          y,
          z,
          size: 1.8 + Math.random() * 3.4,
          alpha: (1 - t * 0.72) * (0.18 + Math.random() * 0.28),
        };
      }
    });

    // Dissolving collarbone / shoulder / chest stardust cloud
    addCurlCloudPoints(shoulderGroup, 1300, () => {
      const frac = Math.random(); // 0..1 across torso dissolve
      const x = (Math.random() * 2 - 1) * shWidth * (0.75 + Math.random() * 0.35);
      const shoulderArcY = -0.07 - Math.pow(Math.abs(x) / shWidth, 1.5) * 0.095;
      const y = shoulderArcY - frac * 0.145;
      const z = (Math.random() - 0.5) * 0.08 - Math.abs(x) * 0.15;
      const centerFade = 1 - Math.min(1, Math.abs(x) / (shWidth * 1.1));
      const vertFade = Math.pow(1 - frac, 1.35);
      return {
        x,
        y,
        z,
        size: 1.6 + Math.random() * 3.0,
        alpha: centerFade * vertFade * (0.18 + Math.random() * 0.26),
      };
    });

    // -----------------------------------------------------------------
    // Layer 4: Tapered Glowing Celestial Light-Calligraphy Contours
    // -----------------------------------------------------------------
    const addSilkLine = (
      host: THREE.Group,
      pts: THREE.Vector3[],
      segments: number,
      colorHex: number,
      opacity: number
    ) => {
      const { line, dispose } = createTaperedSilkLine(pts, segments, colorHex, opacity);
      host.add(line);
      disposeFns.push(dispose);
      return line;
    };

    // Subtle outer cheek / jawline silhouette arcs (crisp moonlit silver-white portrait lines)
    for (const s of [-1, 1]) {
      addSilkLine(
        headGroup,
        [
          new THREE.Vector3(s * cheekWidth * 0.88, headHeight * 0.76, -0.002),
          new THREE.Vector3(s * cheekWidth * 1.0, headHeight * 0.16, 0.028),
          new THREE.Vector3(s * jawWidth * 0.92, -headHeight * 0.42, 0.044),
          new THREE.Vector3(s * jawWidth * 0.38, -headHeight * 0.88, 0.068),
          new THREE.Vector3(0, -headHeight * 0.97, 0.078),
        ],
        52,
        0xe2e8f0,
        0.72
      );
    }

    // Minimalist crown celestial halo curve
    addSilkLine(
      headGroup,
      [
        new THREE.Vector3(-cheekWidth * 0.96, headHeight * 0.48, -0.01),
        new THREE.Vector3(-cheekWidth * 0.62, headHeight * 0.96, 0.022),
        new THREE.Vector3(0, headHeight * 1.08, 0.032),
        new THREE.Vector3(cheekWidth * 0.62, headHeight * 0.96, 0.022),
        new THREE.Vector3(cheekWidth * 0.96, headHeight * 0.48, -0.01),
      ],
      48,
      0xcbd5e1,
      0.56
    );

    // Delicate nose-bridge & subtle tip curve (matching reference silver linework)
    addSilkLine(
      headGroup,
      [
        new THREE.Vector3(-0.003, 0.026, 0.086),
        new THREE.Vector3(0, -0.004, 0.096),
        new THREE.Vector3(0.002, -0.026, 0.097),
        new THREE.Vector3(-0.008, -0.031, 0.091),
      ],
      24,
      0xe2e8f0,
      0.52
    );

    // Expressive arched brow light-threads inside pivot groups (driven by emotion)
    const leftBrowGroup = new THREE.Group();
    const rightBrowGroup = new THREE.Group();
    headGroup.add(leftBrowGroup);
    headGroup.add(rightBrowGroup);

    const browY = isMale ? 0.028 : 0.031;
    const browArch = isMale ? 0.006 : 0.012;
    addSilkLine(
      leftBrowGroup,
      [
        new THREE.Vector3(0.014, browY, 0.084),
        new THREE.Vector3(0.036, browY + browArch, 0.082),
        new THREE.Vector3(0.062, browY + 0.001, 0.066),
      ],
      22,
      0xe0f2fe,
      0.55
    );
    addSilkLine(
      rightBrowGroup,
      [
        new THREE.Vector3(-0.014, browY, 0.084),
        new THREE.Vector3(-0.036, browY + browArch, 0.082),
        new THREE.Vector3(-0.062, browY + 0.001, 0.066),
      ],
      22,
      0xe0f2fe,
      0.55
    );

    // Minimalist sweeping collarbone / shoulder arcs fading softly into galaxy clouds
    for (const s of [-1, 1]) {
      addSilkLine(
        shoulderGroup,
        [
          new THREE.Vector3(s * 0.016, -0.072, 0.056),
          new THREE.Vector3(s * (shWidth * 0.45), -0.085, 0.034),
          new THREE.Vector3(s * (shWidth * 0.88), -0.128, -0.005),
          new THREE.Vector3(s * (shWidth * 1.18), -0.195, -0.038),
        ],
        40,
        0x93c5fd,
        0.52
      );
      // Graceful neck side whisper stroke
      addSilkLine(
        neckGroup,
        [
          new THREE.Vector3(s * 0.044, 0.042, 0.012),
          new THREE.Vector3(s * 0.048, -0.005, 0.022),
          new THREE.Vector3(s * 0.068, -0.044, 0.042),
        ],
        24,
        0x7dd3fc,
        0.34
      );
    }

    // Flowing cosmic windswept hair-stream calligraphy threads behind crown & temples
    const hairThreads: AnimatedHairThread[] = [];
    const threadCount = isMale ? 8 : 14;
    for (let i = 0; i < threadCount; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      const tier = Math.floor(i / 2) / Math.max(1, Math.floor(threadCount / 2) - 1); // 0..1
      const lengthMult = isMale ? 0.45 : 1.08;
      const startX = side * (0.018 + tier * 0.068);
      const startY = headHeight * (1.02 - tier * 0.42);
      const startZ = 0.015 - tier * 0.025;

      const basePts = [
        new THREE.Vector3(startX, startY, startZ),
        new THREE.Vector3(
          startX + side * (0.032 + tier * 0.042),
          startY - 0.045 * lengthMult,
          startZ - 0.032
        ),
        new THREE.Vector3(
          startX + side * (0.048 + tier * 0.065),
          startY - 0.125 * lengthMult,
          startZ - 0.058
        ),
        new THREE.Vector3(
          startX + side * (0.035 + tier * 0.085),
          startY - 0.215 * lengthMult,
          startZ - 0.042
        ),
      ];

      const { line, dispose } = createTaperedSilkLine(
        basePts,
        28,
        i % 3 === 0 ? 0xe0f2fe : 0x7dd3fc,
        0.28 + (1 - tier) * 0.16
      );
      headGroup.add(line);
      disposeFns.push(dispose);
      const posAttr = line.geometry.getAttribute('position') as THREE.BufferAttribute;
      hairThreads.push({
        line,
        restPositions: new Float32Array(posAttr.array as Float32Array),
        phase: i * 0.85,
        ampScale: 0.6 + tier * 0.65,
      });
    }

    // Serene Pinpoint Starlight Eyes + Delicate Upper Lid Crescents
    const eyeGroup = new THREE.Group();
    headGroup.add(eyeGroup);

    const makeEyePair = (xPos: number) => {
      const coreMat = new THREE.SpriteMaterial({
        map: this.starTex,
        color: 0xf8fafc,
        transparent: true,
        opacity: 0.94,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const glowMat = new THREE.SpriteMaterial({
        map: this.glowTex,
        color: 0x60a5fa,
        transparent: true,
        opacity: 0.34,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const core = new THREE.Sprite(coreMat);
      const glow = new THREE.Sprite(glowMat);
      core.position.set(xPos, 0.008, 0.086);
      glow.position.set(xPos, 0.008, 0.084);
      core.scale.set(0.058, 0.038, 1);
      glow.scale.set(0.046, 0.046, 1);
      eyeGroup.add(core);
      eyeGroup.add(glow);

      // Minimalist delicate almond eye contour (upper & lower lash silver arcs)
      const s = Math.sign(xPos) || 1;
      addSilkLine(
        headGroup,
        [
          new THREE.Vector3(xPos - s * 0.019, 0.009, 0.085),
          new THREE.Vector3(xPos, 0.019, 0.089),
          new THREE.Vector3(xPos + s * 0.021, 0.009, 0.082),
        ],
        20,
        0xe2e8f0,
        0.62
      );
      addSilkLine(
        headGroup,
        [
          new THREE.Vector3(xPos - s * 0.016, 0.008, 0.085),
          new THREE.Vector3(xPos, 0.001, 0.088),
          new THREE.Vector3(xPos + s * 0.018, 0.008, 0.082),
        ],
        18,
        0x94a3b8,
        0.36
      );

      disposeFns.push(() => {
        coreMat.dispose();
        glowMat.dispose();
      });
      return { core, glow };
    };
    const leftEyePair = makeEyePair(0.034);
    const rightEyePair = makeEyePair(-0.034);

    // Abstract Resonant Voice Harmonics Accent (NO cartoon lips — pure starlight resonance!)
    const voiceAuraMat = new THREE.SpriteMaterial({
      map: this.glowTex,
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.25,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const voiceAuraSprite = new THREE.Sprite(voiceAuraMat);
    voiceAuraSprite.position.set(0, -0.056, 0.082);
    voiceAuraSprite.scale.set(0.048, 0.026, 1);
    headGroup.add(voiceAuraSprite);
    disposeFns.push(() => voiceAuraMat.dispose());

    const voiceCrescent = createTaperedSilkLine(
      [
        new THREE.Vector3(-0.024, -0.052, 0.081),
        new THREE.Vector3(-0.01, -0.058, 0.084),
        new THREE.Vector3(0, -0.059, 0.085),
        new THREE.Vector3(0.01, -0.058, 0.084),
        new THREE.Vector3(0.024, -0.052, 0.081),
      ],
      28,
      0xe0f2fe,
      0.52
    );
    headGroup.add(voiceCrescent.line);
    disposeFns.push(voiceCrescent.dispose);

    // -----------------------------------------------------------------
    // Layer 5: Astronomical Star-Map Constellation Overlay
    // -----------------------------------------------------------------
    const constellationNodes: ConstellationStarNode[] = [];
    const addStar = (host: THREE.Object3D, x: number, y: number, z: number, scale: number) => {
      const anchor = new THREE.Object3D();
      anchor.position.set(x, y, z);
      host.add(anchor);

      const spMat = new THREE.SpriteMaterial({
        map: this.starTex,
        color: 0xe0f2fe,
        transparent: true,
        opacity: 0.88,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(spMat);
      sprite.scale.set(scale, scale, 1);
      root.add(sprite);
      disposeFns.push(() => spMat.dispose());

      constellationNodes.push({
        anchor,
        sprite,
        baseScale: scale,
        phase: Math.random() * Math.PI * 2,
      });
      return constellationNodes.length - 1;
    };

    const sCrown = addStar(headGroup, 0, headHeight * 1.09, 0.032, 0.032);
    const sForehead = addStar(headGroup, 0, headHeight * 0.56, 0.082, 0.036);
    const sHairL = addStar(headGroup, -cheekWidth * 0.68, headHeight * 0.96, 0.02, 0.024);
    const sHairR = addStar(headGroup, cheekWidth * 0.68, headHeight * 0.96, 0.02, 0.03);
    const sTempleL = addStar(headGroup, -cheekWidth * 0.94, headHeight * 0.44, 0.03, 0.026);
    const sTempleR = addStar(headGroup, cheekWidth * 0.94, headHeight * 0.44, 0.03, 0.028);
    const sBrowL = addStar(headGroup, -0.044, browY + 0.008, 0.078, 0.018);
    const sBrowR = addStar(headGroup, 0.044, browY + 0.008, 0.078, 0.018);
    const sBridge = addStar(headGroup, 0, 0.018, 0.09, 0.02);
    const sCheekL = addStar(headGroup, -cheekWidth * 0.62, -0.024, 0.07, 0.022);
    const sCheekR = addStar(headGroup, cheekWidth * 0.62, -0.024, 0.07, 0.025);
    const sJawL = addStar(headGroup, -jawWidth * 0.92, -headHeight * 0.42, 0.042, 0.02);
    const sJawR = addStar(headGroup, jawWidth * 0.92, -headHeight * 0.42, 0.042, 0.022);
    const sChin = addStar(headGroup, 0, -headHeight * 0.96, 0.078, 0.024);
    const sAuraTopL = addStar(headGroup, -cheekWidth * 1.24, headHeight * 0.22, -0.035, 0.02);
    const sAuraTopR = addStar(headGroup, cheekWidth * 1.24, headHeight * 0.22, -0.035, 0.022);
    const sNotch = addStar(shoulderGroup, 0, -0.076, 0.062, 0.036);
    const sClavL = addStar(shoulderGroup, -shWidth * 0.48, -0.092, 0.032, 0.022);
    const sClavR = addStar(shoulderGroup, shWidth * 0.48, -0.092, 0.032, 0.022);
    const sShL = addStar(shoulderGroup, -shWidth * 0.96, -0.136, -0.012, 0.028);
    const sShR = addStar(shoulderGroup, shWidth * 0.96, -0.136, -0.012, 0.026);
    const sChestL = addStar(shoulderGroup, -shWidth * 0.36, -0.175, 0.048, 0.02);
    const sChestR = addStar(shoulderGroup, shWidth * 0.36, -0.175, 0.048, 0.02);

    const constellationPairs: Array<[number, number]> = [
      [sCrown, sForehead],
      [sCrown, sHairL],
      [sCrown, sHairR],
      [sHairL, sTempleL],
      [sHairR, sTempleR],
      [sHairL, sForehead],
      [sHairR, sForehead],
      [sTempleL, sAuraTopL],
      [sTempleR, sAuraTopR],
      [sAuraTopL, sJawL],
      [sAuraTopR, sJawR],
      [sTempleL, sBrowL],
      [sTempleR, sBrowR],
      [sForehead, sBrowL],
      [sForehead, sBrowR],
      [sBrowL, sBridge],
      [sBrowR, sBridge],
      [sBridge, sCheekL],
      [sBridge, sCheekR],
      [sTempleL, sCheekL],
      [sTempleR, sCheekR],
      [sCheekL, sChin],
      [sCheekR, sChin],
      [sJawL, sChin],
      [sJawR, sChin],
      [sTempleL, sJawL],
      [sTempleR, sJawR],
      [sChin, sNotch],
      [sJawL, sNotch],
      [sJawR, sNotch],
      [sNotch, sClavL],
      [sNotch, sClavR],
      [sClavL, sShL],
      [sClavR, sShR],
      [sNotch, sChestL],
      [sNotch, sChestR],
      [sClavL, sChestL],
      [sClavR, sChestR],
      [sChestL, sChestR],
      [sShL, sChestL],
      [sShR, sChestR],
    ];

    const lineBuf = new Float32Array(constellationPairs.length * 6);
    const constellationLineGeo = new THREE.BufferGeometry();
    constellationLineGeo.setAttribute('position', new THREE.BufferAttribute(lineBuf, 3));
    const constellationLineMat = new THREE.LineBasicMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.28,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const lineMesh = new THREE.LineSegments(constellationLineGeo, constellationLineMat);
    lineMesh.frustumCulled = false;
    root.add(lineMesh);
    disposeFns.push(() => {
      constellationLineGeo.dispose();
      constellationLineMat.dispose();
    });

    return {
      gender,
      root,
      shoulderGroup,
      neckGroup,
      headGroup,
      eyeGroup,
      leftBrowGroup,
      rightBrowGroup,
      leftEyeCore: leftEyePair.core,
      leftEyeGlow: leftEyePair.glow,
      rightEyeCore: rightEyePair.core,
      rightEyeGlow: rightEyePair.glow,
      voiceAuraSprite,
      voiceCrescentLine: voiceCrescent.line,
      hairThreads,
      constellationNodes,
      constellationPairs,
      constellationLineGeo,
      constellationLineMat,
      cloudUniforms,
      disposeFns,
    };
  }

  public applyRigCommand(cmd: LiveAvatarRigCommand, nowSec: number): void {
    if (cmd.emotion) this.activeEmotion = cmd.emotion;
    if (cmd.gesture) {
      this.activeGesture = cmd.gesture;
      this.gestureStartAt = nowSec;
      this.gestureDuration = cmd.gesture === 'nod' || cmd.gesture === 'shake_no' ? 1.35 : 1.9;
    }
    if (typeof cmd.headYaw === 'number') this.cmdYaw = clamp(cmd.headYaw, -1, 1) * 0.42;
    if (typeof cmd.headPitch === 'number') this.cmdPitch = clamp(cmd.headPitch, -1, 1) * 0.28;
    if (typeof cmd.headRoll === 'number') this.cmdRoll = clamp(cmd.headRoll, -1, 1) * 0.28;
    if (typeof cmd.eyeGazeX === 'number') this.cmdGazeX = clamp(cmd.eyeGazeX, -1, 1);
    if (typeof cmd.eyeGazeY === 'number') this.cmdGazeY = clamp(cmd.eyeGazeY, -1, 1);
    if (typeof cmd.shoulderShift === 'number') this.cmdShoulder = clamp(cmd.shoulderShift, -1, 1);
    if (typeof cmd.hairEnergy === 'number') this.cmdHairEnergy = clamp(cmd.hairEnergy, 0, 1);
    this.cmdHoldUntil = nowSec + (cmd.hold ? 9.0 : 3.2);
  }

  public render(params: ConstellationRenderFrameParams): void {
    if (this.disposed) return;

    const { width, height, dpr, splitLerp, t, dt, status, isMuted, gender, inSample, outSample } = params;

    if (width !== this.lastW || height !== this.lastH || dpr !== this.lastDpr) {
      this.lastW = width;
      this.lastH = height;
      this.lastDpr = dpr;
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(Math.max(1, Math.floor(width / dpr)), Math.max(1, Math.floor(height / dpr)), false);
      this.camera.aspect = Math.max(0.2, width / Math.max(1, height));
      this.camera.updateProjectionMatrix();
    }

    if (gender !== this.activeGender) {
      this.activeGender = gender;
      for (const [g, rig] of this.rigs.entries()) {
        const show = g === this.activeGender;
        rig.root.visible = show;
        if (show) this.activeRig = rig;
      }
    }

    this.smoothInEnergy += (inSample.energy - this.smoothInEnergy) * 0.22;
    this.smoothOutEnergy += (outSample.energy - this.smoothOutEnergy) * 0.26;
    const isSpeaking = status === 'speaking' || this.smoothOutEnergy > 0.04;
    const activeEnergy = clamp(Math.max(this.smoothOutEnergy, this.smoothInEnergy * 0.72), 0, 1);

    this.starfieldUniforms.uTime.value = t;
    this.starfieldUniforms.uEnergy.value = activeEnergy;
    this.volumetricUniforms.uTime.value = t;
    this.volumetricUniforms.uEnergy.value = activeEnergy;
    this.dustUniforms.uTime.value = t;
    this.dustUniforms.uEnergy.value = activeEnergy;
    this.nebulaUniforms.uTime.value = t;
    this.nebulaUniforms.uEnergy.value = activeEnergy;

    // Heroic portrait camera framing + smooth split-screen horizontal pan into left 42% column
    const camX = splitLerp * 0.27;
    const camZ = 0.78 + splitLerp * 0.18;
    this.camera.position.set(camX, 0.012, camZ);
    this.camera.lookAt(camX, -0.004, 0);

    // Animate sweeping 3D Milky Way bands
    const orbitSpeedMult = 1 + activeEnergy * 0.72 + (status === 'thinking' ? 0.55 : 0);
    for (const cfg of this.orbitRingConfigs) {
      cfg.pivot.rotation.y += cfg.speed * orbitSpeedMult * clamp(dt, 0.001, 0.045);
      cfg.pivot.rotation.x = cfg.baseTiltX + Math.sin(t * 0.42 + cfg.speed * 8) * 0.035;
    }
    this.ringGroup.rotation.y = Math.sin(t * 0.22) * 0.06;
    for (let i = 0; i < this.galaxySprites.length; i++) {
      this.galaxySprites[i].material.rotation += (i % 2 === 0 ? 1 : -1) * 0.015 * dt;
    }

    this.animateRig(this.activeRig, t, dt, status, isMuted, isSpeaking, activeEnergy, outSample);
    this.renderer.render(this.scene, this.camera);
  }

  private animateRig(
    rig: ProceduralRigInstance,
    t: number,
    dt: number,
    status: ConstellationRenderFrameParams['status'],
    isMuted: boolean,
    isSpeaking: boolean,
    activeEnergy: number,
    outSample: AudioBandSample
  ): void {
    const holdDecay = t > this.cmdHoldUntil ? Math.exp(-(t - this.cmdHoldUntil) * 1.4) : 1.0;
    const userTalking = !isMuted && this.smoothInEnergy > 0.04;

    let gestYaw = 0;
    let gestPitch = 0;
    let gestRoll = 0;
    let gestShoulder = 0;
    let gestGazeX = 0;
    if (this.activeGesture) {
      const elapsed = t - this.gestureStartAt;
      if (elapsed >= 0 && elapsed < this.gestureDuration) {
        const p = elapsed / this.gestureDuration;
        const env = Math.sin(p * Math.PI);
        switch (this.activeGesture) {
          case 'nod':
            gestPitch = Math.sin(p * Math.PI * 4) * 0.14 * env;
            break;
          case 'shake_no':
            gestYaw = Math.sin(p * Math.PI * 4) * 0.18 * env;
            break;
          case 'tilt_curious':
            gestRoll = 0.18 * env;
            gestPitch = -0.05 * env;
            break;
          case 'lean_in':
            gestPitch = 0.1 * env;
            break;
          case 'shrug':
            gestShoulder = 0.85 * env;
            gestRoll = 0.09 * env;
            break;
          case 'look_at_artifact':
            gestYaw = 0.34 * env;
            gestGazeX = 0.65 * env;
            break;
        }
      } else if (elapsed >= this.gestureDuration) {
        this.activeGesture = null;
      }
    }

    // Charismatic 3/4 portrait poise matching reference artwork
    const idleYaw = -0.24 + Math.sin(t * 0.45) * 0.045 + Math.cos(t * 0.21) * 0.025;
    const idlePitch = 0.022 + Math.sin(t * 0.56) * 0.022 + (userTalking ? 0.05 * this.smoothInEnergy : 0);
    const idleRoll = Math.sin(t * 0.37) * 0.022 + (status === 'thinking' ? 0.085 : 0);

    const speechPitch = isSpeaking ? Math.sin(t * 5.8) * 0.036 * outSample.mid : 0;
    const speechYaw = isSpeaking ? Math.sin(t * 2.6) * 0.05 * outSample.bass : 0;

    const headYaw = stepSpring(this.yawSpring, idleYaw + speechYaw + this.cmdYaw * holdDecay + gestYaw, 28, 7.2, dt);
    const headPitch = stepSpring(this.pitchSpring, idlePitch + speechPitch + this.cmdPitch * holdDecay + gestPitch, 30, 7.5, dt);
    const headRoll = stepSpring(this.rollSpring, idleRoll + this.cmdRoll * holdDecay + gestRoll, 26, 7.2, dt);

    const targetShoulder =
      Math.sin(t * 1.1) * 0.08 +
      (userTalking ? 0.18 * this.smoothInEnergy : 0) +
      this.cmdShoulder * holdDecay +
      gestShoulder;
    const shoulderVal = stepSpring(this.shoulderSpring, targetShoulder, 24, 6.5, dt);
    const hairVal = stepSpring(
      this.hairEnergySpring,
      0.28 + activeEnergy * 0.72 + this.cmdHairEnergy * holdDecay * 0.35,
      20,
      6.0,
      dt
    );

    // Organic blinks & micro-saccades
    if (t >= this.nextBlinkAt) {
      const blinkElapsed = t - this.nextBlinkAt;
      const blinkDur = 0.19;
      if (blinkElapsed < blinkDur) {
        this.blinkAmount = Math.sin((blinkElapsed / blinkDur) * Math.PI);
      } else {
        this.blinkAmount = 0;
        if (!this.isDoubleBlinking && Math.random() < 0.18) {
          this.isDoubleBlinking = true;
          this.nextBlinkAt = t + 0.14;
        } else {
          this.isDoubleBlinking = false;
          this.nextBlinkAt = t + 2.8 + Math.random() * 3.1;
        }
      }
    }

    if (t - this.lastSaccadeAt > 1.7 + Math.random() * 1.8) {
      this.lastSaccadeAt = t;
      this.saccadeTargetX = (Math.random() - 0.5) * 0.16;
      this.saccadeTargetY = (Math.random() - 0.5) * 0.1;
    }

    const gazeX = stepSpring(this.gazeXSpring, this.saccadeTargetX + this.cmdGazeX * holdDecay * 0.7 + gestGazeX, 65, 11, dt);
    const gazeY = stepSpring(this.gazeYSpring, this.saccadeTargetY + this.cmdGazeY * holdDecay * 0.6, 65, 11, dt);

    // Apply hierarchical rig poses
    rig.shoulderGroup.position.y = shoulderVal * 0.008 + Math.sin(t * 1.1) * 0.003;
    rig.shoulderGroup.rotation.set(0, headYaw * 0.16, -shoulderVal * 0.018);
    rig.neckGroup.rotation.set(headPitch * 0.34, headYaw * 0.32, headRoll * 0.25);
    rig.headGroup.rotation.set(headPitch * 0.68, headYaw * 0.68, headRoll * 0.76);
    rig.eyeGroup.position.set(gazeX * 0.007, gazeY * 0.005, 0);

    // Emotion brow expression
    let targetLift = 0.04;
    let targetPinch = 0;
    switch (this.activeEmotion) {
      case 'warm':
      case 'excited':
        targetLift = 0.25;
        break;
      case 'curious':
        targetLift = 0.4;
        break;
      case 'thoughtful':
        targetLift = 0.15;
        targetPinch = 0.16;
        break;
      case 'focused':
      case 'skeptical':
        targetLift = -0.15;
        targetPinch = 0.35;
        break;
    }
    const browLift = stepSpring(this.browLiftSpring, targetLift + (isSpeaking ? outSample.mid * 0.18 : 0), 30, 7.2, dt);
    const browPinch = stepSpring(this.browPinchSpring, targetPinch, 30, 7.2, dt);
    rig.leftBrowGroup.position.y = browLift * 0.012;
    rig.rightBrowGroup.position.y = browLift * 0.012;
    rig.leftBrowGroup.rotation.z = -browPinch * 0.14;
    rig.rightBrowGroup.rotation.z = browPinch * 0.14;

    // Eye starlight flares
    const blinkScale = clamp(1.0 - this.blinkAmount * 0.94, 0.05, 1.0);
    const eyePulse = 1.0 + activeEnergy * 0.22 + (status === 'thinking' ? Math.sin(t * 4) * 0.08 : 0);
    for (const [core, glow] of [
      [rig.leftEyeCore, rig.leftEyeGlow],
      [rig.rightEyeCore, rig.rightEyeGlow],
    ] as const) {
      core.scale.set(0.058 * eyePulse, 0.038 * eyePulse * blinkScale, 1);
      glow.scale.set(0.048 * eyePulse, 0.048 * eyePulse * blinkScale, 1);
      core.material.opacity = (0.9 + activeEnergy * 0.1) * blinkScale;
      glow.material.opacity = (0.3 + activeEnergy * 0.2) * blinkScale;
    }

    // Abstract Voice Resonance Shimmer (subtle celestial pulse instead of flapping lips)
    const rawVoice = isSpeaking ? clamp(outSample.bass * 0.45 + outSample.mid * 0.9 + outSample.energy * 0.4, 0, 1) : 0;
    const voiceVal = stepSpring(this.voicePulseSpring, rawVoice, 160, 16, dt);
    rig.voiceAuraSprite.scale.set(0.046 + voiceVal * 0.055, 0.022 + voiceVal * 0.036, 1);
    rig.voiceAuraSprite.material.opacity = 0.14 + voiceVal * 0.56;
    rig.voiceCrescentLine.scale.set(1 + voiceVal * 0.28, 1 + voiceVal * 0.65, 1);
    const vcMat = rig.voiceCrescentLine.material as THREE.ShaderMaterial;
    vcMat.uniforms.uOpacity.value = 0.22 + voiceVal * 0.62;

    // Animate undulating liquid hair ribbon streams (zero per-frame heap allocations)
    const speed = 1.6 + hairVal * 1.4;
    const hairMotion = 0.5 + hairVal;
    for (const thread of rig.hairThreads) {
      const posAttr = thread.line.geometry.getAttribute('position') as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const rest = thread.restPositions;
      const vertCount = posAttr.count;
      const denom = Math.max(1, vertCount - 1);
      for (let i = 0; i < vertCount; i++) {
        const wFactor = i / denom;
        const idxNorm = wFactor * 3;
        const off = i * 3;
        if (i === 0) {
          arr[off] = rest[off];
          arr[off + 1] = rest[off + 1];
          arr[off + 2] = rest[off + 2];
        } else {
          const dx = Math.sin(t * speed + thread.phase + idxNorm * 1.1) * 0.012 * thread.ampScale * wFactor * hairMotion;
          const dy = Math.cos(t * speed * 0.8 + thread.phase + idxNorm) * 0.006 * thread.ampScale * wFactor;
          const dz = Math.sin(t * speed * 0.7 + thread.phase * 1.3 + idxNorm) * 0.01 * wFactor;
          arr[off] = rest[off] + dx;
          arr[off + 1] = rest[off + 1] + dy;
          arr[off + 2] = rest[off + 2] + dz;
        }
      }
      posAttr.needsUpdate = true;
    }

    // Update stardust silhouette shader uniforms
    rig.cloudUniforms.uTime.value = t;
    rig.cloudUniforms.uEnergy.value = activeEnergy;
    rig.cloudUniforms.uHairEnergy.value = hairVal;

    // Sync world-space constellation stars + connecting star-chart lines
    rig.root.updateMatrixWorld(true);
    const lineAttr = rig.constellationLineGeo.getAttribute('position') as THREE.BufferAttribute;
    const lineArr = lineAttr.array as Float32Array;
    for (let i = 0; i < rig.constellationNodes.length; i++) {
      const node = rig.constellationNodes[i];
      node.anchor.getWorldPosition(this.tmpVecA);
      node.sprite.position.copy(this.tmpVecA);
      const twinkle = 0.8 + 0.28 * Math.sin(t * 2.1 + node.phase) + activeEnergy * 0.24;
      node.sprite.scale.set(node.baseScale * twinkle, node.baseScale * twinkle, 1);
    }
    for (let i = 0; i < rig.constellationPairs.length; i++) {
      const [aIdx, bIdx] = rig.constellationPairs[i];
      const pa = rig.constellationNodes[aIdx].sprite.position;
      const pb = rig.constellationNodes[bIdx].sprite.position;
      const off = i * 6;
      lineArr[off] = pa.x;
      lineArr[off + 1] = pa.y;
      lineArr[off + 2] = pa.z;
      lineArr[off + 3] = pb.x;
      lineArr[off + 4] = pb.y;
      lineArr[off + 5] = pb.z;
    }
    lineAttr.needsUpdate = true;
    rig.constellationLineMat.opacity = 0.24 + activeEnergy * 0.22;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const rig of this.rigs.values()) {
      for (const fn of rig.disposeFns) fn();
      rig.root.removeFromParent();
    }
    this.rigs.clear();

    for (const fn of this.sceneDisposables) fn();
    this.sceneDisposables = [];

    this.starTex.dispose();
    this.glowTex.dispose();
    this.galaxyTex.dispose();
    this.renderer.dispose();
  }
}
