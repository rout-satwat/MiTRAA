/*
 * MiTRAA 3D penguin mascot (Three.js + GLTFLoader + rigid-limb shader rigging).
 * Features:
 *   - Plush fur bumpMap + per-region roughnessMap (glossy sparkling eyes, smooth beak, velvety fur)
 *   - Studio softbox PMREM lighting + rosy-lavender rim light
 *   - Rigid shoulder-hinged flippers (zero rubbery flopping)
 *   - Critically-damped springs (ζ ≈ 1.0) & smooth state blend-in for silky motion
 *   - Choreographed tap animation: full 360° spin -> excited jump + big smile + sparkles
 *   - Cheerful small jump + warm smile when speaking
 *
 * States: idle, waving, thinking, happy, curious, speaking
 */
import * as THREE from './vendor/three.module.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';

const C = {
  body:   0x4A3FC2,
  mid:    0x6E65DE,
  pale:   0xECE9FC,
  coral:  0xEE864D,
};

const lerp = (a, b, t) => a + (b - a) * t;
const ease = (k, dt) => 1 - Math.exp(-k * dt);
const smoothWave = (x) => 0.5 - 0.5 * Math.cos(x);
const smooth01 = (x) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};

export class Mascot {
  constructor(container) {
    this.container = container;
    this.state = 'idle';
    this.stateTime = 0;
    this.pointer = new THREE.Vector2(0, 0);
    this.smoothPtr = new THREE.Vector2(0, 0);
    this._last = performance.now();
    this.elapsed = 0;
    this.listeners = [];
    this.mixer = null;
    this.speechAmp = 0;
    this.pulseAmp = 0;

    // Interactive drag-spin & choreographed tap animation (spin -> jump + excited smile)
    this.drag = { active: false, startX: 0, angle: 0, moved: false };
    this.tapAnim = { active: false, t: 0, spinDur: 0.60, duration: 1.48 };

    // Shared GPU animation uniforms (normalized space: height 0..2.55, centered X/Z)
    this.u = {
      uScale:    { value: 1.0 },
      uOffset:   { value: new THREE.Vector3(0, 0, 0) },
      uHeadRot:  { value: new THREE.Vector3(0, 0, 0) }, // x=nod, y=yaw, z=tilt
      uFlipL:    { value: new THREE.Vector2(0, 0) },    // x=z-lift, y=x-swing
      uFlipR:    { value: new THREE.Vector2(0, 0) },    // x=z-lift, y=x-swing
      uBeakOpen: { value: 0.0 },
      uSmile:    { value: 0.0 },
      uBreathe:  { value: 0.0 },
    };

    this.container.innerHTML = '';
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
    this.camera.position.set(0, 1.35, 8.2);
    this.camera.lookAt(0, 1.2, 0);

    // Procedural studio softbox environment for glossy eye catchlights & velvety rim sheen
    this._buildStudioEnv();

    // Crisp 3-point studio lighting
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x382e96, 0.70));
    const key = new THREE.DirectionalLight(0xfffdf8, 1.45);
    key.position.set(3.2, 4.8, 5.2);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xffc8f2, 0.90);
    rim.position.set(-3.4, 3.6, -3.5);
    this.scene.add(rim);

    this.root = new THREE.Group();
    this.scene.add(this.root);
    this.bodyG = new THREE.Group();
    this.root.add(this.bodyG);

    // Anchors for speech bubble & FX
    this.mouthAnchor = new THREE.Object3D();
    this.mouthAnchor.position.set(0, 1.54, 0.78);
    this.bodyG.add(this.mouthAnchor);

    this.headAnchor = new THREE.Object3D();
    this.headAnchor.position.set(0, 1.9, 0);
    this.bodyG.add(this.headAnchor);

    // Soft ground shadow
    const sh = new THREE.Mesh(
      new THREE.CircleGeometry(1.15, 40),
      new THREE.MeshBasicMaterial({ color: C.body, transparent: true, opacity: 0.15 })
    );
    sh.rotation.x = -Math.PI / 2;
    sh.position.y = -0.04;
    this.scene.add(sh);
    this.shadow = sh;

    this._buildFx();
    this._loadModel();
    this._bindEvents();
    this._resize();

    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(container);

    this._loop = this._loop.bind(this);
    this.renderer.setAnimationLoop(this._loop);
  }

  _buildStudioEnv() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x2c2564);

    const addPanel = (color, pos, scale) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide })
      );
      m.position.set(...pos);
      m.scale.set(...scale);
      m.lookAt(0, 0, 0);
      envScene.add(m);
    };
    addPanel(0xffffff, [0, 6, 2], [8, 8, 1]);
    addPanel(0xfff7f0, [5, 3, 5], [5, 5, 1]);
    addPanel(0xffccf5, [-5, 3, -3], [6, 5, 1]);
    addPanel(0x8880f0, [0, -5, 2], [10, 10, 1]);

    this.scene.environment = pmrem.fromScene(envScene, 0.04).texture;
    pmrem.dispose();
  }

  /**
   * Derive a fine fur bumpMap + smart roughnessMap directly from the albedo texture:
   * - Dark eye pupils -> glossy (0.14 roughness) so studio softboxes sparkle in the eyes
   * - Orange beak & feet -> satin smooth (0.38 roughness)
   * - Plush indigo fur & white belly -> velvety soft (0.78 roughness) with subtle fur bump
   */
  _enhanceMaterialMaps(mat) {
    const map = mat.map;
    if (!map || !map.image) return;
    try {
      const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
      map.anisotropy = Math.min(maxAniso, 8);
      map.needsUpdate = true;

      const size = 512;
      const srcCanvas = document.createElement('canvas');
      srcCanvas.width = srcCanvas.height = size;
      const sctx = srcCanvas.getContext('2d', { willReadFrequently: true });
      sctx.drawImage(map.image, 0, 0, size, size);
      const srcData = sctx.getImageData(0, 0, size, size).data;

      const bumpCanvas = document.createElement('canvas');
      bumpCanvas.width = bumpCanvas.height = size;
      const bctx = bumpCanvas.getContext('2d');
      const bumpImg = bctx.createImageData(size, size);
      const bd = bumpImg.data;

      const roughCanvas = document.createElement('canvas');
      roughCanvas.width = roughCanvas.height = size;
      const rctx = roughCanvas.getContext('2d');
      const roughImg = rctx.createImageData(size, size);
      const rd = roughImg.data;

      for (let i = 0; i < srcData.length; i += 4) {
        const r = srcData[i] / 255;
        const g = srcData[i + 1] / 255;
        const b = srcData[i + 2] / 255;
        const lum = r * 0.299 + g * 0.587 + b * 0.114;
        const mx = Math.max(r, g, b);
        const mn = Math.min(r, g, b);
        const sat = mx > 0.001 ? (mx - mn) / mx : 0;

        // Plush fur height from luminance (eyes & orange beak smoothed flat)
        const isDarkEye = mx < 0.20;
        const isOrange = (r - b) > 0.14 && (r - g) > 0.04 && sat > 0.22;
        const bumpVal = isDarkEye || isOrange ? 128 : Math.max(0, Math.min(255, Math.round(lum * 255)));
        bd[i] = bd[i + 1] = bd[i + 2] = bumpVal;
        bd[i + 3] = 255;

        // Smart per-region roughness (green channel used by Three.js roughnessMap)
        let rough = 0.78;
        if (isDarkEye) rough = 0.14;
        else if (isOrange) rough = 0.38;
        const rv = Math.round(rough * 255);
        rd[i] = rd[i + 1] = rd[i + 2] = rv;
        rd[i + 3] = 255;
      }

      bctx.putImageData(bumpImg, 0, 0);
      rctx.putImageData(roughImg, 0, 0);

      const bumpTex = new THREE.CanvasTexture(bumpCanvas);
      bumpTex.flipY = map.flipY;
      bumpTex.wrapS = map.wrapS;
      bumpTex.wrapT = map.wrapT;

      const roughTex = new THREE.CanvasTexture(roughCanvas);
      roughTex.flipY = map.flipY;
      roughTex.wrapS = map.wrapS;
      roughTex.wrapT = map.wrapT;

      mat.bumpMap = bumpTex;
      mat.bumpScale = 0.012;
      mat.roughnessMap = roughTex;
      mat.roughness = 1.0; // multiplied by roughnessMap (0.14 eyes, 0.38 beak, 0.78 plush fur)
      mat.envMapIntensity = 0.85;
      mat.needsUpdate = true;
    } catch (_) {
      // Fallback safely if canvas readback fails
    }
  }

  on(fn) {
    this.listeners.push(fn);
  }

  /** Optional real-time audio loudness hook (0..1) for smooth lip-sync */
  setSpeechAmplitude(amp) {
    this.speechAmp = Math.max(0, Math.min(1, amp || 0));
  }

  /** Optional TTS word-boundary pulse hook */
  mouthPulse() {
    this.pulseAmp = 0.85;
  }

  _bindEvents() {
    const dom = this.renderer.domElement;
    dom.style.cursor = 'grab';

    window.addEventListener('pointermove', (e) => {
      const r = this.container.getBoundingClientRect();
      if (!r.width || !r.height) return;
      this.pointer.set(
        Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1)),
        Math.max(-1, Math.min(1, -(((e.clientY - r.top) / r.height) * 2 - 1)))
      );
      if (this.drag.active) {
        const dx = e.clientX - this.drag.startX;
        if (Math.abs(dx) > 6) this.drag.moved = true;
        this.drag.startX = e.clientX;
        this.drag.angle += dx * 0.014;
      }
    });

    dom.addEventListener('pointerdown', (e) => {
      this.drag.active = true;
      this.drag.moved = false;
      this.drag.startX = e.clientX;
      dom.style.cursor = 'grabbing';
    });

    window.addEventListener('pointerup', () => {
      if (!this.drag.active) return;
      this.drag.active = false;
      dom.style.cursor = 'grab';
      if (!this.drag.moved) {
        this.tapAnim.active = true;
        this.tapAnim.t = 0;
        this.listeners.forEach((fn) => fn('tap'));
      }
    });
  }

  _patchMaterial(mat) {
    const u = this.u;
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);

      shader.vertexShader = shader.vertexShader.replace(
        '#include <common>',
        `#include <common>
        uniform float uScale;
        uniform vec3 uOffset;
        uniform vec3 uHeadRot;
        uniform vec2 uFlipL;
        uniform vec2 uFlipR;
        uniform float uBeakOpen;
        uniform float uSmile;
        uniform float uBreathe;

        mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1.,0.,0., 0.,c,-s, 0.,s,c); }
        mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c,0.,s, 0.,1.,0., -s,0.,c); }
        mat3 rotZ(float a) { float c = cos(a), s = sin(a); return mat3(c,-s,0., s,c,0., 0.,0.,1.); }
        `
      );

      shader.vertexShader = shader.vertexShader.replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        vec3 _pN = position * uScale + uOffset;
        float _wHeadN = smoothstep(1.18, 1.44, _pN.y);
        // Rigid shoulder-hinge masks (w = 1.0 all the way to flipper tips -> zero rubbery flopping)
        float _wFLn = smoothstep(-0.50, -0.59, _pN.x) * smoothstep(1.24, 1.08, _pN.y) * smoothstep(0.18, 0.30, _pN.y);
        float _wFRn = smoothstep(0.50, 0.59, _pN.x) * smoothstep(1.24, 1.08, _pN.y) * smoothstep(0.18, 0.30, _pN.y);
        if (_wFLn > 0.001) {
          objectNormal = (rotZ(-uFlipL.x * _wFLn) * rotX(uFlipL.y * _wFLn)) * objectNormal;
        }
        if (_wFRn > 0.001) {
          objectNormal = (rotZ(uFlipR.x * _wFRn) * rotX(uFlipR.y * _wFRn)) * objectNormal;
        }
        if (_wHeadN > 0.001) {
          objectNormal = (rotZ(uHeadRot.z * _wHeadN) * rotY(uHeadRot.y * _wHeadN) * rotX(uHeadRot.x * _wHeadN)) * objectNormal;
        }
        `
      );

      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 p = transformed * uScale + uOffset;

        // 1. Soft organic belly breathing
        float wBelly = smoothstep(0.22, 0.55, p.y) * smoothstep(1.26, 0.88, p.y) * smoothstep(0.56, 0.32, abs(p.x));
        p.xz *= 1.0 + uBreathe * wBelly;

        // 2. Left flipper: rigid shoulder hinge at (-0.52, 1.14, -0.04) — w=1.0 all the way to the tip!
        float wFL = smoothstep(-0.50, -0.59, p.x) * smoothstep(1.24, 1.08, p.y) * smoothstep(0.18, 0.30, p.y);
        if (wFL > 0.001) {
          vec3 shL = vec3(-0.52, 1.14, -0.04);
          p = shL + rotZ(-uFlipL.x * wFL) * rotX(uFlipL.y * wFL) * (p - shL);
        }

        // 3. Right flipper: rigid shoulder hinge at (+0.52, 1.14, -0.04) — w=1.0 all the way to the tip!
        float wFR = smoothstep(0.50, 0.59, p.x) * smoothstep(1.24, 1.08, p.y) * smoothstep(0.18, 0.30, p.y);
        if (wFR > 0.001) {
          vec3 shR = vec3(0.52, 1.14, -0.04);
          p = shR + rotZ(uFlipR.x * wFR) * rotX(uFlipR.y * wFR) * (p - shR);
        }

        // 4. Happy smile: lift beak corners + soft joyful cheek puff
        if (uSmile > 0.001) {
          float ax = abs(p.x);
          float wCorner = smoothstep(0.05, 0.14, ax) * smoothstep(0.26, 0.15, ax)
                        * smoothstep(0.16, 0.02, abs(p.y - 1.47))
                        * smoothstep(0.54, 0.68, p.z);
          float wCheek  = smoothstep(0.14, 0.28, ax) * smoothstep(0.52, 0.32, ax)
                        * smoothstep(0.18, 0.02, abs(p.y - 1.49))
                        * smoothstep(0.38, 0.56, p.z);
          p.y += uSmile * (0.068 * wCorner + 0.034 * wCheek);
          p.x += sign(p.x) * uSmile * (0.028 * wCorner + 0.018 * wCheek);
          p.z += uSmile * 0.022 * wCheek;
        }

        // 5. Subtle beak talking motion
        float wBeak = smoothstep(0.60, 0.74, p.z) * smoothstep(0.24, 0.05, abs(p.x)) * smoothstep(0.20, 0.04, abs(p.y - 1.48));
        if (wBeak > 0.001) {
          float lowerMask = smoothstep(1.54, 1.42, p.y);
          p.y -= uBeakOpen * 0.068 * wBeak * lowerMask;
          p.z += uBeakOpen * 0.024 * wBeak;
        }

        // 6. Head tilt / nod / gaze around neck pivot (0, 1.28, 0)
        float wHead = smoothstep(1.18, 1.44, p.y);
        if (wHead > 0.001) {
          vec3 neck = vec3(0.0, 1.28, 0.0);
          p = neck + rotZ(uHeadRot.z * wHead) * rotY(uHeadRot.y * wHead) * rotX(uHeadRot.x * wHead) * (p - neck);
        }

        transformed = (p - uOffset) / uScale;
        `
      );
    };
    mat.needsUpdate = true;
  }

  _loadModel() {
    const loader = new GLTFLoader();
    const url = new URL('../assets/mascot.glb?v=20261218f', import.meta.url).href;
    loader.load(
      url,
      (gltf) => {
        const model = gltf.scene;
        const box = new THREE.Box3().setFromObject(model);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);

        const targetHeight = 2.55;
        const scale = targetHeight / (size.y || 1);
        const offset = new THREE.Vector3(-center.x * scale, -box.min.y * scale, -center.z * scale);

        model.scale.setScalar(scale);
        model.position.copy(offset);

        this.u.uScale.value = scale;
        this.u.uOffset.value.copy(offset);

        model.traverse((obj) => {
          if (obj.isMesh && obj.material) {
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            mats.forEach((m) => {
              this._enhanceMaterialMaps(m);
              this._patchMaterial(m);
            });
          }
        });

        this.bodyG.add(model);
        this.model = model;

        if (gltf.animations && gltf.animations.length > 0) {
          this.mixer = new THREE.AnimationMixer(model);
          this.mixer.clipAction(gltf.animations[0]).play();
        }
      },
      undefined,
      (err) => {
        console.error('Failed to load mascot.glb:', err);
      }
    );
  }

  _buildFx() {
    this.thoughts = [];
    for (let i = 0; i < 3; i++) {
      const b = new THREE.Mesh(
        new THREE.SphereGeometry(0.08 + i * 0.055, 20, 14),
        new THREE.MeshBasicMaterial({ color: C.pale, transparent: true, opacity: 0 })
      );
      this.scene.add(b);
      this.thoughts.push(b);
    }

    this.sparkles = [];
    const sg = new THREE.OctahedronGeometry(0.08);
    for (let i = 0; i < 10; i++) {
      const s = new THREE.Mesh(
        sg,
        new THREE.MeshBasicMaterial({ color: i % 2 ? C.coral : C.mid, transparent: true, opacity: 0 })
      );
      s.userData = { a: (i / 10) * Math.PI * 2, r: 1.55 + (i % 3) * 0.25, y: 1.0 + (i % 4) * 0.45 };
      this.scene.add(s);
      this.sparkles.push(s);
    }
  }

  setState(name) {
    if (name === this.state) return;
    this.state = name;
    this.stateTime = 0;
  }

  getMouthScreenPos() {
    const v = new THREE.Vector3();
    this.mouthAnchor.getWorldPosition(v);
    v.project(this.camera);
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    return { x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h };
  }

  getHeadScreenPos() {
    const v = new THREE.Vector3();
    this.headAnchor.getWorldPosition(v);
    v.project(this.camera);
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    return { x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h };
  }

  _resize() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.fov = w / h < 0.8 ? (30 / Math.max(w / h, 0.45)) * 0.8 : 30;
    this.camera.updateProjectionMatrix();
    this.renderer.render(this.scene, this.camera);
  }

  _pose(t) {
    const s = this.state;
    const st = this.stateTime;
    const blend = smooth01(st / 0.30); // silky blend-in on every state transition

    const p = {
      swayX: Math.sin(t * 1.1) * 0.028,
      lean: 0,
      turn: 0,
      tilt: Math.sin(t * 1.1) * 0.02,
      bounce: smoothWave(t * 1.7) * 0.018,
      squash: Math.sin(t * 1.7) * 0.01,
      breathe: Math.sin(t * 1.7) * 0.022,
      headNod: Math.sin(t * 1.2) * 0.02,
      headYaw: Math.sin(t * 0.55) * 0.07,
      headTilt: Math.sin(t * 0.85) * 0.045,
      // Poised, calm idle flippers (never floppy)
      flipL: 0.05 + Math.sin(t * 1.7) * 0.03,
      flipLx: 0,
      flipR: 0.05 + Math.sin(t * 1.7 + 0.7) * 0.03,
      flipRx: 0,
      beak: 0,
      smile: 0.28,
      thoughts: 0,
      sparkles: 0,
    };

    switch (s) {
      case 'waving': {
        const w = Math.sin(st * 4.2);
        p.swayX = Math.sin(st * 2.1) * 0.045 * blend;
        p.tilt = (0.035 + Math.sin(st * 2.1) * 0.03) * blend;
        p.turn = Math.sin(st * 2.1) * 0.08 * blend;
        p.bounce = smoothWave(st * 4.2) * 0.06 * blend;
        p.squash = -Math.sin(st * 4.2) * 0.016 * blend;
        // Firm, crisp, friendly wave (no over-bent rubber arms)
        p.flipR = lerp(p.flipR, 0.38 + w * 0.14, blend);
        p.flipRx = lerp(0, -0.14 + Math.cos(st * 4.2) * 0.07, blend);
        p.flipL = lerp(p.flipL, 0.12 + Math.sin(st * 2.1) * 0.04, blend);
        p.headTilt = lerp(p.headTilt, 0.09 + Math.sin(st * 2.1) * 0.045, blend);
        p.headYaw = Math.sin(st * 1.8) * 0.07 * blend;
        p.beak = st < 1.2 ? 0.32 * blend : 0.08;
        p.smile = lerp(p.smile, 0.85, blend);
        break;
      }

      case 'thinking':
        p.swayX = (-0.04 + Math.sin(st * 1.0) * 0.025) * blend;
        p.turn = -0.13 * blend;
        p.tilt = 0.04 * blend;
        p.headTilt = lerp(p.headTilt, 0.16 + Math.sin(st * 1.2) * 0.035, blend);
        p.headYaw = -0.16 * blend;
        p.headNod = (-0.07 + Math.sin(st * 1.2) * 0.03) * blend;
        p.flipR = lerp(p.flipR, 0.24, blend);
        p.flipRx = -0.34 * blend;
        p.flipL = lerp(p.flipL, 0.06, blend);
        p.smile = lerp(p.smile, 0.0, blend);
        p.thoughts = blend;
        break;

      case 'happy': {
        const hop = smoothWave(st * 5.6);
        p.bounce = hop * 0.24 * blend;
        p.squash = (hop - 0.5) * 0.055 * blend;
        p.swayX = Math.sin(st * 2.8) * 0.055 * blend;
        p.tilt = Math.sin(st * 2.8) * 0.055 * blend;
        p.turn = Math.sin(st * 2.8) * 0.1 * blend;
        p.flipL = lerp(p.flipL, 0.30 + smoothWave(st * 5.6) * 0.15, blend);
        p.flipR = lerp(p.flipR, 0.30 + smoothWave(st * 5.6 + 0.4) * 0.15, blend);
        p.headTilt = Math.sin(st * 2.8 + 0.4) * 0.085 * blend;
        p.headNod = (-0.04 + Math.sin(st * 5.6) * 0.04) * blend;
        p.beak = 0.42 * blend;
        p.smile = lerp(p.smile, 1.0, blend);
        p.sparkles = blend;
        break;
      }

      case 'curious':
        p.lean = 0.08 * blend;
        p.swayX = 0.035 * blend;
        p.tilt = (-0.035 + Math.sin(st * 1.3) * 0.02) * blend;
        p.headTilt = lerp(p.headTilt, -0.18 + Math.sin(st * 1.3) * 0.04, blend);
        p.headNod = 0.045 * blend;
        p.flipL = lerp(p.flipL, 0.15 + Math.sin(st * 1.6) * 0.035, blend);
        p.flipR = lerp(p.flipR, 0.15 + Math.sin(st * 1.6 + 0.8) * 0.035, blend);
        p.smile = lerp(p.smile, 0.48, blend);
        break;

      case 'speaking': {
        // Cheerful small jump on start + gentle periodic mini-hop + poised calm arm gestures + warm smile
        const cycle = st % 2.6;
        const smallJump = cycle < 0.56 ? Math.pow(Math.sin((cycle / 0.56) * Math.PI), 1.15) * 0.19 : 0;
        const cadence = smoothWave(st * 3.8) * 0.035;
        const live = Math.max(this.speechAmp, this.pulseAmp);
        const synthTalk = 0.16 + smoothWave(st * 9.0) * 0.46 * (0.6 + 0.4 * Math.sin(st * 2.4));

        p.bounce = Math.max(smallJump, cadence) * blend;
        p.squash = (smallJump > 0.02 ? (smallJump / 0.19 - 0.35) * 0.05 : Math.sin(st * 3.8) * 0.014) * blend;
        p.swayX = Math.sin(st * 1.7) * 0.04 * blend;
        p.tilt = Math.sin(st * 1.7) * 0.03 * blend;
        p.headNod = (Math.sin(st * 3.8) * 0.055 + live * 0.04) * blend;
        p.headTilt = Math.sin(st * 1.7 + 0.5) * 0.075 * blend;
        // Firm, graceful speaking gestures (controlled angles, zero floppiness)
        p.flipL = lerp(p.flipL, 0.12 + smoothWave(st * 2.8) * 0.16 + smallJump * 0.65, blend);
        p.flipR = lerp(p.flipR, 0.12 + smoothWave(st * 2.8 + 1.9) * 0.16 + smallJump * 0.65, blend);
        p.flipLx = -0.12 * smoothWave(st * 2.8) * blend;
        p.flipRx = -0.12 * smoothWave(st * 2.8 + 1.9) * blend;
        p.beak = (live > 0.04 ? Math.min(1, live * 1.1) : synthTalk) * blend;
        p.smile = lerp(p.smile, 0.92, blend);
        break;
      }

      default: // idle
        break;
    }

    // Choreographed tap animation:
    //   Phase 1 (0.00 -> 0.60s): Clean full 360° spin back to facing forward
    //   Phase 2 (0.60 -> 1.48s): Cushioned excited double-hop + big smile + firm celebratory wing lift
    if (this.tapAnim.active) {
      const ta = this.tapAnim.t;
      const sd = this.tapAnim.spinDur;
      if (ta < sd) {
        const u = ta / sd;
        const lift = Math.sin(u * Math.PI);
        p.turn = 0;
        p.swayX = 0;
        p.tilt = Math.sin(u * Math.PI) * 0.045;
        p.bounce = lift * 0.06;
        p.squash = lift * 0.022;
        p.flipL = 0.28 * lift + 0.12;
        p.flipR = 0.28 * lift + 0.12;
        p.flipLx = 0;
        p.flipRx = 0;
        p.headTilt = Math.sin(u * Math.PI * 2) * 0.06;
        p.headYaw = 0;
        p.smile = 0.9;
        p.sparkles = 0.85;
      } else {
        const j = (ta - sd) / (this.tapAnim.duration - sd); // 0..1
        p.turn = 0;
        p.swayX = 0;
        p.tilt = Math.sin(j * Math.PI * 2) * 0.045;
        let hop = 0;
        if (j < 0.58) {
          hop = Math.pow(Math.sin((j / 0.58) * Math.PI), 1.1) * 0.34;
        } else {
          hop = Math.pow(Math.sin(((j - 0.58) / 0.42) * Math.PI), 1.1) * 0.16;
        }
        p.bounce = hop;
        p.squash = hop > 0.02 ? (hop / 0.34 - 0.32) * 0.07 : -0.038;
        // Firm celebratory wing lifts timed cleanly with the jumps
        const wingLift = 0.24 + (hop / 0.34) * 0.26;
        p.flipL = wingLift;
        p.flipR = wingLift;
        p.flipLx = -0.12;
        p.flipRx = -0.12;
        p.headTilt = Math.sin(j * Math.PI * 3) * 0.10;
        p.headNod = -0.06 + (hop / 0.34) * 0.05;
        p.beak = 0.48;
        p.smile = 1.15;
        p.sparkles = 1.0;
      }
    }

    return p;
  }

  _loop() {
    const now = performance.now();
    const dt = Math.min((now - this._last) / 1000, 0.035);
    this._last = now;
    this.elapsed += dt;
    const t = this.elapsed;
    this.stateTime += dt;

    if (this.mixer) this.mixer.update(dt);
    this.pulseAmp = lerp(this.pulseAmp, 0, ease(10, dt));

    // Smooth pointer tracking
    const kp = ease(5.5, dt);
    this.smoothPtr.x = lerp(this.smoothPtr.x, this.pointer.x, kp);
    this.smoothPtr.y = lerp(this.smoothPtr.y, this.pointer.y, kp);

    // Advance choreographed tap spin (clean 0 -> 2π in Phase 1, then 0 facing forward during jump)
    let tapSpinAngle = 0;
    if (this.tapAnim.active) {
      this.tapAnim.t += dt;
      if (this.tapAnim.t >= this.tapAnim.duration) {
        this.tapAnim.active = false;
        this.tapAnim.t = 0;
      } else if (this.tapAnim.t < this.tapAnim.spinDur) {
        const u = this.tapAnim.t / this.tapAnim.spinDur;
        const eased = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
        tapSpinAngle = eased * Math.PI * 2;
      }
    }

    // Smoothly unwind manual drag-spin when not dragging
    if (!this.drag.active) {
      this.drag.angle = lerp(this.drag.angle, 0, ease(5.0, dt));
    }

    const p = this._pose(t);
    if (!this.cur) {
      this.cur = { ...p };
      this.vel = {};
      for (const key of Object.keys(p)) this.vel[key] = 0;
    }
    const c = this.cur;
    const v = this.vel;

    // Critically-damped springs (damping = 2 * sqrt(stiffness)) -> zero wobble, pure silky fluidity
    const springKeys = new Set(['bounce', 'swayX', 'tilt', 'headTilt', 'headYaw', 'headNod', 'flipL', 'flipR']);
    for (const key of Object.keys(p)) {
      if (springKeys.has(key)) {
        const stiffness = key.startsWith('flip') ? 64 : (key === 'bounce' && this.tapAnim.active ? 100 : 49);
        const damping = 2 * Math.sqrt(stiffness); // exact critical damping (ζ = 1.0)
        const acc = (p[key] - c[key]) * stiffness - v[key] * damping;
        v[key] += acc * dt;
        c[key] += v[key] * dt;
      } else {
        const rate = key === 'beak' ? ease(14, dt) : ease(7, dt);
        c[key] = lerp(c[key], p[key], rate);
      }
    }

    // Whole-body motion
    this.root.position.set(c.swayX, Math.max(0, c.bounce), 0);
    this.root.rotation.x = c.lean;
    this.root.rotation.y = c.turn + this.drag.angle + tapSpinAngle + this.smoothPtr.x * 0.14;
    this.root.rotation.z = c.tilt;
    this.bodyG.scale.set(1 - c.squash, 1 + c.squash, 1 - c.squash);
    this.shadow.position.x = c.swayX;
    this.shadow.scale.setScalar(Math.max(0.6, 1 - Math.max(0, c.bounce) * 0.55));

    // GPU vertex rig uniforms
    this.u.uHeadRot.value.set(
      c.headNod - this.smoothPtr.y * 0.14,
      c.headYaw + this.smoothPtr.x * 0.26,
      c.headTilt
    );
    this.u.uFlipL.value.set(c.flipL, c.flipLx);
    this.u.uFlipR.value.set(c.flipR, c.flipRx);
    this.u.uBeakOpen.value = c.beak;
    this.u.uSmile.value = c.smile;
    this.u.uBreathe.value = c.breathe;

    // Thought bubbles
    const hp = new THREE.Vector3();
    this.headAnchor.getWorldPosition(hp);
    this.thoughts.forEach((b, i) => {
      const phase = (t * 0.55 + i * 0.33) % 1;
      b.position.set(hp.x + 0.72 + i * 0.26, hp.y + 0.42 + i * 0.28 + Math.sin(phase * Math.PI) * 0.09, hp.z);
      b.material.opacity = c.thoughts * (0.65 + 0.35 * Math.sin(t * 2.6 + i));
      b.visible = c.thoughts > 0.02;
    });

    // Sparkles
    this.sparkles.forEach((s, i) => {
      const d = s.userData;
      const a = d.a + t * 1.25;
      s.position.set(Math.cos(a) * d.r, d.y + Math.sin(t * 3.2 + i) * 0.14, Math.sin(a) * d.r * 0.4 + 0.5);
      s.rotation.set(t * 2.4, t * 1.8, 0);
      s.material.opacity = c.sparkles * (0.5 + 0.5 * Math.sin(t * 6.5 + i * 1.7));
      s.visible = c.sparkles > 0.02;
    });

    this.renderer.render(this.scene, this.camera);
  }
}
