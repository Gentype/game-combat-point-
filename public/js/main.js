/* =================================================================
 * main.js
 * Three.js сцена, PSX/toon шейдеры, камера over-the-shoulder,
 * карта (упрощённая арена), игрок, оружие, бомба, цикл матча.
 *
 * Архитектура:
 *   - PsxMaterial: vertex-jitter + color quantize + flat-toon
 *   - Player: FPS-контроллер с over-the-shoulder камерой
 *   - Arena: набор боксов как low-poly карта (a-la cs_office)
 *   - Combat: raycast выстрел + урон
 *   - Match: раунды / счёт / победа
 *
 * Подключение твоих .gltf:
 *   ASSET.character_ct = "assets/ct.glb";
 *   ASSET.character_t  = "assets/t.glb";
 *   ASSET.weapon       = "assets/glock.glb";
 *   ASSET.bomb         = "assets/c4.glb";
 * Если файлов нет — используются процедурные low-poly модели.
 * ================================================================= */

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass }     from "three/addons/postprocessing/RenderPass.js";
import { ShaderPass }     from "three/addons/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";

import { UI, setHUD, toast, showGameScreen, showMenu, showLobby, showRoomScreen } from "./ui_menu.js";
import { Net } from "./network.js";
import { BotManager } from "./ai_bots.js";

/* ============================================================
   ASSET TABLE — замени пути на свои .gltf/.glb
   ============================================================ */
const ASSET = {
  character_ct: "assets/ct.glb",   // если не существует — используется fallback
  character_t:  "assets/t.glb",
  weapon:       "assets/weapon.glb",
  bomb:         "assets/bomb.glb",
};

/* ============================================================
   GLOBALS
   ============================================================ */
let renderer, scene, camera, composer;
let clock = new THREE.Clock();
let arena, walls = [];           // walls — массив боксов для collision/raycast
let player;
let bots = null;                 // BotManager
let bullets = [];
let bomb = null;
let matchState = null;

const TEAM = { CT: "CT", T: "T" };
const COLORS = {
  CT: 0x4ea7ff,
  T:  0xff6a3a,
  WALL: 0x6e7a4a,
  FLOOR: 0x32401b,
  SKY:  0x223a26,
};

/* ============================================================
   PSX SHADER — flat toon + vertex jitter
   ============================================================ */
const psxVertex = /* glsl */`
  uniform float uJitter;       // насколько «дёргать» вершины (1 = квант 16x16 px)
  uniform vec2  uResolution;
  varying vec3 vNormalW;
  varying vec2 vUv;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vNormalW  = normalize(mat3(modelMatrix) * normal);

    vec4 clip = projectionMatrix * viewMatrix * worldPos;

    // PSX-style vertex snap: квантуем NDC-координаты
    vec3 ndc = clip.xyz / clip.w;
    float snap = max(uJitter, 1.0);
    vec2 snapStep = snap / uResolution;
    ndc.xy = floor(ndc.xy / snapStep + 0.5) * snapStep;

    clip.xyz = ndc * clip.w;
    gl_Position = clip;
  }
`;

const psxFragment = /* glsl */`
  uniform vec3 uColor;
  uniform vec3 uLightDir;
  uniform float uBands;        // количество ступеней toon
  uniform float uRimStrength;
  uniform float uTime;
  varying vec3 vNormalW;
  varying vec2 vUv;
  varying vec3 vWorldPos;

  void main() {
    vec3 N = normalize(vNormalW);
    vec3 L = normalize(uLightDir);
    float ndl = clamp(dot(N, L), 0.0, 1.0);

    // ступенчатое освещение (cartoon)
    float bands = max(uBands, 1.0);
    float toon = floor(ndl * bands + 0.5) / bands;

    // ambient + diffuse
    vec3 col = uColor * (0.35 + 0.85 * toon);

    // rim/outline‑свет
    vec3 V = normalize(cameraPosition - vWorldPos);
    float rim = pow(1.0 - max(dot(N, V), 0.0), 2.0);
    col += rim * uRimStrength * vec3(1.0, 0.95, 0.7);

    // лёгкий quantize цвета (8-bit-look)
    col = floor(col * 16.0 + 0.5) / 16.0;

    gl_FragColor = vec4(col, 1.0);
  }
`;

function makePsxMaterial(colorHex, opts = {}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor:       { value: new THREE.Color(colorHex) },
      uLightDir:    { value: new THREE.Vector3(0.4, 1.0, 0.6).normalize() },
      uBands:       { value: opts.bands ?? 3.0 },
      uJitter:      { value: opts.jitter ?? 4.0 },
      uRimStrength: { value: opts.rim ?? 0.25 },
      uResolution:  { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
      uTime:        { value: 0.0 },
    },
    vertexShader:   psxVertex,
    fragmentShader: psxFragment,
    flatShading: true,
  });
}

/* === Outline (двойной меш с инвертированными нормалями) === */
function addOutline(mesh, color = 0x000000, thickness = 0.04) {
  const m = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide });
  const outline = new THREE.Mesh(mesh.geometry, m);
  outline.scale.multiplyScalar(1.0 + thickness);
  mesh.add(outline);
}

/* ============================================================
   POST-PROCESS — пиксельный квант + лёгкий vignette
   ============================================================ */
const psxPostShader = {
  uniforms: {
    tDiffuse:   { value: null },
    uResolution:{ value: new THREE.Vector2() },
    uPixelSize: { value: 3.0 },   // во сколько раз «понизить» разрешение
    uLevels:    { value: 32.0 },  // цветовая квантизация (на канал)
    uTime:      { value: 0.0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform vec2  uResolution;
    uniform float uPixelSize;
    uniform float uLevels;
    uniform float uTime;
    varying vec2 vUv;

    void main(){
      // PSX-style pixelation
      vec2 px = uPixelSize / uResolution;
      vec2 uv = floor(vUv / px) * px + px * 0.5;

      vec3 col = texture2D(tDiffuse, uv).rgb;

      // color quantization
      col = floor(col * uLevels) / uLevels;

      // мягкий vignette
      vec2 cuv = vUv - 0.5;
      float v = smoothstep(0.85, 0.35, length(cuv));
      col *= mix(0.55, 1.0, v);

      // шумо-зерно
      float n = fract(sin(dot(uv * uResolution + uTime, vec2(12.9898, 78.233))) * 43758.5453);
      col += (n - 0.5) * 0.04;

      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

/* ============================================================
   SCENE INIT
   ============================================================ */
function initThree() {
  renderer = new THREE.WebGLRenderer({
    canvas: document.getElementById("gl"),
    antialias: false,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(1);           // фиксированный 1px — для PSX‑грязноты
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.setClearColor(COLORS.SKY, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = false;

  scene = new THREE.Scene();
  scene.fog = new THREE.Fog(COLORS.SKY, 18, 80);

  camera = new THREE.PerspectiveCamera(78, window.innerWidth / window.innerHeight, 0.1, 200);
  camera.position.set(0, 1.7, 4);

  // Composer
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));

  const bloom = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    0.35, 0.7, 0.25,
  );
  composer.addPass(bloom);

  const psxPass = new ShaderPass(psxPostShader);
  psxPass.uniforms.uResolution.value.set(window.innerWidth, window.innerHeight);
  composer.addPass(psxPass);
  composer._psxPass = psxPass;

  window.addEventListener("resize", onResize);
}

function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  composer._psxPass.uniforms.uResolution.value.set(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}

/* ============================================================
   GLTF LOADER с fallback
   ============================================================ */
const gltfLoader = new GLTFLoader();

function tryLoadGLTF(url) {
  return new Promise((resolve) => {
    gltfLoader.load(
      url,
      (gltf) => resolve(gltf),
      undefined,
      (err) => { console.warn("[psx-cs] GLTF not found:", url, err?.message || err); resolve(null); }
    );
  });
}

/* ============================================================
   Процедурные low-poly модели (fallback)
   ============================================================ */
function makeCharacter(team) {
  const g = new THREE.Group();
  const bodyColor = team === TEAM.CT ? COLORS.CT : COLORS.T;
  const skin = 0xd6b58a;

  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.6, 1.0, 0.4),
    makePsxMaterial(bodyColor, { bands: 3, jitter: 4, rim: 0.3 })
  );
  body.position.y = 1.0;
  addOutline(body);

  const head = new THREE.Mesh(
    new THREE.BoxGeometry(0.35, 0.35, 0.35),
    makePsxMaterial(skin, { bands: 2, rim: 0.4 })
  );
  head.position.y = 1.7;
  addOutline(head);

  const legL = new THREE.Mesh(
    new THREE.BoxGeometry(0.22, 0.7, 0.22),
    makePsxMaterial(0x2a3a14, { bands: 2 })
  );
  legL.position.set(-0.15, 0.35, 0);
  addOutline(legL);
  const legR = legL.clone();
  legR.position.x = 0.15;

  const armL = new THREE.Mesh(
    new THREE.BoxGeometry(0.18, 0.7, 0.2),
    makePsxMaterial(bodyColor, { bands: 2 })
  );
  armL.position.set(-0.42, 1.05, 0);
  addOutline(armL);
  const armR = armL.clone();
  armR.position.x = 0.42;

  g.add(body, head, legL, legR, armL, armR);
  g.userData = { team, head, body };
  return g;
}

function makeWeapon() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.12, 0.18, 0.7),
    makePsxMaterial(0x1a1a1a, { bands: 2, rim: 0.6 })
  );
  body.position.set(0, 0, -0.2);
  addOutline(body, 0x000000, 0.05);

  const grip = new THREE.Mesh(
    new THREE.BoxGeometry(0.1, 0.2, 0.14),
    makePsxMaterial(0x2a2a2a, { bands: 2 })
  );
  grip.position.set(0, -0.14, -0.05);
  addOutline(grip);

  g.add(body, grip);
  return g;
}

function makeBomb() {
  const g = new THREE.Group();
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(0.4, 0.25, 0.25),
    makePsxMaterial(0xc0392b, { bands: 2, rim: 0.8 })
  );
  addOutline(box);

  const light = new THREE.Mesh(
    new THREE.SphereGeometry(0.04, 6, 4),
    new THREE.MeshBasicMaterial({ color: 0xff2222 })
  );
  light.position.set(0.18, 0.1, 0.13);
  box.add(light);
  g.add(box);
  g.userData = { light };
  return g;
}

/* ============================================================
   ARENA — низкополигональная арена «офис»
   ============================================================ */
function buildArena() {
  const root = new THREE.Group();

  // Пол
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(60, 60, 1, 1),
    makePsxMaterial(COLORS.FLOOR, { bands: 2, jitter: 2 })
  );
  floor.rotation.x = -Math.PI / 2;
  root.add(floor);

  // Стены / комнаты — массив боксов
  const W = (x, y, z, sx, sy, sz, color = COLORS.WALL) => {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(sx, sy, sz),
      makePsxMaterial(color, { bands: 2, jitter: 4, rim: 0.2 })
    );
    m.position.set(x, y, z);
    addOutline(m, 0x000000, 0.015);
    root.add(m);
    // AABB для collision
    walls.push(new THREE.Box3().setFromObject(m));
    return m;
  };

  // Внешний периметр
  W(  0, 2.5, -20, 40, 5, 1);
  W(  0, 2.5,  20, 40, 5, 1);
  W(-20, 2.5,   0,  1, 5, 40);
  W( 20, 2.5,   0,  1, 5, 40);

  // Внутренние стены — простая планировка
  W(-6, 2.5, -6, 12, 5, 1);
  W( 6, 2.5,  6, 12, 5, 1);
  W( 0, 2.5,  0,  1, 5, 8);
  W(-8, 2.5,  4,  1, 5, 6);
  W( 8, 2.5, -4,  1, 5, 6);

  // ящики‑укрытия (стилизованные)
  const box = (x, z, h = 1) => {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(1.4, h, 1.4),
      makePsxMaterial(0x8a6a3a, { bands: 2 })
    );
    m.position.set(x, h / 2, z);
    addOutline(m);
    root.add(m);
    walls.push(new THREE.Box3().setFromObject(m));
  };
  box(-3, -2);  box(-3,  4);
  box( 3,  2);  box( 3, -4);
  box(-10, 0);  box(10, 0);

  // Bomb-site маркеры
  const siteMat = new THREE.MeshBasicMaterial({ color: 0xffeb55, transparent: true, opacity: 0.35 });
  const siteA = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), siteMat);
  siteA.rotation.x = -Math.PI / 2;
  siteA.position.set(-14, 0.02, -14);
  root.add(siteA);

  const siteB = siteA.clone();
  siteB.position.set(14, 0.02, 14);
  root.add(siteB);

  // спавны
  const spawns = {
    CT: [
      new THREE.Vector3(-16, 0, -16),
      new THREE.Vector3(-14, 0, -16),
      new THREE.Vector3(-16, 0, -14),
    ],
    T: [
      new THREE.Vector3( 16, 0, 16),
      new THREE.Vector3( 14, 0, 16),
      new THREE.Vector3( 16, 0, 14),
    ],
  };

  // солнце/направленный свет (для визуала, шейдер уже считает освещение сам)
  const sun = new THREE.DirectionalLight(0xffffe6, 0.6);
  sun.position.set(15, 20, 10);
  root.add(sun);
  root.add(new THREE.AmbientLight(0x90a070, 0.35));

  // sky‑купол
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(100, 12, 8),
    new THREE.MeshBasicMaterial({ color: COLORS.SKY, side: THREE.BackSide })
  );
  root.add(sky);

  root.userData = { spawns, sites: { A: siteA.position.clone(), B: siteB.position.clone() } };
  return root;
}

/* ============================================================
   PLAYER (FPS контроллер + over-the-shoulder камера)
   ============================================================ */
class Player {
  constructor(team = TEAM.CT) {
    this.team = team;
    this.model = makeCharacter(team);
    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.yaw = 0; this.pitch = 0;
    this.onGround = true;
    this.hp = 100;
    this.ammo = 30;
    this.kills = 0; this.deaths = 0;
    this.alive = true;
    this.lastShot = 0;
    this.input = { fwd: 0, side: 0, jump: false, fire: false };

    this.weapon = makeWeapon();
    this.weapon.position.set(0.35, 1.25, -0.1);
    this.model.add(this.weapon);

    scene.add(this.model);
  }

  setPosition(v) {
    this.position.copy(v);
    this.position.y = 0;
    this.model.position.copy(this.position);
  }

  update(dt) {
    if (!this.alive) return;

    const speed = 5.5;
    const forward = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right   = new THREE.Vector3( Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    const wishDir = new THREE.Vector3()
      .addScaledVector(forward, this.input.fwd)
      .addScaledVector(right,   this.input.side);
    if (wishDir.lengthSq() > 0) wishDir.normalize();

    // Движение с проверкой стен (raycast по AABB)
    const move = wishDir.multiplyScalar(speed * dt);

    // simple swept-AABB: пробуем по осям отдельно
    const tryAxis = (axis) => {
      const next = this.position.clone();
      next[axis] += move[axis];
      const pbox = new THREE.Box3(
        new THREE.Vector3(next.x - 0.3, 0.1, next.z - 0.3),
        new THREE.Vector3(next.x + 0.3, 1.8, next.z + 0.3),
      );
      for (const w of walls) if (w.intersectsBox(pbox)) return false;
      this.position[axis] = next[axis];
      return true;
    };
    tryAxis("x"); tryAxis("z");

    // Прыжок (упрощённо — без гравитации, мгновенный возврат)
    if (this.input.jump && this.onGround) {
      this.velocity.y = 5; this.onGround = false;
    }
    this.velocity.y -= 12 * dt;
    this.position.y += this.velocity.y * dt;
    if (this.position.y <= 0) { this.position.y = 0; this.velocity.y = 0; this.onGround = true; }

    this.model.position.copy(this.position);
    this.model.rotation.y = this.yaw;

    // Стрельба
    if (this.input.fire && performance.now() - this.lastShot > 180 && this.ammo > 0) {
      this.fire();
    }
  }

  fire() {
    this.lastShot = performance.now();
    this.ammo -= 1;
    if (this === player) setHUD({ ammo: this.ammo });

    const origin = this.model.position.clone(); origin.y += 1.55;
    const dir = new THREE.Vector3(-Math.sin(this.yaw), -Math.tan(this.pitch), -Math.cos(this.yaw)).normalize();

    // raycast по моделям ботов
    const ray = new THREE.Raycaster(origin, dir, 0.2, 200);
    const candidates = bots ? bots.getHitMeshes() : [];
    const hits = ray.intersectObjects(candidates, true);
    let hitTarget = null;
    if (hits.length) {
      const root = hits[0].object.userData.botRoot || hits[0].object.parent?.userData?.botRoot;
      if (root && root.userData.bot) hitTarget = root.userData.bot;
    }
    if (hitTarget && hitTarget.team !== this.team) {
      hitTarget.takeHit(35, this);
    }
    spawnBulletTracer(origin, dir, hits[0]?.point);
    Net.sendShot?.({ x: origin.x, y: origin.y, z: origin.z, dx: dir.x, dy: dir.y, dz: dir.z });
  }

  takeHit(dmg, by) {
    if (!this.alive) return;
    this.hp -= dmg;
    if (this === player) setHUD({ hp: Math.max(0, this.hp) });
    if (this.hp <= 0) {
      this.alive = false;
      this.deaths += 1;
      if (by) by.kills += 1;
      if (this === player) {
        setHUD({ d: this.deaths, msg: "Вы убиты. Респаун через 3с..." });
        setTimeout(() => respawn(this), 3000);
      }
    }
  }
}

/* ============================================================
   Bullet tracer (визуальный)
   ============================================================ */
function spawnBulletTracer(origin, dir, hitPoint) {
  const end = hitPoint || origin.clone().add(dir.clone().multiplyScalar(50));
  const geo = new THREE.BufferGeometry().setFromPoints([origin, end]);
  const mat = new THREE.LineBasicMaterial({ color: 0xfff3a0 });
  const line = new THREE.Line(geo, mat);
  scene.add(line);
  bullets.push({ line, life: 0.08 });

  // muzzle flash sphere
  const flash = new THREE.Mesh(
    new THREE.SphereGeometry(0.12, 6, 4),
    new THREE.MeshBasicMaterial({ color: 0xffeebb })
  );
  flash.position.copy(origin);
  scene.add(flash);
  bullets.push({ line: flash, life: 0.05 });
}

/* ============================================================
   Camera follow — over-the-shoulder (bodycam)
   ============================================================ */
const camOffset = new THREE.Vector3(0.55, 0.45, 1.4); // вправо/вверх/назад относительно игрока
const camTarget = new THREE.Vector3();
function updateCamera() {
  if (!player) return;
  const yaw = player.yaw, pitch = player.pitch;

  // позиция плеча
  const pp = player.model.position.clone(); pp.y += 1.55;
  const right   = new THREE.Vector3( Math.cos(yaw), 0, -Math.sin(yaw));
  const back    = new THREE.Vector3( Math.sin(yaw), 0,  Math.cos(yaw));
  const upV     = new THREE.Vector3(0, 1, 0);

  const desired = pp.clone()
    .addScaledVector(right, camOffset.x)
    .addScaledVector(upV,   camOffset.y)
    .addScaledVector(back,  camOffset.z);

  // мягкое следование
  camera.position.lerp(desired, 0.25);

  camTarget.copy(pp)
    .addScaledVector(new THREE.Vector3(-Math.sin(yaw), -Math.tan(pitch), -Math.cos(yaw)), 4);
  camera.lookAt(camTarget);

  // лёгкий «bodycam» дрожь
  const t = performance.now() * 0.003;
  camera.rotation.z = Math.sin(t) * 0.005 + Math.cos(t*1.7) * 0.003;
}

/* ============================================================
   INPUT (pointer lock + WASD)
   ============================================================ */
function bindInput() {
  const canvas = renderer.domElement;
  canvas.addEventListener("click", () => canvas.requestPointerLock?.());

  document.addEventListener("mousemove", (e) => {
    if (document.pointerLockElement !== canvas) return;
    if (!player) return;
    player.yaw   -= e.movementX * 0.0024;
    player.pitch -= e.movementY * 0.0024;
    player.pitch  = Math.max(-1.2, Math.min(1.2, player.pitch));
  });

  document.addEventListener("mousedown", (e) => {
    if (e.button === 0 && player) player.input.fire = true;
  });
  document.addEventListener("mouseup", (e) => {
    if (e.button === 0 && player) player.input.fire = false;
  });

  const keys = {};
  document.addEventListener("keydown", (e) => { keys[e.code] = true; });
  document.addEventListener("keyup",   (e) => { keys[e.code] = false; });

  // публичный апдейтер
  Player.prototype.readKeys = function () {
    this.input.fwd  = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0);
    this.input.side = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
    this.input.jump = !!keys.Space;
    if (keys.KeyR && this.ammo < 30) { this.ammo = 30; setHUD({ ammo: this.ammo }); keys.KeyR = false; }
  };
}

/* ============================================================
   MATCH STATE / RESPAWN
   ============================================================ */
function respawn(p) {
  const spawns = arena.userData.spawns[p.team];
  const s = spawns[Math.floor(Math.random() * spawns.length)];
  p.setPosition(s);
  p.hp = 100; p.ammo = 30; p.alive = true; p.velocity.set(0,0,0);
  if (p === player) setHUD({ hp: 100, ammo: 30, msg: "" });
}

function newMatch() {
  matchState = {
    round: 1,
    scoreCT: 0, scoreT: 0,
    timeLeft: 115,
    bombPlanted: false,
    bombTimer: 40,
  };
  setHUD({ ct: 0, t: 0, time: "1:55", msg: "Раунд 1 — пристегнись" });
}

function tickMatch(dt) {
  if (!matchState) return;
  matchState.timeLeft -= dt;
  if (matchState.timeLeft < 0) {
    // время вышло -> CT выигрывают, если бомбу не заложили
    if (!matchState.bombPlanted) {
      matchState.scoreCT += 1;
      toast("Время вышло — CT win");
      restartRound();
    }
  }
  if (matchState.bombPlanted) {
    matchState.bombTimer -= dt;
    if (matchState.bombTimer < 0) {
      matchState.scoreT += 1;
      toast("Бомба взорвалась — T win");
      restartRound();
    }
  }
  const mm = Math.max(0, Math.floor(matchState.timeLeft / 60));
  const ss = Math.max(0, Math.floor(matchState.timeLeft % 60));
  setHUD({ ct: matchState.scoreCT, t: matchState.scoreT, time: `${mm}:${ss.toString().padStart(2, "0")}` });
}

function restartRound() {
  matchState.round += 1;
  matchState.timeLeft = 115;
  matchState.bombPlanted = false;
  matchState.bombTimer = 40;
  if (bomb) { scene.remove(bomb); bomb = null; }
  bots?.respawnAll();
  respawn(player);
  toast(`Раунд ${matchState.round}`);
}

/* ============================================================
   MAIN LOOP
   ============================================================ */
function loop() {
  const dt = Math.min(clock.getDelta(), 0.05);

  if (player) { player.readKeys(); player.update(dt); }
  bots?.update(dt, { player, walls, sites: arena?.userData?.sites });

  // bullets life
  for (let i = bullets.length - 1; i >= 0; i--) {
    bullets[i].life -= dt;
    if (bullets[i].life <= 0) {
      scene.remove(bullets[i].line);
      bullets.splice(i, 1);
    }
  }

  tickMatch(dt);
  updateCamera();

  if (composer._psxPass) composer._psxPass.uniforms.uTime.value = performance.now() / 1000;

  composer.render();
  requestAnimationFrame(loop);
}

/* ============================================================
   START MATCH
   ============================================================ */
async function startMatch(opts) {
  // build scene if not yet
  if (!arena) {
    arena = buildArena();
    scene.add(arena);
  }

  // create player
  if (player) { scene.remove(player.model); }
  const myTeam = Math.random() < 0.5 ? TEAM.CT : TEAM.T;
  player = new Player(myTeam);
  respawn(player);

  // bots
  bots?.dispose();
  bots = new BotManager({
    scene, walls,
    spawns: arena.userData.spawns,
    sites:  arena.userData.sites,
    difficulty: opts.diff,
    makeCharacter,
    makePsxMaterial,
    addOutline,
    onShot: (origin, dir, hit) => spawnBulletTracer(origin, dir, hit),
    onBotShootPlayer: (dmg, byBot) => player.takeHit(dmg, byBot),
    teams: TEAM,
    myTeam,
  });
  bots.spawn(7);   // 3 CT + 4 T (ну или 4/3 — внутри сам распределит)

  newMatch();
  showGameScreen();

  // в онлайн‑режиме регулярно шлём свою позицию
  if (opts.mode === "online" && Net.connected) {
    Net.onTick = () => Net.sendPos({
      x: player.position.x, y: player.position.y, z: player.position.z,
      yaw: player.yaw, hp: player.hp, team: player.team,
    });
  }
}

/* ============================================================
   ASSET PRELOAD (примерная загрузка одной .glb)
   ============================================================ */
async function preloadAssets() {
  // Попытаемся подгрузить хотя бы одну модель — для примера.
  // Если её нет — используется fallback (процедурная).
  const g = await tryLoadGLTF(ASSET.character_ct);
  if (g) {
    // Сохраним сцену модели в кеш — потом BotManager / Player могут её клонировать
    window.__PSX_CACHE = window.__PSX_CACHE || {};
    window.__PSX_CACHE.character_ct = g.scene;
    toast("CT GLTF loaded (custom)");
  }
}

/* ============================================================
   BOOTSTRAP
   ============================================================ */
function boot() {
  initThree();
  bindInput();
  preloadAssets();   // async — параллельно

  // --- UI callbacks ---
  UI.callbacks.onCreateRoom = () => {
    Net.connect().then(() => {
      Net.createRoom().then((info) => {
        UI.state.roomCode = info.code;
        showRoomScreen(info.code, info.players);
      });
    });
  };
  UI.callbacks.onJoinRoom = (code) => {
    Net.connect().then(() => {
      Net.joinRoom(code).then((info) => {
        UI.state.roomCode = info.code;
        showRoomScreen(info.code, info.players);
      }).catch(err => toast("Не удалось войти: " + err));
    });
  };
  UI.callbacks.onOfflineStart = () => {
    startMatch({ mode: "offline", diff: UI.state.diff });
  };
  UI.callbacks.onStartMatch = (opts) => {
    startMatch(opts);
    if (opts.mode === "online") Net.startMatch?.();
  };
  UI.callbacks.onLeaveMatch = () => {
    Net.leaveRoom?.();
    if (bots) bots.dispose();
    bullets.forEach(b => scene.remove(b.line)); bullets = [];
    if (player) { scene.remove(player.model); player = null; }
  };

  // На события сервера (онлайн)
  Net.onPlayersUpdated = (info) => {
    if (UI.state.roomCode) showRoomScreen(UI.state.roomCode, info.players);
  };
  Net.onMatchStart = () => startMatch({ mode: "online", diff: UI.state.diff });

  loop();
}

document.addEventListener("DOMContentLoaded", boot);
