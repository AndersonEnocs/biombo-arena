
import { inject, Injectable, NgZone, signal } from '@angular/core';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RapierLoaderService } from '../../../core/services/rapier-loader.service';
import { SolidEntity } from '../models/solid.entity';
import { BiomboConfig, BiomboState, generateBiomboResults } from '../utilities/biombo.interfaces';

type BallExitAnimation = {
  mesh: THREE.Mesh;
  door?: THREE.Object3D;
  doorClosedRotation?: THREE.Quaternion;
  doorOpenRotation?: THREE.Quaternion;
  startAt: number;
  duration: number;
  curve: THREE.CatmullRomCurve3;
  targetSlotPos: THREE.Vector3;
  railInclineAngleZ: number;
  ballNumber: number;
  hasSettled: boolean;
  onSettled: () => void;
  startRotZ?: number;
  startRotY?: number;
  startRotX?: number;
  targetRotZ?: number;
};

type CollectorDoorState = {
  closedRotation: THREE.Quaternion;
  openRotation: THREE.Quaternion;
};

type AgitationBallState = {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  phase: number;
  radius: number;
  isDropping?: boolean;
  dropDelay?: number;
  isSleeping?: boolean;
  sleepFrames?: number;
  startX?: number;
  startY?: number;
  startZ?: number;
};

type SecondaryBiomboRig = {
  config: BiomboConfig;
  root: THREE.Group;
  drumGroup: THREE.Group;
  mechanismGroup: THREE.Group;
  ballGroup?: THREE.Group;
  agitationBalls: THREE.Mesh[];
  agitationBallStates: AgitationBallState[];
  drawTimers: number[];
  mainRotationAngle: number;
  mechanismBias: number;
};

type TertiaryBiomboRig = SecondaryBiomboRig;
type QuaternaryBiomboRig = SecondaryBiomboRig;

@Injectable()
export class BiomboEngineService {
  public readonly isReady = signal(false);
  public readonly errorMessage = signal<string | null>(null);
  public readonly backgroundError = signal<string | null>(null);
  public readonly backgroundName = signal('Pasillo clásico');
  public readonly isChangingBackground = signal(false);
  public readonly extractedBalls = signal<number[]>([]);
  public readonly state = signal<BiomboState>('IDLE');
  public readonly secondaryExtractedBalls = signal<number[]>([]);
  public readonly secondaryState = signal<BiomboState>('IDLE');
  public readonly tertiaryExtractedBalls = signal<number[]>([]);
  public readonly tertiaryState = signal<BiomboState>('IDLE');
  public readonly quaternaryExtractedBalls = signal<number[]>([]);
  public readonly quaternaryState = signal<BiomboState>('IDLE');

  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private renderer!: THREE.WebGLRenderer;
  private backgroundTexture?: THREE.CubeTexture;
  private environmentRenderTarget?: THREE.WebGLRenderTarget;
  private environmentTexture?: THREE.Texture;
  private satinRoughnessMap?: THREE.CanvasTexture;
  private satinBumpMap?: THREE.CanvasTexture;
  private brushedMetalMap?: THREE.CanvasTexture;
  private wallAlbedoMap?: THREE.CanvasTexture;
  private wallRoughnessMap?: THREE.CanvasTexture;
  private wallBumpMap?: THREE.CanvasTexture;
  private backdropRoot?: THREE.Group;
  private readonly backdropLogoSlots: Array<Array<{
    object: THREE.Object3D;
    position: THREE.Vector3;
    scale: THREE.Vector3;
  }>> = [];
  private stagePodium?: THREE.Group;
  private readonly enableDetailedBackdrop = true;
  private readonly backgrounds = [
    { folder: 'hallway', label: 'Pasillo clásico' },
    { folder: 'office', label: 'Oficina moderna' },
  ] as const;
  private currentBackgroundIndex = 0;
  private animFrameId: number | null = null;
  private solids: { [key: string]: SolidEntity } = {};
  private config: BiomboConfig | null = null;
  private machineRoot!: THREE.Group;
  private secondaryRig?: SecondaryBiomboRig;
  private tertiaryRig?: TertiaryBiomboRig;
  private quaternaryRig?: QuaternaryBiomboRig;
  private drawTimers: number[] = [];
  private secondaryDrawTimers: number[] = [];
  private tertiaryDrawTimers: number[] = [];
  private quaternaryDrawTimers: number[] = [];
  private ballEffects: BallExitAnimation[] = [];
  private drumGroup?: THREE.Group;
  private mechanismGroup?: THREE.Group;
  private ballGroup?: THREE.Group;
  public mainRotationAngle = 0;
  public mechanismBias = 0;
  private agitationBalls: THREE.Mesh[] = [];
  private agitationBallStates: AgitationBallState[] = [];
  private readonly lotteryTableTemplates = new Map<string, THREE.Object3D>();
  private readonly machineModelNormalization = new THREE.Matrix4();
  private readonly collectorDoorStates = new WeakMap<THREE.Object3D, CollectorDoorState>();
  private collectorDoorClosedDelta = new THREE.Quaternion();
  private collectorDoorOpenDelta = new THREE.Quaternion();
  private lastAgitationFrame = 0;
  private hasPlayedGame = false;
  private readonly shuffleDurationMs = 8000;
  private readonly rotationCenter = new THREE.Vector3(0, 0, 0);
  private chamberMetrics = {
    radius: 11.8,
    frontZ: 4.5,
    backZ: -7.5,
    paddleRadius: 11.2,
    paddleMinZ: -3.8,
    paddleMaxZ: 3.8,
    paddleCenterZ: 0,
    paddleBaseAngle: 0,
  };

  private baseCameraPosition = new THREE.Vector3(0, 5.5, 44);
  private baseCameraTarget = new THREE.Vector3(0, 3.5, 0);
  private currentCameraTarget = new THREE.Vector3(0, 3.5, 0);
  private activeExtractingRoot: THREE.Group | null = null;
  private cameraSequence: 'overview' | 'shuffle' | 'draw' = 'overview';
  private cameraViewOffsetX: number | null = null;
  private cameraViewOffsetWidth = 0;
  private cameraViewOffsetHeight = 0;
  private isIntroActive = false;
  private introStartTime = 0;
  private readonly introDurationMs = 4800;
  private readonly overviewFov = 60;

  private readonly agitationPalette = [
    0x00d2ff,
    0xffd200,
    0xff3b6f,
    0x00e676,
    0xffffff,
    0x9c27b0,
    0xff9100,
    0x3d5afe,
  ];

  private readonly rapierLoader = inject(RapierLoaderService);
  private readonly ngZone = inject(NgZone);

  public async initialize(
    container: HTMLElement,
    config: BiomboConfig,
    secondaryConfig: BiomboConfig | null = null,
    tertiaryConfig: BiomboConfig | null = null,
    quaternaryConfig: BiomboConfig | null = null,
  ): Promise<void> {
    this.config = config;
    this.secondaryRig = undefined;
    this.tertiaryRig = undefined;
    this.quaternaryRig = undefined;
    this.clearSecondaryTimers();
    this.clearTertiaryTimers();
    this.clearQuaternaryTimers();
    this.extractedBalls.set([]);
    this.state.set('IDLE');
    this.secondaryExtractedBalls.set([]);
    this.secondaryState.set('IDLE');
    this.tertiaryExtractedBalls.set([]);
    this.tertiaryState.set('IDLE');
    this.quaternaryExtractedBalls.set([]);
    this.quaternaryState.set('IDLE');
    this.errorMessage.set(null);
    this.backgroundError.set(null);
    this.backgroundName.set(this.backgrounds[0].label);
    this.currentBackgroundIndex = 0;
    this.isChangingBackground.set(false);
    this.mainRotationAngle = 0;
    this.hasPlayedGame = false;
    this.activeExtractingRoot = null;
    this.cameraSequence = 'overview';
    this.cameraViewOffsetX = null;
    this.cameraViewOffsetWidth = 0;
    this.cameraViewOffsetHeight = 0;
    this.isIntroActive = false;
    this.introStartTime = 0;
    this.clearBallEffects();

    try {
      await ((this.rapierLoader as any).getRapier?.() ?? (this.rapierLoader as any).load?.());

      const width = container.clientWidth || window.innerWidth;
      const height = container.clientHeight || window.innerHeight;

      const probeCanvas = document.createElement('canvas');
      if (!probeCanvas.getContext('webgl2')) {
        throw new Error('WebGL 2 no disponible.');
      }

      this.renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        canvas: probeCanvas,
        powerPreference: 'high-performance',
      });
      this.renderer.setSize(width, height);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.02;
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

      this.ensureProceduralTextures();

      this.scene = new THREE.Scene();
      this.backgroundTexture = await this.loadBackgroundTexture(this.backgrounds[0].folder);
      this.scene.environment = this.buildEnvironmentTexture(this.backgroundTexture);

      const lotteryModel = await new GLTFLoader().loadAsync('/assets/loteria.glb');
      this.machineModelNormalization.copy(this.createMachineModelNormalization(lotteryModel.scene));
      const collectorTemplate = this.findModelObject(lotteryModel.scene, 'Collector');
      this.initCollectorDoorDeltas(lotteryModel.animations, collectorTemplate);

      if (this.enableDetailedBackdrop) {
        try {
          const backgroundModel = await new GLTFLoader().loadAsync('/assets/render-final.glb');
          this.backdropRoot = this.loadBackdropScene(backgroundModel.scene);
          this.scene.add(this.backdropRoot);
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : 'Error al cargar el fondo 3D.';
          this.backgroundError.set(`Fondo 3D desactivado; se conserva el fondo clásico. ${message}`);
          console.error('Error cargando el fondo 3D:', error);
        }
      }
      this.scene.background = this.backdropRoot
        ? new THREE.Color(0x06080c)
        : this.backgroundTexture;

      this.machineRoot = new THREE.Group();
      this.machineRoot.name = 'biombo-machine-alpha';
      this.scene.add(this.machineRoot);

      const aspect = width / height;
      this.camera = new THREE.PerspectiveCamera(this.overviewFov, aspect, 0.1, 1000);
      this.camera.position.set(0, 5.5, 44);
      this.camera.lookAt(0, 3.5, 0);

      this.baseCameraPosition.copy(this.camera.position);
      this.baseCameraTarget.set(0, 3.5, 0);
      this.currentCameraTarget.copy(this.baseCameraTarget);

      container.replaceChildren(this.renderer.domElement);

      const ambientLight = new THREE.AmbientLight(0xdce6f5, 0.14);
      this.scene.add(ambientLight);

      const hemisphereLight = new THREE.HemisphereLight(0xdbe8ff, 0x161920, 0.45);
      this.scene.add(hemisphereLight);

      const mainLight = new THREE.DirectionalLight(0xfff8ee, 1.85);
      mainLight.position.set(18, 34, 30);
      mainLight.castShadow = true;
      mainLight.shadow.mapSize.width = 2048;
      mainLight.shadow.mapSize.height = 2048;
      mainLight.shadow.camera.left = -45;
      mainLight.shadow.camera.right = 45;
      mainLight.shadow.camera.top = 38;
      mainLight.shadow.camera.bottom = -38;
      mainLight.shadow.camera.near = 1;
      mainLight.shadow.camera.far = 160;
      mainLight.shadow.radius = 2.5;
      mainLight.shadow.bias = -0.0002;
      mainLight.shadow.normalBias = 0.025;
      this.scene.add(mainLight);

      const frontFillLight = new THREE.DirectionalLight(0xd8e6ff, 0.52);
      frontFillLight.position.set(-14, 14, 42);
      this.scene.add(frontFillLight);

      const topSoftboxLight = new THREE.DirectionalLight(0xf0f6ff, 0.48);
      topSoftboxLight.position.set(0, 42, 10);
      this.scene.add(topSoftboxLight);

      const rimLightLeft = new THREE.PointLight(0x58c4ff, 110, 110, 1.7);
      rimLightLeft.position.set(-28, 14, 12);
      this.scene.add(rimLightLeft);

      const rimLightRight = new THREE.PointLight(0xffdfc4, 85, 110, 1.7);
      rimLightRight.position.set(28, -6, 16);
      this.scene.add(rimLightRight);

      const chamberGlowLight = new THREE.PointLight(0x6ee7ff, 38, 32, 1.7);
      chamberGlowLight.position.set(0, 0, 0.5);
      this.scene.add(chamberGlowLight);

      this.buildDrumPivotFromGLTF(lotteryModel.scene);

      this.lotteryTableTemplates.clear();
      lotteryModel.scene.traverse((object) => {
        const normalizedName = object.name
          .replace(/[^a-z0-9]/gi, '')
          .toLowerCase();

        const tablePartName = new Map([
          ['base', 'Base'],
          ['backwall', 'Back Wall'],
          ['backpanel', 'Back Panel'],
          ['ballholder', 'Ball Holder'],
          ['ballholderglass', 'Ball Holder Glass'],
          ['container1', 'Container_1'],
          ['container2', 'Container_2'],
          ['collector', 'Collector'],
          ['collectoraxle', 'Collector_Axle'],
          ['collectorsupport', 'Collector_Support'],
          ['switch', 'Switch'],
        ]).get(normalizedName);

        if (tablePartName && !this.lotteryTableTemplates.has(tablePartName)) {
          this.lotteryTableTemplates.set(tablePartName, object);
        }
      });

      this.machineRoot.add(this.createLotteryTable(0xf4f4f0));
      this.alignLotteryTable(this.machineRoot);
      this.applyCollectorDoorInitialState(this.machineRoot);

      this.buildInternalMechanismFromGLTF(lotteryModel.scene);

      this.stageBallsInChutes(this.machineRoot, this.agitationBalls, this.agitationBallStates, this.ballGroup);

      if (secondaryConfig) {
        this.createSecondaryRig(secondaryConfig);
      }
      if (tertiaryConfig) {
        this.createTertiaryRig(tertiaryConfig);
      }
      if (quaternaryConfig) {
        this.createQuaternaryRig(quaternaryConfig);
      }
      this.updateSceneLayout(width, height);
      this.startIntroSweep();

      this.ngZone.runOutsideAngular(() => this.animate());
      this.isReady.set(true);
    } catch (err: any) {
      const message = err?.message || 'Error al cargar modelos';
      console.error('Error cargando estructura:', err);
      this.errorMessage.set(message);
      throw new Error(message);
    }
  }

  private getActiveBiomboCount(): number {
    let count = 1;
    if (this.secondaryRig) count++;
    if (this.tertiaryRig) count++;
    if (this.quaternaryRig) count++;
    return count;
  }

  private startIntroSweep(): void {
    this.introStartTime = performance.now();
    this.isIntroActive = true;
    this.applyIntroCameraPosition(this.introStartTime);
  }

  private applyIntroCameraPosition(now: number): boolean {
    if (!this.isIntroActive || this.activeExtractingRoot) {
      this.isIntroActive = false;
      return false;
    }

    const elapsed = Math.max(0, now - this.introStartTime);
    if (elapsed >= this.introDurationMs) {
      this.isIntroActive = false;
      return false;
    }

    const progress = elapsed / this.introDurationMs;
    const eased = progress < 0.5
      ? 4 * progress * progress * progress
      : 1 - Math.pow(-2 * progress + 2, 3) / 2;
    const startAngle = -0.45 * Math.PI;
    const currentAngle = startAngle * (1 - eased);
    const baseRadius = Math.hypot(this.baseCameraPosition.x, this.baseCameraPosition.z);
    const startRadius = Math.max(baseRadius * 1.18, 62);
    const currentRadius = THREE.MathUtils.lerp(startRadius, baseRadius, eased);
    const introX = Math.sin(currentAngle) * currentRadius;
    const introZ = Math.cos(currentAngle) * currentRadius;
    const introY = this.baseCameraPosition.y - 1.4 * (1 - eased);

    if (Math.abs(this.camera.fov - this.overviewFov) > 0.01) {
      this.camera.fov = this.overviewFov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.set(introX, introY, introZ);
    this.currentCameraTarget.copy(this.baseCameraTarget);
    this.camera.lookAt(this.currentCameraTarget);
    return true;
  }

  private buildEnvironmentTexture(cubeTexture: THREE.CubeTexture): THREE.Texture {
    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    pmremGenerator.compileCubemapShader();
    const nextTarget = pmremGenerator.fromCubemap(cubeTexture);
    pmremGenerator.dispose();
    this.environmentRenderTarget?.dispose();
    this.environmentRenderTarget = nextTarget;
    this.environmentTexture = nextTarget.texture;
    return nextTarget.texture;
  }

  private ensureProceduralTextures(): void {
    if (!this.satinRoughnessMap) {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 256;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const img = ctx.createImageData(256, 256);
        const data = img.data;
        let seed = 1337;
        for (let i = 0; i < data.length; i += 4) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          const v = 224 + ((seed >>> 24) & 31);
          data[i] = v;
          data[i + 1] = v;
          data[i + 2] = v;
          data[i + 3] = 255;
        }
        ctx.putImageData(img, 0, 0);
      }
      const tex = new THREE.CanvasTexture(canvas);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(4, 4);
      tex.colorSpace = THREE.NoColorSpace;
      tex.needsUpdate = true;
      this.satinRoughnessMap = tex;
    }

    if (!this.satinBumpMap) {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 256;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const img = ctx.createImageData(256, 256);
        const data = img.data;
        let seed = 4242;
        for (let i = 0; i < data.length; i += 4) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          const v = 120 + ((seed >>> 24) & 15);
          data[i] = v;
          data[i + 1] = v;
          data[i + 2] = v;
          data[i + 3] = 255;
        }
        ctx.putImageData(img, 0, 0);
      }
      const tex = new THREE.CanvasTexture(canvas);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(6, 6);
      tex.colorSpace = THREE.NoColorSpace;
      tex.needsUpdate = true;
      this.satinBumpMap = tex;
    }

    if (!this.brushedMetalMap) {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 256;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const img = ctx.createImageData(256, 256);
        const data = img.data;
        let seed = 98765;
        for (let y = 0; y < 256; y++) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          const rowTone = 195 + ((seed >>> 24) & 45);
          for (let x = 0; x < 256; x++) {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            const fine = ((seed >>> 25) & 15) - 7;
            const v = Math.max(150, Math.min(255, rowTone + fine));
            const idx = (y * 256 + x) * 4;
            data[idx] = v;
            data[idx + 1] = v;
            data[idx + 2] = v;
            data[idx + 3] = 255;
          }
        }
        ctx.putImageData(img, 0, 0);
      }
      const tex = new THREE.CanvasTexture(canvas);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(2, 6);
      tex.colorSpace = THREE.NoColorSpace;
      tex.needsUpdate = true;
      this.brushedMetalMap = tex;
    }

    if (!this.wallAlbedoMap || !this.wallRoughnessMap || !this.wallBumpMap) {
      const size = 256;
      const makeGrid = (gridSize: number, initialSeed: number): Float32Array => {
        const grid = new Float32Array(gridSize * gridSize);
        let s = initialSeed >>> 0;
        for (let i = 0; i < grid.length; i++) {
          s = (s * 1664525 + 1013904223) >>> 0;
          grid[i] = (s >>> 8) / 16777216;
        }
        return grid;
      };
      const sampleGrid = (grid: Float32Array, gridSize: number, u: number, v: number): number => {
        const fx = u * gridSize;
        const fy = v * gridSize;
        const x0 = Math.floor(fx) % gridSize;
        const y0 = Math.floor(fy) % gridSize;
        const x1 = (x0 + 1) % gridSize;
        const y1 = (y0 + 1) % gridSize;
        const tx = fx - Math.floor(fx);
        const ty = fy - Math.floor(fy);
        const sx = tx * tx * (3 - 2 * tx);
        const sy = ty * ty * (3 - 2 * ty);
        const v00 = grid[y0 * gridSize + x0];
        const v10 = grid[y0 * gridSize + x1];
        const v01 = grid[y1 * gridSize + x0];
        const v11 = grid[y1 * gridSize + x1];
        const nx0 = v00 + (v10 - v00) * sx;
        const nx1 = v01 + (v11 - v01) * sx;
        return nx0 + (nx1 - nx0) * sy;
      };

      const g32 = makeGrid(32, 91827);
      const g64 = makeGrid(64, 53647);

      const albedoCanvas = document.createElement('canvas');
      albedoCanvas.width = size;
      albedoCanvas.height = size;
      const albedoCtx = albedoCanvas.getContext('2d');

      const roughCanvas = document.createElement('canvas');
      roughCanvas.width = size;
      roughCanvas.height = size;
      const roughCtx = roughCanvas.getContext('2d');

      const bumpCanvas = document.createElement('canvas');
      bumpCanvas.width = size;
      bumpCanvas.height = size;
      const bumpCtx = bumpCanvas.getContext('2d');

      if (albedoCtx && roughCtx && bumpCtx) {
        const albedoImg = albedoCtx.createImageData(size, size);
        const roughImg = roughCtx.createImageData(size, size);
        const bumpImg = bumpCtx.createImageData(size, size);
        let grainSeed = 77123;

        for (let y = 0; y < size; y++) {
          const v = y / size;
          for (let x = 0; x < size; x++) {
            const u = x / size;
            grainSeed = (grainSeed * 1664525 + 1013904223) >>> 0;
            const fine = (grainSeed >>> 8) / 16777216;

            const n32 = sampleGrid(g32, 32, u, v);
            const n64 = sampleGrid(g64, 64, u, v);
            const fbm = n32 * 0.42 + n64 * 0.36 + fine * 0.22;

            const idx = (y * size + x) * 4;

            const albedoVal = Math.max(
              224,
              Math.min(252, Math.round(234 + (fbm - 0.5) * 18 + (fine - 0.5) * 10)),
            );
            albedoImg.data[idx] = albedoVal;
            albedoImg.data[idx + 1] = albedoVal;
            albedoImg.data[idx + 2] = Math.min(255, albedoVal + 2);
            albedoImg.data[idx + 3] = 255;

            let roughVal = 175 + fbm * 58 + (fine - 0.5) * 20;
            if (fine > 0.91) {
              roughVal += 18;
            }
            const roughByte = Math.max(162, Math.min(255, Math.round(roughVal)));
            roughImg.data[idx] = roughByte;
            roughImg.data[idx + 1] = roughByte;
            roughImg.data[idx + 2] = roughByte;
            roughImg.data[idx + 3] = 255;

            const bumpVal = Math.max(
              0,
              Math.min(255, Math.round((n32 * 0.38 + n64 * 0.34 + fine * 0.28) * 255)),
            );
            bumpImg.data[idx] = bumpVal;
            bumpImg.data[idx + 1] = bumpVal;
            bumpImg.data[idx + 2] = bumpVal;
            bumpImg.data[idx + 3] = 255;
          }
        }

        albedoCtx.putImageData(albedoImg, 0, 0);
        roughCtx.putImageData(roughImg, 0, 0);
        bumpCtx.putImageData(bumpImg, 0, 0);
      }

      const maxAniso = this.renderer ? Math.min(16, this.renderer.capabilities.getMaxAnisotropy()) : 8;

      const albedoTex = new THREE.CanvasTexture(albedoCanvas);
      albedoTex.wrapS = THREE.RepeatWrapping;
      albedoTex.wrapT = THREE.RepeatWrapping;
      albedoTex.repeat.set(22, 4);
      albedoTex.colorSpace = THREE.SRGBColorSpace;
      albedoTex.anisotropy = maxAniso;
      albedoTex.needsUpdate = true;
      this.wallAlbedoMap = albedoTex;

      const roughTex = new THREE.CanvasTexture(roughCanvas);
      roughTex.wrapS = THREE.RepeatWrapping;
      roughTex.wrapT = THREE.RepeatWrapping;
      roughTex.repeat.set(22, 4);
      roughTex.colorSpace = THREE.NoColorSpace;
      roughTex.anisotropy = maxAniso;
      roughTex.needsUpdate = true;
      this.wallRoughnessMap = roughTex;

      const bumpTex = new THREE.CanvasTexture(bumpCanvas);
      bumpTex.wrapS = THREE.RepeatWrapping;
      bumpTex.wrapT = THREE.RepeatWrapping;
      bumpTex.repeat.set(22, 4);
      bumpTex.colorSpace = THREE.NoColorSpace;
      bumpTex.anisotropy = maxAniso;
      bumpTex.needsUpdate = true;
      this.wallBumpMap = bumpTex;
    }
  }

  private getEnvMap(): THREE.Texture | null {
    return this.environmentTexture ?? this.backgroundTexture ?? null;
  }

  private createLotteryTable(color: number): THREE.Group {
    const table = new THREE.Group();
    table.name = 'biombo-table-asset';
    const scale = 0.92 / 0.079;
    table.rotation.y = Math.PI / 2;
    table.scale.setScalar(scale);

    const envMap = this.getEnvMap();

    const backWallMaterial = new THREE.MeshPhysicalMaterial({
      color: 0x1a1d24,
      roughness: 0.32,
      metalness: 0.18,
      roughnessMap: this.satinRoughnessMap ?? null,
      bumpMap: this.satinBumpMap ?? null,
      bumpScale: 0.004,
      clearcoat: 0.32,
      clearcoatRoughness: 0.22,
      envMap,
      envMapIntensity: 0.95,
    });

    const chuteRailsMaterial = new THREE.MeshPhysicalMaterial({
      color: 0x22262e,
      metalness: 0.9,
      roughness: 0.22,
      roughnessMap: this.brushedMetalMap ?? null,
      bumpMap: this.brushedMetalMap ?? null,
      bumpScale: 0.01,
      clearcoat: 0.35,
      clearcoatRoughness: 0.16,
      envMap,
      envMapIntensity: 1.35,
    });

    const chuteGlassMaterial = new THREE.MeshPhysicalMaterial({
      color: 0xf4f9ff,
      transparent: true,
      opacity: 0.15,
      roughness: 0.01,
      metalness: 0.0,
      ior: 1.5,
      reflectivity: 1.0,
      specularIntensity: 1.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.015,
      side: THREE.DoubleSide,
      depthWrite: false,
      envMap,
      envMapIntensity: 1.3,
    });

    const chromeMaterial = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      metalness: 0.98,
      roughness: 0.06,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      envMap,
      envMapIntensity: 1.65,
    });

    const collectorMaterial = new THREE.MeshPhysicalMaterial({
      color: 0x4e5866,
      metalness: 0.86,
      roughness: 0.18,
      roughnessMap: this.brushedMetalMap ?? null,
      bumpMap: this.brushedMetalMap ?? null,
      bumpScale: 0.008,
      clearcoat: 0.75,
      clearcoatRoughness: 0.14,
      envMap,
      envMapIntensity: 1.55,
    });

    const railGlassMaterial = new THREE.MeshPhysicalMaterial({
      color: 0xf4f9ff,
      transparent: true,
      opacity: 0.18,
      roughness: 0.015,
      metalness: 0.02,
      ior: 1.52,
      reflectivity: 1.0,
      specularIntensity: 1.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.015,
      side: THREE.DoubleSide,
      depthWrite: false,
      envMap,
      envMapIntensity: 1.55,
    });

    const railBedMaterial = new THREE.MeshPhysicalMaterial({
      color: 0x14161b,
      roughness: 0.28,
      metalness: 0.84,
      roughnessMap: this.brushedMetalMap ?? null,
      bumpMap: this.brushedMetalMap ?? null,
      bumpScale: 0.008,
      clearcoat: 0.25,
      clearcoatRoughness: 0.2,
      envMap,
      envMapIntensity: 1.1,
    });

    const railNeonStripMaterial = new THREE.MeshStandardMaterial({
      color: 0x00e5ff,
      emissive: 0x00c8ff,
      emissiveIntensity: 2.4,
      roughness: 0.12,
      metalness: 0.1,
    });

    const partsList = [
      'Base',
      'Back Wall',
      'Back Panel',
      'Ball Holder',
      'Ball Holder Glass',
      'Container_1',
      'Container_2',
      'Collector',
      'Collector_Axle',
      'Collector_Support',
      'Switch',
    ];

    for (const name of partsList) {
      const template = this.lotteryTableTemplates.get(name);
      if (!template) {
        continue;
      }
      const part = this.cloneModelObject(template, this.machineModelNormalization);
      part.name = name;
      part.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) {
          return;
        }

        object.castShadow = true;
        object.receiveShadow = true;

        const objName = object.name.toLowerCase();

        if (name === 'Back Wall') {
          object.material = backWallMaterial.clone();
        } else if (name === 'Ball Holder') {
          object.material = chuteRailsMaterial.clone();
        } else if (name === 'Ball Holder Glass') {
          object.material = chuteGlassMaterial.clone();
        } else if (name === 'Collector') {
          object.material = collectorMaterial.clone();
        } else if (
          name === 'Collector_Axle' ||
          name === 'Collector_Support' ||
          name === 'Switch'
        ) {
          object.material = chromeMaterial.clone();
        } else if (name === 'Container_2' || name === 'Container_1') {
          if (objName.includes('plane009_1') || objName.includes('neon') || objName.includes('strip')) {
            object.material = railNeonStripMaterial.clone();
          } else if (objName.includes('plane009') || objName.includes('front') || objName.includes('glass')) {
            object.material = railGlassMaterial.clone();
            object.renderOrder = 20;
          } else {
            object.material = railBedMaterial.clone();
          }
        } else if (name === 'Base') {
          object.material = new THREE.MeshPhysicalMaterial({
            color,
            metalness: 0.24,
            roughness: 0.28,
            roughnessMap: this.satinRoughnessMap ?? null,
            bumpMap: this.satinBumpMap ?? null,
            bumpScale: 0.005,
            clearcoat: 0.52,
            clearcoatRoughness: 0.16,
            envMap,
            envMapIntensity: 0.95,
          });
        } else {
          object.material = Array.isArray(object.material)
            ? object.material.map((mat) => {
              const clone = mat.clone();
              if ('envMap' in clone) {
                clone.envMap = envMap;
              }
              return clone;
            })
            : (() => {
              const clone = object.material.clone();
              if ('envMap' in clone) {
                clone.envMap = envMap;
              }
              return clone;
            })();
        }
      });
      table.add(part);
    }

    this.setLotteryTableColor(table, color);
    return table;
  }

  private buildInternalMechanismFromGLTF(lotteryScene: THREE.Group): void {
    if (!this.drumGroup) {
      return;
    }

    const envMap = this.getEnvMap();

    const mechanism = new THREE.Group();
    mechanism.name = 'internal-mechanism';
    mechanism.position.set(0, 0, 0);
    mechanism.renderOrder = 2;

    const agitatorAssembly = new THREE.Group();
    agitatorAssembly.name = 'agitator-assembly';

    const fixedAxleAssembly = new THREE.Group();
    fixedAxleAssembly.name = 'fixed-paddle-axle-assembly';

    const scale = 0.92 / 0.079;

    const neonRingMaterial = new THREE.MeshStandardMaterial({
      color: 0x00e5ff,
      emissive: 0x00c8ff,
      emissiveIntensity: 2.6,
      roughness: 0.12,
      metalness: 0.1,
    });

    const paddleMaterial = new THREE.MeshPhysicalMaterial({
      color: 0x454e5c,
      emissive: 0x061b24,
      emissiveIntensity: 0.25,
      metalness: 0.92,
      roughness: 0.18,
      roughnessMap: this.brushedMetalMap ?? null,
      bumpMap: this.brushedMetalMap ?? null,
      bumpScale: 0.01,
      clearcoat: 0.4,
      clearcoatRoughness: 0.14,
      envMap,
      envMapIntensity: 1.5,
    });

    const chromeMaterial = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      metalness: 0.98,
      roughness: 0.06,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      envMap,
      envMapIntensity: 1.65,
    });

    const paddleTemplate = this.findModelObject(lotteryScene, 'Paddle')
      ?? this.findModelObject(lotteryScene, 'Paddle.003');
    const paddleRingTemplate = this.findModelObject(lotteryScene, 'Paddle_Ring')
      ?? this.findModelObject(lotteryScene, 'Circle002');
    const paddleAxleTemplate = this.findModelObject(lotteryScene, 'Paddle_Axle');
    const paddleEndTemplate = this.findModelObject(lotteryScene, 'Paddle_end');

    const centerOffset = new THREE.Vector3(0.02, 3.03, 0.0);

    const parts = [
      { tmpl: paddleTemplate, mat: paddleMaterial, isArm: true },
      { tmpl: paddleRingTemplate, mat: neonRingMaterial, isArm: false },
      { tmpl: paddleAxleTemplate, mat: chromeMaterial, isArm: false },
      { tmpl: paddleEndTemplate, mat: chromeMaterial, isArm: false },
    ];

    let paddleArmClone: THREE.Object3D | undefined;

    parts.forEach(({ tmpl, mat, isArm }) => {
      if (!tmpl) return;
      const clone = this.cloneModelObject(tmpl, this.machineModelNormalization);
      clone.position.sub(centerOffset);
      clone.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.material = mat;
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      });
      if (isArm) {
        paddleArmClone = clone;
      }
      if (tmpl === paddleAxleTemplate) {
        fixedAxleAssembly.add(clone);
      } else {
        agitatorAssembly.add(clone);
      }
    });

    agitatorAssembly.scale.setScalar(scale);
    agitatorAssembly.rotation.y = Math.PI / 2;
    mechanism.add(agitatorAssembly);

    fixedAxleAssembly.scale.setScalar(scale);
    fixedAxleAssembly.rotation.y = Math.PI / 2;
    this.drumGroup.add(fixedAxleAssembly);

    this.drumGroup.add(mechanism);
    this.mechanismGroup = mechanism;

    this.machineRoot.updateMatrixWorld(true);
    const mechBox = new THREE.Box3().setFromObject(agitatorAssembly);
    const mMin = this.machineRoot.worldToLocal(mechBox.min.clone());
    const mMax = this.machineRoot.worldToLocal(mechBox.max.clone());
    const mCenter = this.machineRoot.worldToLocal(mechBox.getCenter(new THREE.Vector3()));
    const paddleR = Math.max(
      Math.abs(mMin.x),
      Math.abs(mMax.x),
      Math.abs(mMin.y),
      Math.abs(mMax.y),
    );
    if (Number.isFinite(paddleR) && paddleR > 4) {
      this.chamberMetrics.paddleRadius = paddleR;
    }
    if (Number.isFinite(mMin.z) && Number.isFinite(mMax.z) && Number.isFinite(mCenter.z)) {
      this.chamberMetrics.paddleMinZ = mMin.z;
      this.chamberMetrics.paddleMaxZ = mMax.z;
      this.chamberMetrics.paddleCenterZ = mCenter.z;
    }

    const angleSource = paddleArmClone ?? agitatorAssembly;
    let maxTipDistSq = 0;
    let tipAngle = 0;
    angleSource.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const posAttr = obj.geometry.getAttribute('position');
      if (!posAttr) return;
      const v = new THREE.Vector3();
      for (let i = 0; i < posAttr.count; i++) {
        v.fromBufferAttribute(posAttr, i);
        obj.localToWorld(v);
        this.machineRoot.worldToLocal(v);
        const dSq = v.x * v.x + v.y * v.y;
        if (dSq > maxTipDistSq) {
          maxTipDistSq = dSq;
          tipAngle = Math.atan2(v.y, v.x);
        }
      }
    });
    if (maxTipDistSq > 16) {
      this.chamberMetrics.paddleBaseAngle = tipAngle;
    }

    const ballGroup = new THREE.Group();
    ballGroup.name = 'internal-ball-group';
    ballGroup.renderOrder = 3;
    ballGroup.position.set(0, 0, 0);
    this.machineRoot.add(ballGroup);
    this.ballGroup = ballGroup;

    this.buildAgitationBalls();
  }

  public async changeBackground(direction: -1 | 1): Promise<void> {
    if (!this.scene || this.isChangingBackground()) {
      return;
    }

    const nextIndex = (
      this.currentBackgroundIndex + direction + this.backgrounds.length
    ) % this.backgrounds.length;
    if (nextIndex === this.currentBackgroundIndex) {
      return;
    }

    this.isChangingBackground.set(true);
    this.backgroundError.set(null);

    try {
      const nextBackground = this.backgrounds[nextIndex];
      const texture = await this.loadBackgroundTexture(nextBackground.folder);
      const previousTexture = this.backgroundTexture;
      this.backgroundTexture = texture;
      const envTexture = this.buildEnvironmentTexture(texture);
      this.scene.background = this.backdropRoot ? new THREE.Color(0x06080c) : texture;
      this.scene.environment = envTexture;

      this.scene.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) {
          return;
        }
        const updateMat = (mat: THREE.Material): void => {
          if (mat instanceof THREE.MeshStandardMaterial) {
            mat.envMap = envTexture;
            mat.needsUpdate = true;
          }
        };
        if (Array.isArray(obj.material)) {
          obj.material.forEach(updateMat);
        } else if (obj.material) {
          updateMat(obj.material);
        }
      });

      this.currentBackgroundIndex = nextIndex;
      this.backgroundName.set(nextBackground.label);
      previousTexture?.dispose();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Error al cambiar fondo.';
      this.backgroundError.set(message);
      console.error(error);
    } finally {
      this.isChangingBackground.set(false);
    }
  }

  private loadBackgroundTexture(folder: string): Promise<THREE.CubeTexture> {
    return new Promise<THREE.CubeTexture>((resolve, reject) => {
      new THREE.CubeTextureLoader()
        .setPath(`/assets/skybox/${folder}/`)
        .load(
          ['posx.png', 'negx.png', 'posy.png', 'negy.png', 'posz.png', 'negz.png'],
          (texture) => {
            texture.colorSpace = THREE.SRGBColorSpace;
            resolve(texture);
          },
          undefined,
          reject,
        );
    });
  }

  private loadBackdropScene(modelScene: THREE.Group): THREE.Group {
    const backdropPartNames = [
      'Circle',
      'Circle.001',
      'Circle.002',
      'Circle.004',
      'Circle.005',
      'Circle.006',
      'Circle.007',
      'Circle.008',
      'Circle.009',
      'Circle.010',
      'Circle.011',
      'Circle.012',
      'Circle.013',
      'Circle.014',
      'Circle.015',
      'Circle.016',
      'Circle.017',
      'Circle.018',
      'Circle.019',
      'Circle.021',
      'Circle.022',
      'Cube',
      'Cube.001',
      'Cube.002',
      'Cube.003',
      'Cube.004',
      'Cube.006',
      'Cube.007',
      'Cube.010',
      'Curve.001',
      'Curve.002',
      'Curve.003',
      'Curve.004',
      'Curve.027',
      'light frame',
      'Plane',
      'Plane.031',
      'Plano',
      'Wall Light.001',
      'Wall Light.002',
      'Wall Light.003',
    ];
    const backdropLogoNames = new Set(['Curve.001', 'Curve.002', 'Curve.003', 'Curve.004', 'Curve.027']);
    const floorPartNames = new Set(['Plano', 'Plane', 'Plane.031']);
    const hsl = { h: 0, s: 0, l: 0 };
    const coolFloorTint = new THREE.Color(0x96a4b4);
    const backdrop = new THREE.Group();
    backdrop.name = 'biombo-backdrop';
    backdrop.rotation.y = -Math.PI / 2;
    backdrop.scale.set(3.2, 3.2, 3.2);
    this.backdropLogoSlots.length = 0;
    const backdropLogoParts = new Map<string, THREE.Object3D>();
    const envMap = this.getEnvMap();
    const maxAnisotropy = this.renderer ? Math.min(16, this.renderer.capabilities.getMaxAnisotropy()) : 8;

    const missingParts: string[] = [];
    for (const name of backdropPartNames) {
      const source = this.findModelObject(modelScene, name);
      if (!source) {
        missingParts.push(name);
        continue;
      }

      const part = this.cloneModelObject(source);
      if (backdropLogoNames.has(name)) {
        part.visible = false;
        backdropLogoParts.set(name, part);
      }
      const isLogoPart = backdropLogoNames.has(name);
      const isLightFrame = name === 'light frame';
      const isWallLight = name.startsWith('Wall Light');
      const isFloorPart = floorPartNames.has(name);

      part.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) {
          return;
        }

        object.castShadow = false;
        object.receiveShadow = true;

        const enhanceMaterial = (mat: THREE.Material): THREE.Material => {
          if (mat instanceof THREE.MeshStandardMaterial) {
            const clone = mat.clone();
            clone.envMap = envMap;

            if (isLogoPart) {
              clone.color.setHex(0xc4cdd8);
              clone.roughness = 0.28;
              clone.metalness = 0.68;
              clone.envMapIntensity = 0.92;
            } else if (isLightFrame) {
              clone.color.setHex(0xe8bdf2);
              clone.emissive.setHex(0xc97ee3);
              clone.emissiveIntensity = 1.45;
              clone.roughness = 0.26;
              clone.metalness = 0.08;
              clone.envMapIntensity = 0.5;
            } else if (isWallLight) {
              clone.color.getHSL(hsl);
              if (hsl.l > 0.55 || clone.emissive.getHex() !== 0) {
                clone.color.setHex(0xffe7ba);
                clone.emissive.setHex(0xffd28a);
                clone.emissiveIntensity = 1.6;
              } else {
                clone.color.setHex(0x1f2329);
                clone.roughness = 0.32;
                clone.metalness = 0.72;
              }
              clone.envMapIntensity = 0.55;
            } else if (isFloorPart) {
              clone.color.multiplyScalar(0.36).multiply(coolFloorTint);
              clone.roughness = Math.min(0.42, Math.max(0.32, clone.roughness));
              clone.metalness = 0.08;
              clone.envMapIntensity = 0.52;
            } else {
              clone.color.getHSL(hsl);
              if (clone.emissive.getHex() !== 0) {
                clone.emissiveIntensity = Math.max(clone.emissiveIntensity, 1.15);
              }
              if (hsl.s > 0.16) {
                clone.color.multiplyScalar(0.84);
                clone.roughness = Math.min(0.48, Math.max(0.28, clone.roughness));
                clone.metalness = Math.min(0.25, clone.metalness);
                clone.envMapIntensity = 0.62;
              } else if (hsl.l > 0.62) {
                clone.color.multiplyScalar(0.76);
                clone.roughness = Math.min(0.48, Math.max(0.3, clone.roughness));
                clone.metalness = Math.min(0.2, clone.metalness);
                clone.envMapIntensity = 0.56;
              } else {
                clone.color.multiplyScalar(0.42);
                clone.roughness = Math.min(0.56, Math.max(0.34, clone.roughness));
                clone.metalness = Math.min(0.28, clone.metalness);
                clone.envMapIntensity = 0.48;
              }
            }

            if (clone.map) {
              clone.map.anisotropy = maxAnisotropy;
            }
            if (clone.roughnessMap) {
              clone.roughnessMap.anisotropy = maxAnisotropy;
            }
            if (clone.normalMap) {
              clone.normalMap.anisotropy = maxAnisotropy;
            }
            return clone;
          }
          return mat;
        };

        object.material = Array.isArray(object.material)
          ? object.material.map(enhanceMaterial)
          : enhanceMaterial(object.material);
      });

      backdrop.add(part);
    }

    if (missingParts.length > 0) {
      throw new Error(
        `No se encontraron elementos del escenario en render-final.glb: ${missingParts.join(', ')}.`,
      );
    }

    backdrop.add(this.createBackdropWall());

    const logoPrototype = ['Curve.003', 'Curve.004'].map((name) => {
      const part = backdropLogoParts.get(name);
      if (!part) {
        throw new Error(`No se pudo cargar la pieza ${name} del logo REX Ludus.`);
      }
      return part;
    });

    for (let slotIndex = 0; slotIndex < 4; slotIndex++) {
      const slot = logoPrototype.map((prototype) => {
        const object = slotIndex === 0 ? prototype : prototype.clone(true);
        if (slotIndex > 0) {
          backdrop.add(object);
        }
        return {
          object,
          position: prototype.position.clone(),
          scale: prototype.scale.clone(),
        };
      });
      this.backdropLogoSlots.push(slot);
    }

    return backdrop;
  }

  private createBackdropWall(): THREE.Group {
    const wall = new THREE.Group();
    wall.name = 'biombo-backdrop-wall';

    const radius = 20.6;
    const height = 12.1;
    const startAngle = Math.PI;
    const wallMaterial = new THREE.MeshPhysicalMaterial({
      color: 0x262b32,
      map: this.wallAlbedoMap ?? null,
      emissive: 0x030406,
      emissiveIntensity: 0.06,
      roughness: 0.29,
      roughnessMap: this.wallRoughnessMap ?? this.satinRoughnessMap ?? null,
      bumpMap: this.wallBumpMap ?? this.satinBumpMap ?? null,
      bumpScale: 0.022,
      metalness: 0.12,
      ior: 1.58,
      reflectivity: 1.0,
      specularIntensity: 1.0,
      clearcoat: 0.35,
      clearcoatRoughness: 0.28,
      clearcoatRoughnessMap: this.wallRoughnessMap ?? null,
      envMap: this.getEnvMap(),
      envMapIntensity: 0.56,
      side: THREE.BackSide,
    });
    const wallMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius, height, 96, 1, true, startAngle, Math.PI),
      wallMaterial,
    );
    wallMesh.name = 'biombo-backdrop-wall-surface';
    wallMesh.position.y = height / 2;
    wallMesh.receiveShadow = true;
    wall.add(wallMesh);

    const seamMaterial = new THREE.MeshStandardMaterial({
      color: 0x4b525c,
      roughness: 0.26,
      metalness: 0.58,
      envMap: this.getEnvMap(),
      envMapIntensity: 0.8,
    });
    for (let index = 1; index < 12; index++) {
      const angle = startAngle + (Math.PI * index) / 12;
      const seam = new THREE.Mesh(
        new THREE.BoxGeometry(0.024, height - 0.2, 0.02),
        seamMaterial,
      );
      seam.name = `biombo-backdrop-wall-seam-${index}`;
      seam.position.set(
        (radius - 0.025) * Math.sin(angle),
        height / 2,
        (radius - 0.025) * Math.cos(angle),
      );
      seam.rotation.y = angle;
      wall.add(seam);
    }

    const wallLighting = [
      { color: 0x56e390, position: [-15.5, 6.2, 10.5], intensity: 235, distance: 72 },
      { color: 0x4ea3ff, position: [-16.8, 6.4, 2.5], intensity: 250, distance: 76 },
      { color: 0xd966d0, position: [-16.0, 6.2, -7.5], intensity: 235, distance: 72 },
      { color: 0x62e89a, position: [-5.0, 2.5, 13.5], intensity: 95, distance: 48 },
      { color: 0xe87ae0, position: [-5.0, 2.5, -13.5], intensity: 95, distance: 48 },
      { color: 0xffdfb8, position: [-2.0, 10.2, 0], intensity: 135, distance: 68 },
    ] as const;
    for (const { color, position, intensity, distance } of wallLighting) {
      const light = new THREE.PointLight(color, intensity, distance, 1.7);
      light.position.set(position[0], position[1], position[2]);
      wall.add(light);
    }

    return wall;
  }

  private createMachineModelNormalization(modelScene: THREE.Group): THREE.Matrix4 {
    modelScene.updateMatrixWorld(true);
    const sourceBase = this.findModelObject(modelScene, 'Base');
    if (!sourceBase) {
      throw new Error('No se encontró la pieza Base del biombo en el modelo 3D.');
    }

    let baseMesh: THREE.Mesh | undefined;
    sourceBase.traverse((object) => {
      if (!baseMesh && object instanceof THREE.Mesh) {
        baseMesh = object;
      }
    });
    if (!baseMesh) {
      throw new Error('La pieza Base del biombo no contiene una malla válida.');
    }

    baseMesh.geometry.computeBoundingBox();
    const minY = baseMesh.geometry.boundingBox?.min.y;
    if (minY === undefined || !Number.isFinite(minY)) {
      throw new Error('No se pudo calcular la posición vertical de la Base del biombo.');
    }

    const canonicalBase = new THREE.Matrix4().compose(
      new THREE.Vector3(0, -minY, 0),
      new THREE.Quaternion(),
      new THREE.Vector3(1, 1, 1),
    );
    return canonicalBase.multiply(sourceBase.matrixWorld.clone().invert());
  }

  private findModelObject(root: THREE.Object3D, name: string): THREE.Object3D | undefined {
    const normalizedName = name.replace(/[^a-z0-9]/gi, '').toLowerCase();
    let match: THREE.Object3D | undefined;
    root.traverse((object) => {
      if (!match && object.name.replace(/[^a-z0-9]/gi, '').toLowerCase() === normalizedName) {
        match = object;
      }
    });
    return match;
  }

  private cloneModelObject(
    source: THREE.Object3D,
    normalization = new THREE.Matrix4(),
  ): THREE.Object3D {
    source.updateWorldMatrix(true, false);
    const clone = source.clone(true);
    normalization.clone().multiply(source.matrixWorld).decompose(
      clone.position,
      clone.quaternion,
      clone.scale,
    );
    return clone;
  }

  private initCollectorDoorDeltas(
    animations: THREE.AnimationClip[],
    collectorTemplate?: THREE.Object3D,
  ): void {
    const collectorClip = animations.find((clip) => /collectoraction/i.test(clip.name));
    const rotationTrack = collectorClip?.tracks.find((track) =>
      track.name.toLowerCase().includes('collector.quaternion'),
    );

    if (!rotationTrack || rotationTrack.getValueSize() !== 4 || rotationTrack.times.length === 0) {
      throw new Error('No se encontró la animación de apertura del receptáculo del biombo.');
    }

    const trackStart = new THREE.Quaternion().fromArray(rotationTrack.values, 0).normalize();
    let trackPeak = trackStart.clone();
    let maximumOpenAngle = 0;
    let firstQuarterTurn: THREE.Quaternion | undefined;

    for (let index = 1; index < rotationTrack.times.length; index++) {
      const rotation = new THREE.Quaternion().fromArray(rotationTrack.values, index * 4).normalize();
      const openAngle = trackStart.angleTo(rotation);
      if (!firstQuarterTurn && openAngle >= Math.PI / 2) {
        firstQuarterTurn = rotation;
      }
      if (openAngle > maximumOpenAngle) {
        maximumOpenAngle = openAngle;
        trackPeak = rotation;
      }
    }

    if (maximumOpenAngle < Math.PI / 4) {
      throw new Error('La animación del receptáculo no contiene una apertura válida.');
    }

    trackPeak = firstQuarterTurn ?? trackPeak;
    const restLocal = collectorTemplate
      ? collectorTemplate.quaternion.clone().normalize()
      : trackStart.clone();
    const restInverse = restLocal.clone().invert();
    this.collectorDoorClosedDelta = restInverse.clone().multiply(trackStart).normalize();
    this.collectorDoorOpenDelta = restInverse.clone().multiply(trackPeak).normalize();
  }

  private applyCollectorDoorInitialState(root: THREE.Group): void {
    const door = root.getObjectByName('Collector');
    if (!door) {
      return;
    }

    const baseQuaternion = door.quaternion.clone();
    const closedRotation = baseQuaternion.clone().multiply(this.collectorDoorClosedDelta).normalize();
    const openRotation = baseQuaternion.clone().multiply(this.collectorDoorOpenDelta).normalize();

    door.quaternion.copy(closedRotation);
    door.updateMatrixWorld(true);
    this.collectorDoorStates.set(door, {
      closedRotation,
      openRotation,
    });
  }

  private getCollectorDoorState(door: THREE.Object3D): CollectorDoorState {
    let state = this.collectorDoorStates.get(door);
    if (!state) {
      const baseQuaternion = door.quaternion.clone();
      const closedRotation = baseQuaternion.clone().multiply(this.collectorDoorClosedDelta).normalize();
      const openRotation = baseQuaternion.clone().multiply(this.collectorDoorOpenDelta).normalize();
      door.quaternion.copy(closedRotation);
      state = {
        closedRotation,
        openRotation,
      };
      this.collectorDoorStates.set(door, state);
    }
    return state;
  }

  private cloneMachineRoot(): THREE.Group {
    const root = this.machineRoot.clone(true);
    const sourceDoor = this.machineRoot.getObjectByName('Collector');
    const clonedDoor = root.getObjectByName('Collector');

    if (sourceDoor && clonedDoor) {
      const sourceState = this.getCollectorDoorState(sourceDoor);
      clonedDoor.quaternion.copy(sourceState.closedRotation);
      this.collectorDoorStates.set(clonedDoor, {
        closedRotation: sourceState.closedRotation.clone(),
        openRotation: sourceState.openRotation.clone(),
      });
    }

    return root;
  }

  public setSecondaryConfig(config: BiomboConfig | null): void {
    if (!this.isReady() || !this.scene || !this.machineRoot) {
      return;
    }

    const previousCount = this.getActiveBiomboCount();

    if (!config) {
      this.clearSecondaryTimers();
      if (this.secondaryRig) {
        this.clearBallEffects(this.secondaryRig.root);
        this.scene.remove(this.secondaryRig.root);
        this.secondaryRig = undefined;
      }
      this.secondaryState.set('IDLE');
      this.secondaryExtractedBalls.set([]);
      this.updateSceneLayout(this.renderer.domElement.clientWidth, this.renderer.domElement.clientHeight);
      if (this.getActiveBiomboCount() !== previousCount) {
        this.activeExtractingRoot = null;
        this.cameraSequence = 'overview';
        this.startIntroSweep();
      }
      return;
    }

    if (this.secondaryRig?.config.id === config.id) {
      this.secondaryRig.config = config;
      return;
    }

    this.clearSecondaryTimers();
    if (this.secondaryRig) {
      this.clearBallEffects(this.secondaryRig.root);
      this.scene.remove(this.secondaryRig.root);
    }
    this.secondaryState.set('IDLE');
    this.secondaryExtractedBalls.set([]);
    this.createSecondaryRig(config);
    this.updateSceneLayout(this.renderer.domElement.clientWidth, this.renderer.domElement.clientHeight);
    if (this.getActiveBiomboCount() !== previousCount) {
      this.activeExtractingRoot = null;
      this.cameraSequence = 'overview';
      this.startIntroSweep();
    }
  }

  private createSecondaryRig(config: BiomboConfig): void {
    const root = this.cloneMachineRoot();
    root.name = 'biombo-machine-beta';
    this.setLotteryTableColor(root, 0x17191f);

    const drawnBalls: THREE.Object3D[] = [];
    root.traverse((object) => {
      if (object.userData['isDrawnBall']) {
        drawnBalls.push(object);
      }
    });
    drawnBalls.forEach((ball) => ball.parent?.remove(ball));

    const drumGroup = root.getObjectByName('sphere-rotation-pivot');
    const mechanismGroup = root.getObjectByName('internal-mechanism');
    const ballGroup = root.getObjectByName('internal-ball-group') as THREE.Group | undefined;

    if (!(drumGroup instanceof THREE.Group) || !(mechanismGroup instanceof THREE.Group)) {
      throw new Error('Error al preparar biombo secundario.');
    }

    const agitationBalls = this.agitationBalls.map((_, index) => {
      const ball = root.getObjectByName(`agitation-ball-${index}`);
      if (!(ball instanceof THREE.Mesh)) {
        throw new Error('Error en conjunto de bolas.');
      }
      ball.visible = true;
      return ball;
    });
    this.applyAgitationBallAppearance(agitationBalls, config);

    const rigStates = agitationBalls.map((mesh, index) => ({
      mesh,
      velocity: new THREE.Vector3(),
      phase: this.agitationBallStates[index]?.phase ?? index * 0.71,
      radius: this.agitationBallStates[index]?.radius ?? 0.92,
      isDropping: false,
      dropDelay: 0,
      isSleeping: false,
      sleepFrames: 0,
    }));

    this.stageBallsInChutes(root, agitationBalls, rigStates, ballGroup);

    this.secondaryRig = {
      config,
      root,
      drumGroup,
      mechanismGroup,
      ballGroup,
      agitationBalls,
      agitationBallStates: rigStates,
      drawTimers: this.secondaryDrawTimers,
      mainRotationAngle: 0,
      mechanismBias: 0,
    };
    this.scene.add(root);
    this.secondaryState.set('IDLE');
    this.secondaryExtractedBalls.set([]);
  }

  public setTertiaryConfig(config: BiomboConfig | null): void {
    if (!this.isReady() || !this.scene || !this.machineRoot) {
      return;
    }

    const previousCount = this.getActiveBiomboCount();

    if (!config) {
      this.clearTertiaryTimers();
      if (this.tertiaryRig) {
        this.clearBallEffects(this.tertiaryRig.root);
        this.scene.remove(this.tertiaryRig.root);
        this.tertiaryRig = undefined;
      }
      this.tertiaryState.set('IDLE');
      this.tertiaryExtractedBalls.set([]);
      this.updateSceneLayout(this.renderer.domElement.clientWidth, this.renderer.domElement.clientHeight);
      if (this.getActiveBiomboCount() !== previousCount) {
        this.activeExtractingRoot = null;
        this.cameraSequence = 'overview';
        this.startIntroSweep();
      }
      return;
    }

    if (this.tertiaryRig?.config.id === config.id) {
      this.tertiaryRig.config = config;
      return;
    }

    this.clearTertiaryTimers();
    if (this.tertiaryRig) {
      this.clearBallEffects(this.tertiaryRig.root);
      this.scene.remove(this.tertiaryRig.root);
    }
    this.tertiaryState.set('IDLE');
    this.tertiaryExtractedBalls.set([]);
    this.createTertiaryRig(config);
    this.updateSceneLayout(this.renderer.domElement.clientWidth, this.renderer.domElement.clientHeight);
    if (this.getActiveBiomboCount() !== previousCount) {
      this.activeExtractingRoot = null;
      this.cameraSequence = 'overview';
      this.startIntroSweep();
    }
  }

  private createTertiaryRig(config: BiomboConfig): void {
    const root = this.cloneMachineRoot();
    root.name = 'biombo-machine-gamma';
    this.setLotteryTableColor(root, 0xc62828);

    const drawnBalls: THREE.Object3D[] = [];
    root.traverse((object) => {
      if (object.userData['isDrawnBall']) {
        drawnBalls.push(object);
      }
    });
    drawnBalls.forEach((ball) => ball.parent?.remove(ball));

    const drumGroup = root.getObjectByName('sphere-rotation-pivot');
    const mechanismGroup = root.getObjectByName('internal-mechanism');
    const ballGroup = root.getObjectByName('internal-ball-group') as THREE.Group | undefined;

    if (!(drumGroup instanceof THREE.Group) || !(mechanismGroup instanceof THREE.Group)) {
      throw new Error('Error al preparar biombo terciario.');
    }

    const agitationBalls = this.agitationBalls.map((_, index) => {
      const ball = root.getObjectByName(`agitation-ball-${index}`);
      if (!(ball instanceof THREE.Mesh)) {
        throw new Error('Error en conjunto de bolas.');
      }
      ball.visible = true;
      return ball;
    });
    this.applyAgitationBallAppearance(agitationBalls, config);

    const rigStates = agitationBalls.map((mesh, index) => ({
      mesh,
      velocity: new THREE.Vector3(),
      phase: this.agitationBallStates[index]?.phase ?? index * 0.71,
      radius: this.agitationBallStates[index]?.radius ?? 0.92,
      isDropping: false,
      dropDelay: 0,
      isSleeping: false,
      sleepFrames: 0,
    }));

    this.stageBallsInChutes(root, agitationBalls, rigStates, ballGroup);

    this.tertiaryRig = {
      config,
      root,
      drumGroup,
      mechanismGroup,
      ballGroup,
      agitationBalls,
      agitationBallStates: rigStates,
      drawTimers: this.tertiaryDrawTimers,
      mainRotationAngle: 0,
      mechanismBias: 0,
    };
    this.scene.add(root);
    this.tertiaryState.set('IDLE');
    this.tertiaryExtractedBalls.set([]);
  }

  public setQuaternaryConfig(config: BiomboConfig | null): void {
    if (!this.isReady() || !this.scene || !this.machineRoot) {
      return;
    }

    const previousCount = this.getActiveBiomboCount();

    if (!config) {
      this.clearQuaternaryTimers();
      if (this.quaternaryRig) {
        this.clearBallEffects(this.quaternaryRig.root);
        this.scene.remove(this.quaternaryRig.root);
        this.quaternaryRig = undefined;
      }
      this.quaternaryState.set('IDLE');
      this.quaternaryExtractedBalls.set([]);
      this.updateSceneLayout(this.renderer.domElement.clientWidth, this.renderer.domElement.clientHeight);
      if (this.getActiveBiomboCount() !== previousCount) {
        this.activeExtractingRoot = null;
        this.cameraSequence = 'overview';
        this.startIntroSweep();
      }
      return;
    }

    if (this.quaternaryRig?.config.id === config.id) {
      this.quaternaryRig.config = config;
      return;
    }

    this.clearQuaternaryTimers();
    if (this.quaternaryRig) {
      this.clearBallEffects(this.quaternaryRig.root);
      this.scene.remove(this.quaternaryRig.root);
    }
    this.quaternaryState.set('IDLE');
    this.quaternaryExtractedBalls.set([]);
    this.createQuaternaryRig(config);
    this.updateSceneLayout(this.renderer.domElement.clientWidth, this.renderer.domElement.clientHeight);
    if (this.getActiveBiomboCount() !== previousCount) {
      this.activeExtractingRoot = null;
      this.cameraSequence = 'overview';
      this.startIntroSweep();
    }
  }

  private createQuaternaryRig(config: BiomboConfig): void {
    const root = this.cloneMachineRoot();
    root.name = 'biombo-machine-delta';
    this.setLotteryTableColor(root, 0x1565c0);

    const drawnBalls: THREE.Object3D[] = [];
    root.traverse((object) => {
      if (object.userData['isDrawnBall']) {
        drawnBalls.push(object);
      }
    });
    drawnBalls.forEach((ball) => ball.parent?.remove(ball));

    const drumGroup = root.getObjectByName('sphere-rotation-pivot');
    const mechanismGroup = root.getObjectByName('internal-mechanism');
    const ballGroup = root.getObjectByName('internal-ball-group') as THREE.Group | undefined;

    if (!(drumGroup instanceof THREE.Group) || !(mechanismGroup instanceof THREE.Group)) {
      throw new Error('Error al preparar biombo cuaternario.');
    }

    const agitationBalls = this.agitationBalls.map((_, index) => {
      const ball = root.getObjectByName(`agitation-ball-${index}`);
      if (!(ball instanceof THREE.Mesh)) {
        throw new Error('Error en conjunto de bolas.');
      }
      ball.visible = true;
      return ball;
    });
    this.applyAgitationBallAppearance(agitationBalls, config);

    const rigStates = agitationBalls.map((mesh, index) => ({
      mesh,
      velocity: new THREE.Vector3(),
      phase: this.agitationBallStates[index]?.phase ?? index * 0.71,
      radius: this.agitationBallStates[index]?.radius ?? 0.92,
      isDropping: false,
      dropDelay: 0,
      isSleeping: false,
      sleepFrames: 0,
    }));

    this.stageBallsInChutes(root, agitationBalls, rigStates, ballGroup);

    this.quaternaryRig = {
      config,
      root,
      drumGroup,
      mechanismGroup,
      ballGroup,
      agitationBalls,
      agitationBallStates: rigStates,
      drawTimers: this.quaternaryDrawTimers,
      mainRotationAngle: 0,
      mechanismBias: 0,
    };
    this.scene.add(root);
    this.quaternaryState.set('IDLE');
    this.quaternaryExtractedBalls.set([]);
  }

  private alignLotteryTable(root: THREE.Group): void {
    const table = root.getObjectByName('biombo-table-asset');
    const machineAnchor = root.getObjectByName('sphere-rotation-pivot');
    const tableAnchor = table?.getObjectByName('Circle005')
      || table?.getObjectByName('Circle005_1')
      || table?.getObjectByName('Back Panel');

    if (!table || !machineAnchor || !tableAnchor) {
      throw new Error('Error al centrar la mesa con el biombo.');
    }

    root.updateWorldMatrix(true, true);
    const tableBounds = new THREE.Box3().setFromObject(tableAnchor);
    const tableCenter = root.worldToLocal(tableBounds.getCenter(new THREE.Vector3()));
    const machineCenter = root.worldToLocal(machineAnchor.getWorldPosition(new THREE.Vector3()));
    const targetCenter = machineCenter.add(new THREE.Vector3(0, 0, -10.8));

    table.position.add(targetCenter.sub(tableCenter));
    root.updateWorldMatrix(true, true);
  }

  private alignLotteryTableToBiombo(root: THREE.Group): void {
    const table = root.getObjectByName('biombo-table-asset');
    const machineAnchor = root.getObjectByName('sphere-rotation-pivot');
    const tableAnchor = table?.getObjectByName('Circle005')
      || table?.getObjectByName('Circle005_1')
      || table?.getObjectByName('Back Panel');

    if (!table || !machineAnchor || !tableAnchor) {
      throw new Error('Error al centrar la mesa con el biombo.');
    }

    root.updateWorldMatrix(true, true);
    const tableCenterWorld = new THREE.Box3()
      .setFromObject(tableAnchor)
      .getCenter(new THREE.Vector3());
    const machineCenterScreen = machineAnchor.getWorldPosition(new THREE.Vector3()).project(this.camera);
    const tableCenterScreen = tableCenterWorld.clone().project(this.camera);
    const targetCenterWorld = new THREE.Vector3(
      machineCenterScreen.x,
      machineCenterScreen.y,
      tableCenterScreen.z,
    ).unproject(this.camera);
    const currentCenterRoot = root.worldToLocal(tableCenterWorld);
    const targetCenterRoot = root.worldToLocal(targetCenterWorld);

    table.position.add(targetCenterRoot.sub(currentCenterRoot));
    root.updateWorldMatrix(true, true);
  }

  private updateBackdropLogos(): void {
    if (!this.backdropRoot) {
      return;
    }

    this.backdropLogoSlots.forEach((slot) => {
      slot.forEach(({ object, position, scale }) => {
        object.position.copy(position);
        object.scale.copy(scale);
        object.visible = false;
      });
    });

    const roots = [
      this.machineRoot,
      this.secondaryRig?.root,
      this.tertiaryRig?.root,
      this.quaternaryRig?.root,
    ].filter((root): root is THREE.Group => !!root);

    for (const [index, root] of roots.entries()) {
      const slot = this.backdropLogoSlots[index];
      const table = root.getObjectByName('biombo-table-asset');
      const tableBase = table?.getObjectByName('Base');
      if (!slot || !tableBase) {
        throw new Error('No se pudo encontrar la base de la mesa para colocar el logo REX Ludus.');
      }

      const tableBounds = new THREE.Box3().setFromObject(tableBase);
      const tableSize = tableBounds.getSize(new THREE.Vector3());
      const tableCenter = tableBounds.getCenter(new THREE.Vector3());
      slot.forEach(({ object }) => {
        object.visible = true;
      });

      this.backdropRoot.updateWorldMatrix(true, true);
      const logoBounds = new THREE.Box3();
      slot.forEach(({ object }) => logoBounds.expandByObject(object));
      const logoWidth = logoBounds.getSize(new THREE.Vector3()).x;
      if (logoWidth <= 0 || tableSize.x <= 0) {
        throw new Error('No se pudo calcular el tamaño para ajustar el logo REX Ludus a la mesa.');
      }

      const logoScale = (tableSize.x * 0.28) / logoWidth;
      slot.forEach(({ object }) => object.scale.multiplyScalar(logoScale));
      this.backdropRoot.updateWorldMatrix(true, true);

      const scaledLogoBounds = new THREE.Box3();
      slot.forEach(({ object }) => scaledLogoBounds.expandByObject(object));
      const logoCenter = scaledLogoBounds.getCenter(new THREE.Vector3());
      const targetLogoCenter = new THREE.Vector3(tableCenter.x, tableCenter.y, tableBounds.max.z + 0.04);
      const offset = this.backdropRoot.worldToLocal(targetLogoCenter)
        .sub(this.backdropRoot.worldToLocal(logoCenter));
      slot.forEach(({ object }) => object.position.add(offset));
    }

    this.backdropRoot.updateWorldMatrix(true, true);
  }

  private setLotteryTableColor(root: THREE.Object3D, color: number): void {
    const table = root.getObjectByName('biombo-table-asset');
    if (!table) {
      return;
    }

    table.traverse((object) => {
      if (object.name !== 'Base') {
        return;
      }
      object.traverse((part) => {
        if (!(part instanceof THREE.Mesh)) {
          return;
        }

        const partName = part.name.toLowerCase();
        if (
          partName.includes('container') ||
          partName.includes('plane') ||
          partName.includes('cube') ||
          partName.includes('collector') ||
          partName.includes('switch')
        ) {
          return;
        }

        const applyColor = (material: THREE.Material): THREE.Material => {
          const coloredMaterial = material.clone();
          if ('color' in coloredMaterial && coloredMaterial.color instanceof THREE.Color) {
            coloredMaterial.color.setHex(color);
          }
          return coloredMaterial;
        };
        part.material = Array.isArray(part.material)
          ? part.material.map(applyColor)
          : applyColor(part.material);
      });
    });
  }

  private updateSceneLayout(width: number, height: number): void {
    if (!this.camera || !this.machineRoot) {
      return;
    }

    const portrait = width < height;
    const biomboElevation = 1.2;
    const floorClearance = 26.8;
    let targetFloorY = -floorClearance;

    if (this.quaternaryRig) {
      const scale = portrait ? 0.26 : 0.3;
      const horizontalSeparation = portrait ? 8.5 : 10.5;
      const frontHorizontalSeparation = portrait ? 10.5 : 14.5;
      const verticalSeparation = portrait ? 5.5 : 4.0;
      const depthSeparation = portrait ? 9 : 12;

      this.machineRoot.scale.setScalar(scale);
      this.machineRoot.position.set(-horizontalSeparation, verticalSeparation + biomboElevation, -depthSeparation);

      this.secondaryRig?.root.scale.setScalar(scale);
      this.secondaryRig?.root.position.set(horizontalSeparation, verticalSeparation + biomboElevation, -depthSeparation);

      this.tertiaryRig?.root.scale.setScalar(scale);
      this.tertiaryRig?.root.position.set(-frontHorizontalSeparation, -verticalSeparation + biomboElevation, depthSeparation);

      this.quaternaryRig.root.scale.setScalar(scale);
      this.quaternaryRig.root.position.set(frontHorizontalSeparation, -verticalSeparation + biomboElevation, depthSeparation);

      this.baseCameraPosition.set(0, portrait ? 6.5 : 6.5, portrait ? 58 : 48);
      this.baseCameraTarget.set(0, portrait ? 3.0 : 4.5, 0);
      targetFloorY = -verticalSeparation + biomboElevation - floorClearance * scale;
    } else if (this.tertiaryRig) {
      const scale = portrait ? 0.32 : 0.4;
      const separation = portrait ? 15.0 : 16.5;
      this.machineRoot.scale.setScalar(scale);
      this.machineRoot.position.set(portrait ? 0 : -separation, (portrait ? separation : 0) + biomboElevation, 0);
      this.secondaryRig?.root.scale.setScalar(scale);
      this.secondaryRig?.root.position.set(0, biomboElevation, 0);
      this.tertiaryRig.root.scale.setScalar(scale);
      this.tertiaryRig.root.position.set(portrait ? 0 : separation, (portrait ? -separation : 0) + biomboElevation, 0);
      this.baseCameraPosition.set(0, portrait ? 6.5 : 7.0, portrait ? 54 : 48);
      this.baseCameraTarget.set(0, portrait ? 3.0 : 4.8, 0);

      const lowestY = (portrait ? -separation : 0) + biomboElevation;
      targetFloorY = lowestY + 2 - floorClearance * scale;
    } else if (this.secondaryRig) {
      const scale = portrait ? 0.36 : 0.48;

      const biombo1_X = portrait ? 0 : -12.5;
      const biombo1_Y = (portrait ? 11.5 : 0.0) + biomboElevation;

      const biombo2_X = portrait ? 0 : 12.5;
      const biombo2_Y = (portrait ? -11.5 : 0.0) + biomboElevation;

      this.machineRoot.scale.setScalar(scale);
      this.machineRoot.position.set(biombo1_X, biombo1_Y, 0);

      this.secondaryRig.root.scale.setScalar(scale);
      this.secondaryRig.root.position.set(biombo2_X, biombo2_Y, 0);

      this.baseCameraPosition.set(0, portrait ? 6.0 : 6.0, portrait ? 52 : 44);
      this.baseCameraTarget.set(0, portrait ? 3.0 : 4.0, 0);

      const lowestY = (portrait ? -11.5 : 0.0) + biomboElevation;
      targetFloorY = lowestY - floorClearance * scale;
    } else {
      const scale = portrait ? 0.56 : 0.52;
      this.machineRoot.scale.setScalar(scale);
      this.machineRoot.position.set(0, biomboElevation, 0);
      this.baseCameraPosition.set(0, portrait ? 6.5 : 5.5, portrait ? 64 : 44);
      this.baseCameraTarget.set(0, portrait ? 3.0 : 3.5, 0);
      targetFloorY = biomboElevation - floorClearance * scale;
    }

    this.camera.fov = this.overviewFov;
    this.camera.position.copy(this.baseCameraPosition);
    this.currentCameraTarget.copy(this.baseCameraTarget);
    this.camera.lookAt(this.currentCameraTarget);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);

    const activeRoots = [
      this.machineRoot,
      this.secondaryRig?.root,
      this.tertiaryRig?.root,
      this.quaternaryRig?.root,
    ].filter((r): r is THREE.Group => !!r);

    for (const root of activeRoots) {
      root.position.y += 2 / root.scale.y;
      this.alignLotteryTableToBiombo(root);
      root.updateMatrixWorld(true);
    }

    const getTableBaseMinY = (root: THREE.Group | undefined): number | null => {
      const tableBase = root?.getObjectByName('biombo-table-asset')?.getObjectByName('Base');
      if (!tableBase) {
        return null;
      }
      const minY = new THREE.Box3().setFromObject(tableBase).min.y;
      return Number.isFinite(minY) ? minY : null;
    };

    const tableMinYs = activeRoots.map(getTableBaseMinY).filter((y): y is number => y !== null);
    if (tableMinYs.length > 0) {
      targetFloorY = Math.min(...tableMinYs);
    }

    if (this.state() === 'IDLE') {
      this.stageBallsInChutes(this.machineRoot, this.agitationBalls, this.agitationBallStates, this.ballGroup);
    }
    if (this.secondaryRig && this.secondaryState() === 'IDLE') {
      this.stageBallsInChutes(
        this.secondaryRig.root,
        this.secondaryRig.agitationBalls,
        this.secondaryRig.agitationBallStates,
        this.secondaryRig.ballGroup,
      );
    }
    if (this.tertiaryRig && this.tertiaryState() === 'IDLE') {
      this.stageBallsInChutes(
        this.tertiaryRig.root,
        this.tertiaryRig.agitationBalls,
        this.tertiaryRig.agitationBallStates,
        this.tertiaryRig.ballGroup,
      );
    }
    if (this.quaternaryRig && this.quaternaryState() === 'IDLE') {
      this.stageBallsInChutes(
        this.quaternaryRig.root,
        this.quaternaryRig.agitationBalls,
        this.quaternaryRig.agitationBallStates,
        this.quaternaryRig.ballGroup,
      );
    }

    if (this.backdropRoot) {
      this.backdropRoot.position.y = targetFloorY;
      this.backdropRoot.updateWorldMatrix(true, true);
      this.updateBackdropLogos();
    }

    if (this.quaternaryRig && this.tertiaryRig && this.secondaryRig) {
      const depthSeparation = portrait ? 9 : 12;
      const frontBaseY = Math.min(
        getTableBaseMinY(this.tertiaryRig.root) ?? targetFloorY,
        getTableBaseMinY(this.quaternaryRig.root) ?? targetFloorY,
      );
      const backBaseY = Math.min(
        getTableBaseMinY(this.machineRoot) ?? frontBaseY,
        getTableBaseMinY(this.secondaryRig.root) ?? frontBaseY,
      );
      const podiumHeight = Math.max(0.2, backBaseY - frontBaseY);

      this.updateStagePodium(frontBaseY, podiumHeight, depthSeparation);
    } else {
      if (this.stagePodium) {
        this.stagePodium.visible = false;
      }
    }

    if (this.isIntroActive) {
      this.applyIntroCameraPosition(performance.now());
    }
  }

  private updateStagePodium(frontBaseY: number, podiumHeight: number, depthSeparation: number): void {
    if (!this.stagePodium) {
      this.stagePodium = new THREE.Group();
      this.stagePodium.name = 'stage-tiered-podium';
      this.scene.add(this.stagePodium);
    }

    while (this.stagePodium.children.length > 0) {
      const child = this.stagePodium.children[0];
      this.stagePodium.remove(child);
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
      }
    }

    const podiumWidth = 38;
    const podiumDepth = 24;
    const centerY = frontBaseY + podiumHeight / 2;
    const centerZ = -depthSeparation;
    const envMap = this.getEnvMap();

    const stoneMaterial = new THREE.MeshPhysicalMaterial({
      color: 0x222429,
      roughness: 0.3,
      metalness: 0.22,
      roughnessMap: this.satinRoughnessMap ?? null,
      bumpMap: this.satinBumpMap ?? null,
      bumpScale: 0.008,
      clearcoat: 0.25,
      clearcoatRoughness: 0.28,
      envMap,
      envMapIntensity: 0.85,
    });

    const goldMaterial = new THREE.MeshPhysicalMaterial({
      color: 0xd4af37,
      roughness: 0.14,
      metalness: 0.92,
      clearcoat: 0.85,
      clearcoatRoughness: 0.08,
      envMap,
      envMapIntensity: 1.35,
    });

    const baseGeo = new THREE.BoxGeometry(podiumWidth, podiumHeight, podiumDepth);
    const baseMesh = new THREE.Mesh(baseGeo, stoneMaterial);
    baseMesh.position.set(0, centerY, centerZ);
    baseMesh.receiveShadow = true;
    baseMesh.castShadow = true;
    this.stagePodium.add(baseMesh);

    const topCapHeight = 0.35;
    const capGeo = new THREE.BoxGeometry(podiumWidth + 0.8, topCapHeight, podiumDepth + 0.8);
    const capMesh = new THREE.Mesh(capGeo, stoneMaterial);
    capMesh.position.set(0, frontBaseY + podiumHeight - topCapHeight / 2, centerZ);
    capMesh.receiveShadow = true;
    capMesh.castShadow = true;
    this.stagePodium.add(capMesh);

    const trimHeight = 0.12;
    const trimGeo = new THREE.BoxGeometry(podiumWidth + 0.9, trimHeight, 0.1);
    const trimMesh = new THREE.Mesh(trimGeo, goldMaterial);
    trimMesh.position.set(
      0,
      frontBaseY + podiumHeight - topCapHeight,
      centerZ + (podiumDepth + 0.8) / 2,
    );
    trimMesh.castShadow = true;
    this.stagePodium.add(trimMesh);

    this.stagePodium.visible = true;
  }

  private stageBallsInChutes(
    machineRoot: THREE.Group,
    balls: THREE.Mesh[],
    ballStates: AgitationBallState[],
    ballGroup?: THREE.Group,
  ): void {
    if (!balls || balls.length === 0) return;

    machineRoot.updateWorldMatrix(true, true);

    const numChutes = 8;
    const ballRadius = ballStates[0]?.radius || 0.92;
    const rowSpacing = ballRadius * 2.1;

    const table = machineRoot.getObjectByName('biombo-table-asset');
    const tableAnchor = table?.getObjectByName('Circle005')
      || table?.getObjectByName('Circle005_1')
      || table?.getObjectByName('Back Panel');

    let tableOffsetX = 0;
    let tableOffsetY = 0;
    if (tableAnchor) {
      const anchorCenter = machineRoot.worldToLocal(
        new THREE.Box3().setFromObject(tableAnchor).getCenter(new THREE.Vector3()),
      );
      if (Number.isFinite(anchorCenter.x) && Number.isFinite(anchorCenter.y)) {
        tableOffsetX = anchorCenter.x;
        tableOffsetY = anchorCenter.y;
      }
    }

    const holderObj = machineRoot.getObjectByName('Ball Holder');
    const holderGlassObj = machineRoot.getObjectByName('Ball Holder Glass');

    let firstColX = tableOffsetX - 7.5;
    let stepX = 15 / (numChutes - 1);
    const baseY = 11.2 + tableOffsetY;
    let chuteDepth = -ballRadius * 1.5;
    const chuteExitY = 9.8 + tableOffsetY;

    if (holderObj) {
      const holderBox = new THREE.Box3().setFromObject(holderObj);
      const holderMin = machineRoot.worldToLocal(holderBox.min.clone());
      const holderMax = machineRoot.worldToLocal(holderBox.max.clone());
      const holderCenter = machineRoot.worldToLocal(holderBox.getCenter(new THREE.Vector3()));

      if (
        Number.isFinite(holderMin.x) &&
        Number.isFinite(holderMax.x) &&
        Number.isFinite(holderMin.z) &&
        Number.isFinite(holderMax.z)
      ) {
        const innerWidth = (holderMax.x - holderMin.x) * 0.93;
        const colWidth = innerWidth / numChutes;
        firstColX = holderCenter.x - innerWidth * 0.5 + colWidth * 0.5;
        stepX = colWidth;

        let frontZ = holderMax.z;
        if (holderGlassObj) {
          const glassBox = new THREE.Box3().setFromObject(holderGlassObj);
          const glassMax = machineRoot.worldToLocal(glassBox.max.clone());
          if (Number.isFinite(glassMax.z)) {
            frontZ = Math.min(holderMax.z, glassMax.z);
          }
        }

        const minSafeZ = holderMin.z + ballRadius * 0.92;
        const maxSafeZ = frontZ - ballRadius * 1.05;
        chuteDepth = maxSafeZ >= minSafeZ
          ? (minSafeZ + maxSafeZ) * 0.5
          : Math.max(minSafeZ, holderCenter.z);
      }
    }

    for (let index = 0; index < balls.length; index++) {
      const ball = balls[index];
      const col = index % numChutes;
      const row = Math.floor(index / numChutes);

      const x = firstColX + col * stepX;
      const y = baseY + row * rowSpacing;
      const z = chuteDepth;

      ball.position.set(x, y, z);
      ball.rotation.set(0, 0, 0);
      ball.visible = true;
      ball.userData['chuteExitY'] = chuteExitY;

      if (ballStates[index]) {
        ballStates[index].velocity.set(0, 0, 0);
        ballStates[index].isDropping = false;
        ballStates[index].dropDelay = 0;
        ballStates[index].isSleeping = false;
        ballStates[index].sleepFrames = 0;
      }
    }
  }

  private triggerBallDrop(ballStates: AgitationBallState[]): void {
    const numChutes = 8;
    ballStates.forEach((ballState, index) => {
      const col = index % numChutes;
      const row = Math.floor(index / numChutes);
      const delay = row * 0.14 + (col % 2 === 0 ? 0.02 : 0.06) + Math.random() * 0.03;
      ballState.isDropping = true;
      ballState.dropDelay = delay;
      ballState.isSleeping = false;
      ballState.sleepFrames = 0;
      ballState.velocity.set(0, -18.0, 0);
    });
  }

  private buildDrumPivotFromGLTF(lotteryScene: THREE.Group): void {
    const pivot = new THREE.Group();
    pivot.name = 'sphere-rotation-pivot';
    pivot.position.copy(this.rotationCenter);

    const sphereAssembly = new THREE.Group();
    sphereAssembly.name = 'rotating-sphere-assembly';

    const scale = 0.92 / 0.079;
    const centerOffset = new THREE.Vector3(0.02, 3.03, 0.0);
    const envMap = this.getEnvMap();

    const chamberObjects = new Map<string, THREE.Object3D>();
    lotteryScene.traverse((object) => {
      const normalized = object.name.replace(/[^a-z0-9]/gi, '').toLowerCase();
      if (normalized === 'chamberglassbody' && !chamberObjects.has('Chamber_Glass_Body')) {
        chamberObjects.set('Chamber_Glass_Body', object);
      } else if (normalized === 'chamberglassfront' && !chamberObjects.has('Chamber_Glass_Front')) {
        chamberObjects.set('Chamber_Glass_Front', object);
      }
    });

    const curvedGlassMaterial = new THREE.MeshPhysicalMaterial({
      color: 0xe6f2ff,
      metalness: 0.0,
      roughness: 0.025,
      transparent: true,
      opacity: 0.14,
      ior: 1.52,
      reflectivity: 1.0,
      specularIntensity: 1.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.015,
      side: THREE.FrontSide,
      depthWrite: false,
      envMap,
      envMapIntensity: 1.85,
    });

    const frontGlassMaterial = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      metalness: 0.0,
      roughness: 0.01,
      transparent: true,
      opacity: 0.055,
      ior: 1.52,
      reflectivity: 1.0,
      specularIntensity: 1.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.01,
      side: THREE.FrontSide,
      depthWrite: false,
      envMap,
      envMapIntensity: 1.45,
    });

    const frontRimMaterial = new THREE.MeshPhysicalMaterial({
      color: 0xf2f8ff,
      metalness: 0.18,
      roughness: 0.04,
      transparent: true,
      opacity: 0.36,
      ior: 1.54,
      reflectivity: 1.0,
      specularIntensity: 1.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.01,
      side: THREE.FrontSide,
      depthWrite: false,
      envMap,
      envMapIntensity: 1.95,
    });

    let glassBodyClone: THREE.Object3D | undefined;
    const glassBodyTemplate = chamberObjects.get('Chamber_Glass_Body');
    if (glassBodyTemplate) {
      glassBodyClone = this.cloneModelObject(glassBodyTemplate, this.machineModelNormalization);
      glassBodyClone.position.sub(centerOffset);
      glassBodyClone.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.material = curvedGlassMaterial;
          obj.castShadow = false;
          obj.receiveShadow = false;
          obj.renderOrder = 10;
        }
      });
      sphereAssembly.add(glassBodyClone);
    }

    let glassFrontClone: THREE.Object3D | undefined;
    const glassFrontTemplate = chamberObjects.get('Chamber_Glass_Front');
    if (glassFrontTemplate) {
      glassFrontClone = this.cloneModelObject(glassFrontTemplate, this.machineModelNormalization);
      glassFrontClone.position.sub(centerOffset);
      glassFrontClone.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          const isRim = obj.name.includes('_1');
          obj.material = isRim ? frontRimMaterial : frontGlassMaterial;
          obj.castShadow = false;
          obj.receiveShadow = false;
          obj.renderOrder = isRim ? 12 : 11;
        }
      });
      sphereAssembly.add(glassFrontClone);
    }

    sphereAssembly.scale.setScalar(scale);
    sphereAssembly.rotation.y = Math.PI / 2;
    pivot.add(sphereAssembly);

    this.machineRoot.add(pivot);
    this.drumGroup = pivot;

    this.machineRoot.updateMatrixWorld(true);
    if (glassBodyClone) {
      const glassBox = new THREE.Box3().setFromObject(glassBodyClone);
      const gMin = this.machineRoot.worldToLocal(glassBox.min.clone());
      const gMax = this.machineRoot.worldToLocal(glassBox.max.clone());
      const measuredRadius = Math.max((gMax.x - gMin.x) * 0.5, (gMax.y - gMin.y) * 0.5);
      if (Number.isFinite(measuredRadius) && measuredRadius > 5) {
        this.chamberMetrics.radius = measuredRadius * 0.96;
      }
      if (Number.isFinite(gMin.z)) {
        this.chamberMetrics.backZ = gMin.z;
      }
      if (Number.isFinite(gMax.z)) {
        this.chamberMetrics.frontZ = gMax.z;
      }
    }
    if (glassFrontClone) {
      const frontBox = new THREE.Box3().setFromObject(glassFrontClone);
      const fCenter = this.machineRoot.worldToLocal(frontBox.getCenter(new THREE.Vector3()));
      if (Number.isFinite(fCenter.z)) {
        this.chamberMetrics.frontZ = fCenter.z;
      }
    }
  }

  private buildAgitationBalls(): void {
    if (!this.ballGroup || !this.config) {
      return;
    }

    this.agitationBalls.forEach((ball) => {
      this.ballGroup?.remove(ball);
      ball.geometry.dispose();
      if (ball.material instanceof THREE.Material) {
        ball.material.dispose();
      }
    });
    this.agitationBalls = [];
    this.agitationBallStates = [];
    this.scene.updateMatrixWorld(true);

    const total = this.config.ballAmount;
    for (let index = 0; index < total; index++) {
      const ballRadius = 0.92;
      const ballNumber = index % 10;
      const ball = this.createNumberedBallMesh(ballNumber, this.config, ballRadius);
      ball.name = `agitation-ball-${index}`;
      ball.userData['ballNumber'] = ballNumber;
      ball.castShadow = true;
      ball.receiveShadow = true;
      ball.renderOrder = 3;

      this.ballGroup.add(ball);
      this.agitationBalls.push(ball);

      this.agitationBallStates.push({
        mesh: ball,
        velocity: new THREE.Vector3(0, 0, 0),
        phase: index * 0.71,
        radius: ballRadius,
        isDropping: false,
        dropDelay: 0,
        isSleeping: false,
        sleepFrames: 0,
      });
    }
  }

  private applyAgitationBallAppearance(balls: THREE.Mesh[], config: BiomboConfig): void {
    balls.forEach((ball, index) => {
      const storedValue = Number(ball.userData['ballNumber']);
      const value = Number.isFinite(storedValue) ? storedValue : index;
      ball.material = this.createNumberedBallMaterial(value, config);
    });
  }

  private createNumberedBallMesh(value: number, config: BiomboConfig, radius: number): THREE.Mesh {
    const geometry = new THREE.SphereGeometry(radius, 32, 32);
    return new THREE.Mesh(geometry, this.createNumberedBallMaterial(value, config));
  }

  private createNumberedBallMaterial(value: number, config: BiomboConfig): THREE.MeshPhysicalMaterial {
    return new THREE.MeshPhysicalMaterial({
      map: this.createBallNumberTexture(value, config),
      roughness: 0.045,
      metalness: 0.03,
      ior: 1.54,
      specularIntensity: 1.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.01,
      reflectivity: 1.0,
      envMap: this.getEnvMap(),
      envMapIntensity: 1.2,
    });
  }

  private stepRigMechanics(
    state: BiomboState,
    drumGroup: THREE.Group | undefined,
    mechanismGroup: THREE.Group | undefined,
    stateRef: { mainRotationAngle: number; mechanismBias: number },
    deltaSeconds: number,
  ): number {
    const isRoundActive = state === 'SHUFFLING' || state === 'PICKING';
    const isShuffling = state === 'SHUFFLING';

    if (drumGroup) {
      drumGroup.rotation.set(0, 0, 0);
    }

    let baseSpinSpeed = 0;
    if (isShuffling) {
      baseSpinSpeed = 0.045;
    } else if (isRoundActive) {
      baseSpinSpeed = 0.025;
    }

    const frameStep = baseSpinSpeed * deltaSeconds * 60;

    if (mechanismGroup) {
      mechanismGroup.rotation.z -= frameStep;
    }

    return frameStep;
  }

  private stepRigBallPhysics(
    state: BiomboState,
    ballGroup: THREE.Group | undefined,
    mechanismGroup: THREE.Group | undefined,
    ballStates: AgitationBallState[],
    spinSpeed: number,
    deltaSeconds: number,
  ): void {
    if (ballStates.length === 0 || state === 'IDLE') {
      return;
    }

    const isShuffling = state === 'SHUFFLING';
    const isPicking = state === 'PICKING';
    const isRoundActive = isShuffling || isPicking;
    const sphereRadius = this.chamberMetrics.radius;
    const paddleRadius = this.chamberMetrics.paddleRadius;
    const paddleCenterZ = this.chamberMetrics.paddleCenterZ;
    const paddleBaseAngle = this.chamberMetrics.paddleBaseAngle;
    const paddleAngle = mechanismGroup ? mechanismGroup.rotation.z : 0;
    const omega = spinSpeed / Math.max(deltaSeconds, 0.001);
    const paddleMinZ = this.chamberMetrics.paddleMinZ;
    const paddleMaxZ = this.chamberMetrics.paddleMaxZ;
    const frontWallBaseZ = this.chamberMetrics.frontZ;
    const backWallBaseZ = this.chamberMetrics.backZ;

    const bladeCos = [0, 0, 0];
    const bladeSin = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const bladeTheta = paddleAngle + paddleBaseAngle + k * ((2 * Math.PI) / 3);
      bladeCos[k] = Math.cos(bladeTheta);
      bladeSin[k] = Math.sin(bladeTheta);
    }

    for (let i = 0; i < ballStates.length; i++) {
      const ballState = ballStates[i];
      const ball = ballState.mesh;
      const velocity = ballState.velocity;

      if (isRoundActive) {
        ballState.isSleeping = false;
        ballState.sleepFrames = 0;
      } else {
        ballState.startX = ball.position.x;
        ballState.startY = ball.position.y;
        ballState.startZ = ball.position.z;
        if (ballState.isSleeping) {
          continue;
        }
      }

      if (ballState.isDropping) {
        if (ballState.dropDelay && ballState.dropDelay > 0) {
          ballState.dropDelay -= deltaSeconds;
          continue;
        }

        const chuteExitY = typeof ball.userData['chuteExitY'] === 'number'
          ? ball.userData['chuteExitY']
          : 9.8;

        velocity.y -= 140.0 * deltaSeconds;
        if (ball.position.y <= chuteExitY) {
          velocity.x += -ball.position.x * 2.5 * deltaSeconds;
          velocity.z += (paddleCenterZ - ball.position.z) * 18.0 * deltaSeconds;
        } else {
          velocity.x = 0;
          velocity.z = 0;
        }
        ball.position.addScaledVector(velocity, deltaSeconds);

        if (ball.position.y < -2.0) {
          ballState.isDropping = false;
        }
        continue;
      }

      velocity.y -= (isRoundActive ? 140.0 : 110.0) * deltaSeconds;

      const bx = ball.position.x;
      const by = ball.position.y;
      const bz = ball.position.z;
      const ballDist = Math.sqrt(bx * bx + by * by);
      const ballPaddleMinZ = paddleMinZ - ballState.radius * 0.9;
      const ballPaddleMaxZ = paddleMaxZ + ballState.radius * 0.9;

      if (
        ballDist > 0.6 &&
        ballDist < paddleRadius + ballState.radius &&
        bz >= ballPaddleMinZ &&
        bz <= ballPaddleMaxZ
      ) {
        for (let k = 0; k < 3; k++) {
          const cosT = bladeCos[k];
          const sinT = bladeSin[k];
          const dRadial = bx * cosT + by * sinT;

          if (dRadial > 0.6 && dRadial <= paddleRadius + ballState.radius * 0.35) {
            const nx = sinT;
            const ny = -cosT;
            const dPerp = bx * nx + by * ny;

            if (isRoundActive) {
              const isScoopZone = dRadial > paddleRadius * 0.72;
              const collisionThreshold = ballState.radius + (isScoopZone ? 0.85 : 0.35);

              if (dPerp > -0.45 && dPerp < collisionThreshold) {
                const bladeLinearSpeed = omega * dRadial;
                const bladeVx = nx * bladeLinearSpeed;
                const bladeVy = ny * bladeLinearSpeed;

                const relVx = bladeVx - velocity.x;
                const relVy = bladeVy - velocity.y;
                const impactDot = relVx * nx + relVy * ny;

                if (dPerp < ballState.radius * 0.85) {
                  const pushOut = ballState.radius * 0.85 - dPerp;
                  ball.position.x += nx * pushOut;
                  ball.position.y += ny * pushOut;
                }

                if (impactDot > 0) {
                  const bounce = isShuffling ? 1.35 : 1.1;
                  const impulse = Math.max(impactDot, isShuffling ? 15.0 : 5.0) * bounce;

                  velocity.x += nx * impulse;
                  velocity.y += ny * impulse;

                  if (dRadial > paddleRadius * 0.58 && ball.position.y < -sphereRadius * 0.22) {
                    const scoopLoft = isShuffling ? 26.0 : 12.0;
                    velocity.y += scoopLoft;
                    velocity.x -= cosT * (isShuffling ? 6.0 : 2.5);
                    velocity.z += (Math.random() - 0.5) * (isShuffling ? 18.0 : 8.0);
                  }

                  ball.rotation.x += (Math.random() - 0.5) * 3.0;
                  ball.rotation.y += (Math.random() - 0.5) * 3.0;
                  ball.rotation.z -= spinSpeed * 5.0;
                }
              }
            } else {
              const collisionThreshold = ballState.radius + 0.12;
              if (dPerp > -0.45 && dPerp < collisionThreshold) {
                if (dPerp < ballState.radius * 0.85) {
                  const pushOut = ballState.radius * 0.85 - dPerp;
                  ball.position.x += nx * pushOut;
                  ball.position.y += ny * pushOut;
                }

                const impactDot = -(velocity.x * nx + velocity.y * ny);
                if (impactDot > 0) {
                  velocity.x += nx * impactDot;
                  velocity.y += ny * impactDot;
                }
              }
            }
          }
        }
      }

      if (ball.position.y < -sphereRadius * 0.45) {
        velocity.z += (paddleCenterZ - ball.position.z) * (isRoundActive ? 10.0 : 16.0) * deltaSeconds;
      }

      const dragFactor = isRoundActive ? 0.990 : 0.88;
      const damp = Math.pow(dragFactor, deltaSeconds * 60);
      velocity.x *= damp;
      velocity.y *= damp;
      velocity.z *= damp;

      const maxSpeed = isShuffling ? 52.0 : 28.0;
      if (velocity.lengthSq() > maxSpeed * maxSpeed) {
        velocity.setLength(maxSpeed);
      }

      ball.position.addScaledVector(velocity, deltaSeconds);

      if (isRoundActive) {
        ball.rotation.x += velocity.z * deltaSeconds * 1.2;
        ball.rotation.z -= velocity.x * deltaSeconds * 1.2;
        ball.rotation.y += (velocity.x + velocity.z) * deltaSeconds * 0.3;
      }

      const maxAllowedDistance = sphereRadius - ballState.radius;
      const distSq = ball.position.lengthSq();
      if (distSq > maxAllowedDistance * maxAllowedDistance && distSq > 0.0001) {
        const dist = Math.sqrt(distSq);
        const nx = ball.position.x / dist;
        const ny = ball.position.y / dist;
        const nz = ball.position.z / dist;
        ball.position.set(nx * maxAllowedDistance, ny * maxAllowedDistance, nz * maxAllowedDistance);

        const dot = velocity.x * nx + velocity.y * ny + velocity.z * nz;
        if (dot > 0) {
          const wallBounce = isShuffling ? 0.8 : (isPicking ? 0.5 : 0.0);
          const factor = (1 + wallBounce) * dot;
          velocity.x -= nx * factor;
          velocity.y -= ny * factor;
          velocity.z -= nz * factor;
          if (isRoundActive) {
            velocity.x += (Math.random() - 0.5) * 1.5;
            velocity.z += (Math.random() - 0.5) * 1.5;
          }
        }
      }

      const frontWallZ = frontWallBaseZ - ballState.radius;
      const backWallZ = backWallBaseZ + ballState.radius;
      if (ball.position.z > frontWallZ) {
        ball.position.z = frontWallZ;
        if (velocity.z > 0) {
          velocity.z *= -(isShuffling ? 0.75 : (isPicking ? 0.45 : 0.0));
        }
      } else if (ball.position.z < backWallZ) {
        ball.position.z = backWallZ;
        if (velocity.z < 0) {
          velocity.z *= -(isShuffling ? 0.75 : (isPicking ? 0.45 : 0.0));
        }
      }
    }

    const solverPasses = isRoundActive ? 1 : 3;
    for (let pass = 0; pass < solverPasses; pass++) {
      for (let i = 0; i < ballStates.length; i++) {
        const stateI = ballStates[i];
        if (stateI.isDropping && (stateI.dropDelay ?? 0) > 0) {
          continue;
        }
        const bi = stateI.mesh.position;

        for (let j = i + 1; j < ballStates.length; j++) {
          const stateJ = ballStates[j];
          if (stateJ.isDropping && (stateJ.dropDelay ?? 0) > 0) {
            continue;
          }
          if (!isRoundActive && stateI.isSleeping && stateJ.isSleeping) {
            continue;
          }

          const bj = stateJ.mesh.position;
          const dx = bj.x - bi.x;
          const dy = bj.y - bi.y;
          const dz = bj.z - bi.z;
          const distSq = dx * dx + dy * dy + dz * dz;
          const minDist = stateI.radius + stateJ.radius;

          if (distSq < minDist * minDist && distSq > 0.0001) {
            const dist = Math.sqrt(distSq);
            const nx = dx / dist;
            const ny = dy / dist;
            const nz = dz / dist;
            const overlap = minDist - dist;

            const relVx = stateI.velocity.x - stateJ.velocity.x;
            const relVy = stateI.velocity.y - stateJ.velocity.y;
            const relVz = stateI.velocity.z - stateJ.velocity.z;
            const normalVel = relVx * nx + relVy * ny + relVz * nz;

            if (!isRoundActive) {
              if (stateI.isSleeping && normalVel > 2.5) {
                stateI.isSleeping = false;
                stateI.sleepFrames = 0;
              }
              if (stateJ.isSleeping && normalVel > 2.5) {
                stateJ.isSleeping = false;
                stateJ.sleepFrames = 0;
              }

              if (stateI.isSleeping && !stateJ.isSleeping) {
                bj.x += nx * overlap;
                bj.y += ny * overlap;
                bj.z += nz * overlap;
              } else if (stateJ.isSleeping && !stateI.isSleeping) {
                bi.x -= nx * overlap;
                bi.y -= ny * overlap;
                bi.z -= nz * overlap;
              } else {
                const halfOverlap = overlap * 0.5;
                bi.x -= nx * halfOverlap;
                bi.y -= ny * halfOverlap;
                bi.z -= nz * halfOverlap;
                bj.x += nx * halfOverlap;
                bj.y += ny * halfOverlap;
                bj.z += nz * halfOverlap;
              }
            } else {
              const halfOverlap = overlap * 0.5;
              bi.x -= nx * halfOverlap;
              bi.y -= ny * halfOverlap;
              bi.z -= nz * halfOverlap;
              bj.x += nx * halfOverlap;
              bj.y += ny * halfOverlap;
              bj.z += nz * halfOverlap;
            }

            if (normalVel > 0 && pass === 0) {
              const restitution = isShuffling ? 0.88 : (isPicking ? 0.6 : 0.0);
              const impulse = normalVel * (isRoundActive ? restitution : 0.5);

              if (!isRoundActive && stateI.isSleeping && !stateJ.isSleeping) {
                stateJ.velocity.x += nx * normalVel;
                stateJ.velocity.y += ny * normalVel;
                stateJ.velocity.z += nz * normalVel;
              } else if (!isRoundActive && stateJ.isSleeping && !stateI.isSleeping) {
                stateI.velocity.x -= nx * normalVel;
                stateI.velocity.y -= ny * normalVel;
                stateI.velocity.z -= nz * normalVel;
              } else {
                stateI.velocity.x -= nx * impulse;
                stateI.velocity.y -= ny * impulse;
                stateI.velocity.z -= nz * impulse;

                stateJ.velocity.x += nx * impulse;
                stateJ.velocity.y += ny * impulse;
                stateJ.velocity.z += nz * impulse;
              }
            }
          }
        }
      }

      if (!isRoundActive) {
        for (let i = 0; i < ballStates.length; i++) {
          const ballState = ballStates[i];
          if (ballState.isSleeping) {
            continue;
          }
          const ball = ballState.mesh;
          const maxAllowedDistance = sphereRadius - ballState.radius;
          const distSq = ball.position.lengthSq();
          if (distSq > maxAllowedDistance * maxAllowedDistance && distSq > 0.0001) {
            const scaleBack = maxAllowedDistance / Math.sqrt(distSq);
            ball.position.multiplyScalar(scaleBack);
          }

          const frontWallZ = frontWallBaseZ - ballState.radius;
          const backWallZ = backWallBaseZ + ballState.radius;
          if (ball.position.z > frontWallZ) {
            ball.position.z = frontWallZ;
          } else if (ball.position.z < backWallZ) {
            ball.position.z = backWallZ;
          }
        }
      }
    }

    if (!isRoundActive) {
      for (let i = 0; i < ballStates.length; i++) {
        const ballState = ballStates[i];
        if (ballState.isSleeping) {
          continue;
        }
        const ball = ballState.mesh;
        const dx = ball.position.x - (ballState.startX ?? ball.position.x);
        const dy = ball.position.y - (ballState.startY ?? ball.position.y);
        const dz = ball.position.z - (ballState.startZ ?? ball.position.z);

        ball.rotation.x += dz * 0.8;
        ball.rotation.z -= dx * 0.8;

        const movedSq = dx * dx + dy * dy + dz * dz;
        if (movedSq < 0.00004 && ballState.velocity.lengthSq() < 12.0) {
          ballState.sleepFrames = (ballState.sleepFrames ?? 0) + 1;
          if (ballState.sleepFrames >= 8) {
            ballState.isSleeping = true;
            ballState.velocity.set(0, 0, 0);
          }
        } else {
          ballState.sleepFrames = 0;
        }
      }
    }
  }

  private animate(): void {
    this.animFrameId = requestAnimationFrame(() => this.animate());
    const now = performance.now();
    const deltaSeconds = this.lastAgitationFrame === 0
      ? 1 / 60
      : Math.min((now - this.lastAgitationFrame) / 1000, 1 / 30);
    this.lastAgitationFrame = now;

    const alphaSpeed = this.stepRigMechanics(
      this.state(),
      this.drumGroup,
      this.mechanismGroup,
      this,
      deltaSeconds,
    );
    this.stepRigBallPhysics(
      this.state(),
      this.ballGroup,
      this.mechanismGroup,
      this.agitationBallStates,
      alphaSpeed,
      deltaSeconds,
    );

    if (this.secondaryRig) {
      const secSpeed = this.stepRigMechanics(
        this.secondaryState(),
        this.secondaryRig.drumGroup,
        this.secondaryRig.mechanismGroup,
        this.secondaryRig,
        deltaSeconds,
      );
      this.stepRigBallPhysics(
        this.secondaryState(),
        this.secondaryRig.ballGroup,
        this.secondaryRig.mechanismGroup,
        this.secondaryRig.agitationBallStates,
        secSpeed,
        deltaSeconds,
      );
    }

    if (this.tertiaryRig) {
      const terSpeed = this.stepRigMechanics(
        this.tertiaryState(),
        this.tertiaryRig.drumGroup,
        this.tertiaryRig.mechanismGroup,
        this.tertiaryRig,
        deltaSeconds,
      );
      this.stepRigBallPhysics(
        this.tertiaryState(),
        this.tertiaryRig.ballGroup,
        this.tertiaryRig.mechanismGroup,
        this.tertiaryRig.agitationBallStates,
        terSpeed,
        deltaSeconds,
      );
    }

    if (this.quaternaryRig) {
      const quatSpeed = this.stepRigMechanics(
        this.quaternaryState(),
        this.quaternaryRig.drumGroup,
        this.quaternaryRig.mechanismGroup,
        this.quaternaryRig,
        deltaSeconds,
      );
      this.stepRigBallPhysics(
        this.quaternaryState(),
        this.quaternaryRig.ballGroup,
        this.quaternaryRig.mechanismGroup,
        this.quaternaryRig.agitationBallStates,
        quatSpeed,
        deltaSeconds,
      );
    }

    for (let index = 0; index < this.ballEffects.length; index++) {
      const anim = this.ballEffects[index];
      const elapsed = (now - anim.startAt) / 1000;
      const progress = Math.min(elapsed / anim.duration, 1);

      if (!anim.hasSettled) {
        if (anim.door && anim.doorClosedRotation && anim.doorOpenRotation) {
          let doorProgress = 0;
          if (progress < 0.45) {
            const u = progress / 0.45;
            doorProgress = u < 0.5
              ? 4 * u * u * u
              : 1 - Math.pow(-2 * u + 2, 3) / 2;
          } else if (progress < 0.62) {
            doorProgress = 1;
          } else if (progress < 0.98) {
            const u = (progress - 0.62) / 0.36;
            const ease = u < 0.5
              ? 4 * u * u * u
              : 1 - Math.pow(-2 * u + 2, 3) / 2;
            doorProgress = 1 - ease;
          } else {
            doorProgress = 0;
          }
          anim.door.quaternion.slerpQuaternions(
            anim.doorClosedRotation,
            anim.doorOpenRotation,
            doorProgress,
          );
        }

        const ballProgress = THREE.MathUtils.clamp((progress - 0.14) / 0.86, 0, 1);
        const easedT = ballProgress < 0.5
          ? 2 * ballProgress * ballProgress
          : 1 - Math.pow(-2 * ballProgress + 2, 2) / 2;

        const currentPos = anim.curve.getPointAt(easedT);
        anim.mesh.position.copy(currentPos);

        if (ballProgress < 0.65) {
          const rollSpeed = (1 - ballProgress * 0.4) * 0.45;
          anim.mesh.rotation.z += rollSpeed;
          anim.mesh.rotation.y += rollSpeed * 0.12;
          anim.mesh.rotation.x = -0.22 * ballProgress;
        } else {
          if (anim.startRotZ === undefined || anim.targetRotZ === undefined) {
            anim.startRotZ = anim.mesh.rotation.z;
            anim.startRotY = anim.mesh.rotation.y;
            anim.startRotX = anim.mesh.rotation.x;

            const currentZ = anim.mesh.rotation.z;
            let targetZ = Math.round(currentZ / (Math.PI * 2)) * (Math.PI * 2);
            anim.targetRotZ = targetZ;
          }

          const blend = (ballProgress - 0.65) / 0.35;
          const smoothBlend = blend * blend * (3 - 2 * blend);

          const startZ = anim.startRotZ ?? 0;
          const targetZ = anim.targetRotZ ?? 0;
          const startY = anim.startRotY ?? 0;
          const startX = anim.startRotX ?? 0;

          anim.mesh.rotation.z = THREE.MathUtils.lerp(startZ, targetZ, smoothBlend);
          anim.mesh.rotation.y = THREE.MathUtils.lerp(startY, -Math.PI / 2, smoothBlend);
          anim.mesh.rotation.x = THREE.MathUtils.lerp(startX, -0.15, smoothBlend);
        }

        if (progress >= 1) {
          anim.hasSettled = true;
          if (anim.door && anim.doorClosedRotation) {
            anim.door.quaternion.copy(anim.doorClosedRotation);
          }
          anim.mesh.position.copy(anim.targetSlotPos);
          anim.mesh.rotation.set(-0.15, -Math.PI / 2, anim.targetRotZ || 0);
          anim.onSettled();
        }
      }
    }

    if (this.applyIntroCameraPosition(now)) {
      this.updateFocusedCameraViewOffset();
      if (this.renderer && this.scene && this.camera) {
        this.renderer.render(this.scene, this.camera);
      }
      return;
    }

    let targetCamPos: THREE.Vector3;
    let targetCamLook: THREE.Vector3;
    let targetFov = this.overviewFov;

    if (this.activeExtractingRoot) {
      const root = this.activeExtractingRoot;
      const scale = Math.max(root.scale.x, 0.01);
      const posX = root.position.x;
      const posY = root.position.y;
      const posZ = root.position.z;
      const isSingleBiombo = !this.secondaryRig && !this.tertiaryRig && !this.quaternaryRig;
      const isDualBiombo = !!this.secondaryRig && !this.tertiaryRig && !this.quaternaryRig;
      const pivotAnchor = root.getObjectByName('sphere-rotation-pivot');
      const focusPosition = pivotAnchor
        ? pivotAnchor.getWorldPosition(new THREE.Vector3())
        : new THREE.Vector3(posX, posY, posZ);
      const sightDir = this.baseCameraPosition.clone().sub(focusPosition);
      const baseDistanceToFocus = sightDir.length();
      if (baseDistanceToFocus < 0.0001) {
        sightDir.set(0, 0, 1);
      } else {
        sightDir.divideScalar(baseDistanceToFocus);
      }
      const baseTanHalfFov = Math.tan(THREE.MathUtils.degToRad(this.overviewFov * 0.5));
      const desiredFov = this.cameraSequence === 'draw'
        ? 34
        : (isSingleBiombo ? 42 : 36);
      const baseFocusDistance = (this.cameraSequence === 'draw' ? 32 : 52) * scale;
      let focusDistance = baseFocusDistance * (baseTanHalfFov / Math.tan(THREE.MathUtils.degToRad(desiredFov * 0.5)));
      targetFov = desiredFov;
      if (baseDistanceToFocus > 0.01 && focusDistance > baseDistanceToFocus * 0.92) {
        focusDistance = baseDistanceToFocus * 0.92;
        const clampedTanHalfFov = baseTanHalfFov * (baseFocusDistance / focusDistance);
        targetFov = THREE.MathUtils.clamp(
          THREE.MathUtils.radToDeg(2 * Math.atan(clampedTanHalfFov)),
          28,
          this.overviewFov,
        );
      }
      targetCamPos = focusPosition.clone().addScaledVector(sightDir, focusDistance);
      targetCamLook = (this.cameraSequence === 'draw' && !isDualBiombo)
        ? new THREE.Vector3(posX, posY, posZ + 2.5 * scale)
        : focusPosition;
    } else {
      targetCamPos = this.baseCameraPosition;
      targetCamLook = this.baseCameraTarget;
    }

    const camSmooth = 1 - Math.exp(-deltaSeconds * 3.2);
    if (Math.abs(this.camera.fov - targetFov) > 0.01) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, camSmooth);
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.lerp(targetCamPos, camSmooth);
    this.currentCameraTarget.lerp(targetCamLook, camSmooth);
    this.camera.lookAt(this.currentCameraTarget);
    this.updateFocusedCameraViewOffset();

    if (this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  private updateFocusedCameraViewOffset(): void {
    const width = this.renderer.domElement.clientWidth;
    const height = this.renderer.domElement.clientHeight;
    const offsetX = 0;

    if (
      this.cameraViewOffsetX === offsetX
      && this.cameraViewOffsetWidth === width
      && this.cameraViewOffsetHeight === height
    ) {
      return;
    }

    this.cameraViewOffsetX = offsetX;
    this.cameraViewOffsetWidth = width;
    this.cameraViewOffsetHeight = height;

    this.camera.clearViewOffset();
  }

  public canStartRound(): boolean {
    const states = [
      this.state(),
      ...(this.secondaryRig ? [this.secondaryState()] : []),
      ...(this.tertiaryRig ? [this.tertiaryState()] : []),
      ...(this.quaternaryRig ? [this.quaternaryState()] : []),
    ];
    return states.every((state) => state === 'IDLE' || state === 'FINISHED');
  }

  public isRoundFinished(): boolean {
    return this.state() === 'FINISHED'
      && (!this.secondaryRig || this.secondaryState() === 'FINISHED')
      && (!this.tertiaryRig || this.tertiaryState() === 'FINISHED')
      && (!this.quaternaryRig || this.quaternaryState() === 'FINISHED');
  }

  private getRigBallStates(machineRoot: THREE.Group): AgitationBallState[] {
    if (machineRoot === this.machineRoot) return this.agitationBallStates;
    if (this.secondaryRig && machineRoot === this.secondaryRig.root) return this.secondaryRig.agitationBallStates;
    if (this.tertiaryRig && machineRoot === this.tertiaryRig.root) return this.tertiaryRig.agitationBallStates;
    if (this.quaternaryRig && machineRoot === this.quaternaryRig.root) return this.quaternaryRig.agitationBallStates;
    return this.agitationBallStates;
  }

  public play(): void {
    if (!this.config || !this.isReady() || !this.canStartRound()) {
      return;
    }

    this.isIntroActive = false;
    const shouldDropBalls = !this.hasPlayedGame;
    this.clearTimers();
    this.clearSecondaryTimers();
    this.clearTertiaryTimers();
    this.clearQuaternaryTimers();
    this.clearBallEffects(undefined, shouldDropBalls);
    this.hasPlayedGame = true;
    this.extractedBalls.set([]);
    this.secondaryExtractedBalls.set([]);
    this.tertiaryExtractedBalls.set([]);
    this.quaternaryExtractedBalls.set([]);

    interface BiomboStep {
      config: BiomboConfig;
      setState: (s: BiomboState) => void;
      getExtracted: () => number[];
      setExtracted: (b: number[]) => void;
      root: THREE.Group;
      agitationBalls: THREE.Mesh[];
      timers: number[];
    }

    const steps: BiomboStep[] = [
      {
        config: this.config,
        setState: (s) => this.state.set(s),
        getExtracted: () => this.extractedBalls(),
        setExtracted: (b) => this.extractedBalls.set(b),
        root: this.machineRoot,
        agitationBalls: this.agitationBalls,
        timers: this.drawTimers,
      },
    ];

    if (this.secondaryRig) {
      steps.push({
        config: this.secondaryRig.config,
        setState: (s) => this.secondaryState.set(s),
        getExtracted: () => this.secondaryExtractedBalls(),
        setExtracted: (b) => this.secondaryExtractedBalls.set(b),
        root: this.secondaryRig.root,
        agitationBalls: this.secondaryRig.agitationBalls,
        timers: this.secondaryDrawTimers,
      });
    }

    if (this.tertiaryRig) {
      steps.push({
        config: this.tertiaryRig.config,
        setState: (s) => this.tertiaryState.set(s),
        getExtracted: () => this.tertiaryExtractedBalls(),
        setExtracted: (b) => this.tertiaryExtractedBalls.set(b),
        root: this.tertiaryRig.root,
        agitationBalls: this.tertiaryRig.agitationBalls,
        timers: this.tertiaryDrawTimers,
      });
    }

    if (this.quaternaryRig) {
      steps.push({
        config: this.quaternaryRig.config,
        setState: (s) => this.quaternaryState.set(s),
        getExtracted: () => this.quaternaryExtractedBalls(),
        setExtracted: (b) => this.quaternaryExtractedBalls.set(b),
        root: this.quaternaryRig.root,
        agitationBalls: this.quaternaryRig.agitationBalls,
        timers: this.quaternaryDrawTimers,
      });
    }

    const executeStep = (stepIndex: number) => {
      if (stepIndex >= steps.length) {
        this.activeExtractingRoot = null;
        this.cameraSequence = 'overview';
        return;
      }

      const currentStep = steps[stepIndex];
      this.activeExtractingRoot = currentStep.root;
      this.cameraSequence = 'shuffle';
      currentStep.setState('SHUFFLING');

      this.startRound(
        currentStep.config,
        (s) => {
          currentStep.setState(s);
          if (s === 'PICKING') {
            this.activeExtractingRoot = currentStep.root;
            this.cameraSequence = 'draw';
          }
        },
        currentStep.getExtracted,
        currentStep.setExtracted,
        currentStep.root,
        currentStep.agitationBalls,
        currentStep.timers,
        shouldDropBalls,
        () => {
          const pauseTimer = window.setTimeout(() => {
            this.activeExtractingRoot = null;
            this.cameraSequence = 'overview';
            executeStep(stepIndex + 1);
          }, 900);
          currentStep.timers.push(pauseTimer);
        },
      );
    };

    executeStep(0);
  }

  private startRound(
    config: BiomboConfig,
    setState: (state: BiomboState) => void,
    getExtractedBalls: () => number[],
    setExtractedBalls: (balls: number[]) => void,
    machineRoot: THREE.Group,
    agitationBalls: THREE.Mesh[],
    timers: number[],
    shouldDropBalls: boolean,
    onFinished?: () => void,
  ): void {
    const drawSequence = generateBiomboResults(config);

    const rigStates = this.getRigBallStates(machineRoot);
    if (shouldDropBalls) {
      this.triggerBallDrop(rigStates);
    }

    const shuffleTimer = window.setTimeout(() => {
      setState('PICKING');

      drawSequence.forEach((ballNumber, index) => {
        const timer = window.setTimeout(() => {
          this.spawnBallExitThroughBottom(
            ballNumber,
            index,
            config,
            machineRoot,
            agitationBalls,
            () => {
              this.ngZone.run(() => {
                const current = [...getExtractedBalls()];
                current.push(ballNumber);
                setExtractedBalls(current);
              });
            },
          );

          if (index === drawSequence.length - 1) {
            const finishTimer = window.setTimeout(() => {
              setState('FINISHED');
              onFinished?.();
            }, 2200);
            timers.push(finishTimer);
          }
        }, index * 2400);

        timers.push(timer);
      });
    }, this.shuffleDurationMs);

    timers.push(shuffleTimer);
  }

  private spawnBallExitThroughBottom(
    ballNumber: number,
    index: number,
    config: BiomboConfig,
    machineRoot: THREE.Group,
    agitationBalls: THREE.Mesh[],
    onSettled: () => void,
  ): void {
    const ballRadius = 0.92;
    const mesh = this.createNumberedBallMesh(ballNumber, config, ballRadius);
    mesh.userData['isDrawnBall'] = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.renderOrder = 50;

    machineRoot.updateWorldMatrix(true, true);

    const table = machineRoot.getObjectByName('biombo-table-asset');
    const tableAnchor = table?.getObjectByName('Circle005')
      || table?.getObjectByName('Circle005_1')
      || table?.getObjectByName('Back Panel');

    let tableOffsetX = 0;
    let tableOffsetY = 0;
    if (tableAnchor) {
      const anchorCenter = machineRoot.worldToLocal(
        new THREE.Box3().setFromObject(tableAnchor).getCenter(new THREE.Vector3()),
      );
      if (Number.isFinite(anchorCenter.x) && Number.isFinite(anchorCenter.y)) {
        tableOffsetX = anchorCenter.x;
        tableOffsetY = anchorCenter.y;
      }
    }

    let targetZ = 3.8;
    let targetY = -7.6 + tableOffsetY;
    let targetFirstX = -7.4 + tableOffsetX;

    const containerObj = machineRoot.getObjectByName('Container_2') || machineRoot.getObjectByName('Container_1');
    const baseObj = machineRoot.getObjectByName('Base');

    if (containerObj) {
      const cBox = new THREE.Box3().setFromObject(containerObj);
      const cMax = machineRoot.worldToLocal(cBox.max.clone());
      const cMin = machineRoot.worldToLocal(cBox.min.clone());
      const cCenter = machineRoot.worldToLocal(cBox.getCenter(new THREE.Vector3()));

      if (Number.isFinite(cMax.y) && Number.isFinite(cMin.y)) {
        targetY = cMax.y + ballRadius * 0.25;
        targetZ = Math.max(cCenter.z + 0.45, cMax.z - 0.4);
        targetFirstX = Math.min(-6.6 + tableOffsetX, cMin.x + 1.35);
      }
    } else if (baseObj) {
      const bBox = new THREE.Box3().setFromObject(baseObj);
      const bMax = machineRoot.worldToLocal(bBox.max.clone());
      if (Number.isFinite(bMax.y)) {
        targetY = bMax.y + ballRadius + 0.2;
        targetZ = 3.6;
      }
    }

    const ballSpacing = 2.05;
    const targetSlotX = targetFirstX + (index * ballSpacing);
    const targetSlotY = targetY - 0.65;
    const targetSlotZ = targetZ;
    const targetSlotPos = new THREE.Vector3(targetSlotX, targetSlotY, targetSlotZ);

    const collectorObj = machineRoot.getObjectByName('Collector');
    const switchObj = machineRoot.getObjectByName('Switch');

    let colCenter = new THREE.Vector3(tableOffsetX, -8.8 + tableOffsetY, 1.2);
    let colMin = new THREE.Vector3(tableOffsetX - 0.8, -9.4 + tableOffsetY, 0.4);
    let colMax = new THREE.Vector3(tableOffsetX + 0.8, -8.2 + tableOffsetY, 2.0);
    if (collectorObj) {
      const colBox = new THREE.Box3().setFromObject(collectorObj);
      colMin = machineRoot.worldToLocal(colBox.min.clone());
      colMax = machineRoot.worldToLocal(colBox.max.clone());
      colCenter = machineRoot.worldToLocal(colBox.getCenter(new THREE.Vector3()));
    }

    let swMaxY = targetSlotY - ballRadius * 0.6;
    let swCenterZ = Math.max(2.2, targetSlotZ - 0.8);
    if (switchObj) {
      const swBox = new THREE.Box3().setFromObject(switchObj);
      const swMax = machineRoot.worldToLocal(swBox.max.clone());
      const swCenter = machineRoot.worldToLocal(swBox.getCenter(new THREE.Vector3()));
      if (Number.isFinite(swMax.y) && Number.isFinite(swCenter.z)) {
        swMaxY = swMax.y;
        swCenterZ = swCenter.z;
      }
    }

    const chuteFloorBallY = switchObj
      ? swMaxY + ballRadius * 0.85
      : targetSlotY + 0.25;
    const portalBallY = collectorObj
      ? Math.max(chuteFloorBallY + 0.15, Math.min(colMin.y - ballRadius * 0.2, colCenter.y - ballRadius * 0.35))
      : -9.2 + tableOffsetY;

    const entryX = colCenter.x - 0.8;
    const pStart = new THREE.Vector3(
      colCenter.x,
      portalBallY,
      collectorObj ? (colMin.z + colCenter.z) * 0.5 : 0.4,
    );
    const pCollector = new THREE.Vector3(
      colCenter.x - 0.08,
      chuteFloorBallY + 0.1,
      collectorObj ? (colMax.z + swCenterZ) * 0.5 : Math.max(2.2, targetSlotZ - 0.8),
    );
    const pEntry = new THREE.Vector3(entryX, targetSlotY + 0.25, targetSlotZ);
    const pMid = new THREE.Vector3((targetSlotX + entryX) * 0.5, targetSlotY + 0.12, targetSlotZ);

    const curve = new THREE.CatmullRomCurve3([
      pStart,
      pCollector,
      pEntry,
      pMid,
      targetSlotPos,
    ]);

    mesh.position.copy(pStart);
    machineRoot.add(mesh);
    const door = machineRoot.getObjectByName('Collector');
    const doorState = door ? this.getCollectorDoorState(door) : undefined;
    const doorClosedRotation = doorState?.closedRotation;
    const doorOpenRotation = doorState?.openRotation;

    if (agitationBalls[index]) {
      agitationBalls[index].visible = false;
    }

    this.ballEffects.push({
      mesh,
      door,
      doorClosedRotation,
      doorOpenRotation,
      startAt: performance.now(),
      duration: 1.95,
      curve,
      targetSlotPos,
      railInclineAngleZ: -0.05,
      ballNumber,
      hasSettled: false,
      onSettled,
    });
  }

  private getMultiplierValue(value: number): number {
    const multipliers = [2, 3, 4, 5, 10, 15, 20, 25, 50, 100];
    return multipliers[value % multipliers.length] ?? 2;
  }

  private createBallNumberTexture(value: number, config: BiomboConfig): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 1024;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      return new THREE.CanvasTexture(canvas);
    }

    const isYellow = config.ballType === 'yellow';
    const baseColor = isYellow ? '#ffd200' : this.agitationPalette[value % this.agitationPalette.length];

    ctx.fillStyle = typeof baseColor === 'number' ? `#${baseColor.toString(16).padStart(6, '0')}` : baseColor;
    ctx.fillRect(0, 0, 1024, 1024);

    const bandShade = ctx.createRadialGradient(512, 512, 320, 512, 512, 720);
    bandShade.addColorStop(0, 'rgba(255, 255, 255, 0.12)');
    bandShade.addColorStop(0.55, 'rgba(0, 0, 0, 0.0)');
    bandShade.addColorStop(1, 'rgba(0, 0, 0, 0.20)');
    ctx.fillStyle = bandShade;
    ctx.fillRect(0, 0, 1024, 1024);

    ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
    ctx.beginPath();
    ctx.arc(512, 512, 334, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(512, 512, 320, 0, Math.PI * 2);
    ctx.fill();

    const innerFaceShade = ctx.createRadialGradient(512, 512, 240, 512, 512, 320);
    innerFaceShade.addColorStop(0, 'rgba(0, 0, 0, 0)');
    innerFaceShade.addColorStop(1, 'rgba(0, 0, 0, 0.06)');
    ctx.fillStyle = innerFaceShade;
    ctx.beginPath();
    ctx.arc(512, 512, 320, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#0a0c10';
    const isMultiplier = config.displayKind === 'multiplier';
    const label = isMultiplier ? `x${this.getMultiplierValue(value)}` : String(value);
    ctx.font = label.length > 4 ? 'bold 220px "Helvetica Neue", Arial, sans-serif' : 'bold 360px "Helvetica Neue", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 512, 535);

    if (value === 6 || value === 9 || value === 66 || value === 99 || value === 69 || value === 96) {
      ctx.fillRect(390, 735, 244, 32);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 16;
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    return texture;
  }

  public resize(width: number, height: number): void {
    if (this.renderer && this.camera && height > 0) {
      this.camera.aspect = width / height;
      this.updateSceneLayout(width, height);
      this.renderer.setSize(width, height);
    }
  }

  public destroy(): void {
    this.clearTimers();
    this.clearSecondaryTimers();
    this.clearTertiaryTimers();
    this.clearQuaternaryTimers();
    this.clearBallEffects();
    if (this.animFrameId) cancelAnimationFrame(this.animFrameId);
    if (this.backdropRoot) {
      this.scene?.remove(this.backdropRoot);
      this.backdropRoot.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) {
          return;
        }
        object.geometry.dispose();
        if (Array.isArray(object.material)) {
          object.material.forEach((material) => material.dispose());
        } else if (object.material) {
          object.material.dispose();
        }
      });
      this.backdropRoot = undefined;
    }
    if (this.stagePodium) {
      this.scene?.remove(this.stagePodium);
      this.stagePodium.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          if (Array.isArray(object.material)) {
            object.material.forEach((m) => m.dispose());
          } else if (object.material) {
            object.material.dispose();
          }
        }
      });
      this.stagePodium = undefined;
    }
    this.satinRoughnessMap?.dispose();
    this.satinRoughnessMap = undefined;
    this.satinBumpMap?.dispose();
    this.satinBumpMap = undefined;
    this.brushedMetalMap?.dispose();
    this.brushedMetalMap = undefined;
    this.wallAlbedoMap?.dispose();
    this.wallAlbedoMap = undefined;
    this.wallRoughnessMap?.dispose();
    this.wallRoughnessMap = undefined;
    this.wallBumpMap?.dispose();
    this.wallBumpMap = undefined;
    this.environmentRenderTarget?.dispose();
    this.environmentRenderTarget = undefined;
    this.environmentTexture = undefined;
    this.renderer?.dispose();
    this.backgroundTexture?.dispose();
    this.backgroundTexture = undefined;
  }

  private clearTimers(): void {
    this.drawTimers.forEach((timer) => window.clearTimeout(timer));
    this.drawTimers = [];
  }

  private clearSecondaryTimers(): void {
    this.secondaryDrawTimers.forEach((timer) => window.clearTimeout(timer));
    this.secondaryDrawTimers = [];
    if (this.secondaryRig) {
      this.secondaryRig.drawTimers = this.secondaryDrawTimers;
    }
  }

  private clearTertiaryTimers(): void {
    this.tertiaryDrawTimers.forEach((timer) => window.clearTimeout(timer));
    this.tertiaryDrawTimers = [];
    if (this.tertiaryRig) {
      this.tertiaryRig.drawTimers = this.tertiaryDrawTimers;
    }
  }

  private clearQuaternaryTimers(): void {
    this.quaternaryDrawTimers.forEach((timer) => window.clearTimeout(timer));
    this.quaternaryDrawTimers = [];
    if (this.quaternaryRig) {
      this.quaternaryRig.drawTimers = this.quaternaryDrawTimers;
    }
  }

  private clearBallEffects(machineRoot?: THREE.Group, stageBalls = true): void {
    const remainingEffects: BallExitAnimation[] = [];
    for (const animation of this.ballEffects) {
      if (machineRoot && animation.mesh.parent !== machineRoot) {
        remainingEffects.push(animation);
        continue;
      }
      if (animation.door && animation.doorClosedRotation) {
        animation.door.quaternion.copy(animation.doorClosedRotation);
      }
      animation.mesh.parent?.remove(animation.mesh);
      animation.mesh.geometry?.dispose();
      if (Array.isArray(animation.mesh.material)) {
        animation.mesh.material.forEach((mat) => mat.dispose());
      } else {
        animation.mesh.material?.dispose();
      }
    }
    this.ballEffects = remainingEffects;

    if (stageBalls) {
      this.stageBallsInChutes(this.machineRoot, this.agitationBalls, this.agitationBallStates, this.ballGroup);
      if (this.secondaryRig) {
        this.stageBallsInChutes(
          this.secondaryRig.root,
          this.secondaryRig.agitationBalls,
          this.secondaryRig.agitationBallStates,
          this.secondaryRig.ballGroup,
        );
      }
      if (this.tertiaryRig) {
        this.stageBallsInChutes(
          this.tertiaryRig.root,
          this.tertiaryRig.agitationBalls,
          this.tertiaryRig.agitationBallStates,
          this.tertiaryRig.ballGroup,
        );
      }
      if (this.quaternaryRig) {
        this.stageBallsInChutes(
          this.quaternaryRig.root,
          this.quaternaryRig.agitationBalls,
          this.quaternaryRig.agitationBallStates,
          this.quaternaryRig.ballGroup,
        );
      }
    }
  }

  private onZoom(event: { scale: number }): void {
    const zoomFactor = event.scale;
    const currentFov = this.camera.fov;
    const newFov = Math.max(45, Math.min(90, currentFov * zoomFactor * 1.2));
    this.camera.fov = newFov;
    this.camera.updateProjectionMatrix();
  }
}
