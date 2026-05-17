/* =================================================================
 * character.js
 * Скелетированный low-poly персонаж с процедурными анимациями.
 *
 * Идея: вместо настоящего SkinnedMesh + GLTF-rig мы строим иерархию
 * THREE.Group, имитирующую кости (pelvis -> torso -> head, shoulders,
 * thighs). Это даёт ramp/idle/walk/reload без зависимости от внешних
 * .glb-моделей. Если ты подгрузишь рігнутый GLTF — можно завести
 * настоящий AnimationMixer (см. attachGltfRig).
 *
 * Также экспортируется helper для построения "ragdoll-кусков" —
 * каждое тело-парт обладает массой и скоростью; physics.js двигает
 * их через Verlet, либо ammo.js (если успел загрузиться).
 * ================================================================= */

import * as THREE from "three";

/* ============================================================
   COLORS / per-team
   ============================================================ */
const SKIN = 0xd6b58a;
const PANTS = 0x2a3a14;
const BOOTS = 0x1a1a1a;
const BELT = 0x222018;

function teamColor(team) {
  return team === "CT" ? 0x4ea7ff : 0xff6a3a;
}

/* ============================================================
   PART BUILDER
   Создаёт mesh + outline, привязывает userData.hitZone
   ============================================================ */
function makePart({ sx, sy, sz, color, makeMat, addOutline, hitZone, parent }) {
  const geo = new THREE.BoxGeometry(sx, sy, sz);
  const mat = makeMat(color, { bands: 2, jitter: 4, rim: 0.25 });
  const m = new THREE.Mesh(geo, mat);
  if (addOutline) addOutline(m, 0x000000, 0.04);
  m.userData.hitZone = hitZone;  // "head" | "body" | "limb"
  m.userData.partSize = { sx, sy, sz };
  if (parent) parent.add(m);
  return m;
}

/* ============================================================
   Character
   API:
     new Character({team, makeMat, addOutline})
       .model           — THREE.Group (добавь в scene)
       .root            — pelvis pivot
       .head, .torso, .armL, .armR, .legL, .legR — кости (Group)
       .headMesh, .torsoMesh — основные хитбоксы (mesh с userData.hitZone)
       .weaponHand      — pivot, куда крепится оружие
       .position        — alias на .model.position
       .update(dt, st)  — играет анимации: st = {speed, aim, fire, reload}
       .ragdollParts()  — список меток для физики
       .detachHead()    — отделяет голову, возвращает Mesh (для гиба)
   ============================================================ */
export class Character {
  constructor({ team, makeMat, addOutline }) {
    this.team = team;
    this.makeMat = makeMat;
    this.addOutline = addOutline;
    this.alive = true;

    const root = new THREE.Group();      // под игроком (y=0)
    const pelvis = new THREE.Group();
    pelvis.position.y = 0.95;            // высота бёдер
    root.add(pelvis);

    /* Torso pivot — вращение спины при ходьбе/реколе */
    const torsoPivot = new THREE.Group();
    pelvis.add(torsoPivot);

    /* Тело: грудь */
    const torsoMesh = makePart({
      sx: 0.62, sy: 0.85, sz: 0.36, color: teamColor(team),
      makeMat, addOutline, hitZone: "body", parent: torsoPivot,
    });
    torsoMesh.position.y = 0.43;

    /* Ремень/штаны верх */
    const beltMesh = makePart({
      sx: 0.62, sy: 0.16, sz: 0.38, color: BELT,
      makeMat, addOutline, hitZone: "body", parent: torsoPivot,
    });
    beltMesh.position.y = -0.02;

    /* Head pivot (для поворота головы) */
    const headPivot = new THREE.Group();
    headPivot.position.y = 0.95;
    torsoPivot.add(headPivot);

    const headMesh = makePart({
      sx: 0.34, sy: 0.34, sz: 0.34, color: SKIN,
      makeMat, addOutline, hitZone: "head", parent: headPivot,
    });
    headMesh.position.y = 0.17;

    /* Маска/балаклава (визуал) */
    const maskMesh = makePart({
      sx: 0.36, sy: 0.18, sz: 0.36, color: team === "CT" ? 0x202428 : 0x1a1212,
      makeMat, addOutline, hitZone: "head", parent: headPivot,
    });
    maskMesh.position.y = 0.10;

    /* Руки: левая и правая */
    const armL = new THREE.Group();
    armL.position.set(-0.42, 0.83, 0);
    torsoPivot.add(armL);
    const armLMesh = makePart({
      sx: 0.18, sy: 0.7, sz: 0.2, color: teamColor(team),
      makeMat, addOutline, hitZone: "limb", parent: armL,
    });
    armLMesh.position.y = -0.30;

    const armR = new THREE.Group();
    armR.position.set(0.42, 0.83, 0);
    torsoPivot.add(armR);
    const armRMesh = makePart({
      sx: 0.18, sy: 0.7, sz: 0.2, color: teamColor(team),
      makeMat, addOutline, hitZone: "limb", parent: armR,
    });
    armRMesh.position.y = -0.30;

    /* Hand pivot для оружия (на правой руке) */
    const weaponHand = new THREE.Group();
    weaponHand.position.set(0, -0.55, 0.12);
    armR.add(weaponHand);

    /* Ноги */
    const legL = new THREE.Group();
    legL.position.set(-0.16, 0, 0);
    pelvis.add(legL);
    const legLMesh = makePart({
      sx: 0.22, sy: 0.85, sz: 0.22, color: PANTS,
      makeMat, addOutline, hitZone: "limb", parent: legL,
    });
    legLMesh.position.y = -0.45;
    const bootL = makePart({
      sx: 0.24, sy: 0.14, sz: 0.30, color: BOOTS,
      makeMat, addOutline, hitZone: "limb", parent: legL,
    });
    bootL.position.set(0, -0.88, 0.04);

    const legR = new THREE.Group();
    legR.position.set(0.16, 0, 0);
    pelvis.add(legR);
    const legRMesh = makePart({
      sx: 0.22, sy: 0.85, sz: 0.22, color: PANTS,
      makeMat, addOutline, hitZone: "limb", parent: legR,
    });
    legRMesh.position.y = -0.45;
    const bootR = makePart({
      sx: 0.24, sy: 0.14, sz: 0.30, color: BOOTS,
      makeMat, addOutline, hitZone: "limb", parent: legR,
    });
    bootR.position.set(0, -0.88, 0.04);

    /* expose */
    this.model = root;
    this.root = pelvis;
    this.torso = torsoPivot;
    this.head = headPivot;
    this.armL = armL;
    this.armR = armR;
    this.legL = legL;
    this.legR = legR;
    this.weaponHand = weaponHand;

    this.headMesh = headMesh;
    this.torsoMesh = torsoMesh;
    this.beltMesh = beltMesh;
    this.armLMesh = armLMesh;
    this.armRMesh = armRMesh;
    this.legLMesh = legLMesh;
    this.legRMesh = legRMesh;
    this.bootL = bootL;
    this.bootR = bootR;

    /* anim state */
    this._t = 0;
    this._reloadT = 0;
    this._recoilT = 0;
    this._aimPitch = 0;
    this._aimYaw = 0;
    this._lastYaw = 0;
    this._leanT = 0;        // плавный наклон головы при сильном повороте
    this._dead = false;
  }

  /* Подвесить меш оружия на правую руку (передаётся weaponGroup). */
  attachWeapon(weaponGroup) {
    if (this.weapon) this.weaponHand.remove(this.weapon);
    this.weapon = weaponGroup;
    weaponGroup.rotation.set(0, Math.PI, 0);
    weaponGroup.position.set(0.0, -0.10, -0.05);
    this.weaponHand.add(weaponGroup);
  }

  /* Обновить анимацию.
       state.speed  — длина XZ-вектора скорости (m/s)
       state.aimYaw, state.aimPitch — куда смотрит игрок
       state.fire   — true в момент выстрела (одноразовый)
       state.reload — true пока идёт перезарядка
  */
  update(dt, state = {}) {
    if (this._dead) return;
    this._t += dt;

    /* Pitch: голова + торс наклоняются вверх/вниз вместе с прицелом */
    const pitch = state.aimPitch ?? 0;
    this.head.rotation.x = THREE.MathUtils.clamp(pitch * 0.45, -0.9, 0.9);
    this.torso.rotation.x = THREE.MathUtils.clamp(pitch * 0.22, -0.4, 0.4);

    /* Yaw: верхняя половина (торс) дополнительно поворачивается за прицелом */
    const yawDelta = (state.aimYaw ?? 0) - (state.bodyYaw ?? 0);
    this.torso.rotation.y = THREE.MathUtils.clamp(yawDelta, -1.0, 1.0);

    /* Плавный head-lean: если игрок резко повернул камеру, голова уходит в сторону */
    const turnRate = ((state.aimYaw ?? 0) - this._lastYaw);
    this._lastYaw = state.aimYaw ?? 0;
    this._leanT = THREE.MathUtils.lerp(this._leanT, THREE.MathUtils.clamp(turnRate * 4, -0.4, 0.4), 0.1);
    this.head.rotation.z = -this._leanT;

    /* Walk cycle: маятник руками и ногами по скорости */
    const sp = state.speed ?? 0;
    const phase = this._t * Math.max(2.0, sp * 2.5);
    const swing = Math.min(1, sp / 4) * 0.9;

    this.legL.rotation.x = Math.sin(phase) * swing;
    this.legR.rotation.x = Math.sin(phase + Math.PI) * swing;
    this.armL.rotation.x = Math.sin(phase + Math.PI) * swing * 0.7;
    // правая рука держит оружие — слабый swing
    this.armR.rotation.x = Math.sin(phase) * swing * 0.2 - 0.55;

    /* Idle bob */
    const bob = Math.sin(this._t * 5) * 0.02 + Math.sin(this._t * 1.6) * 0.005;
    this.root.position.y = 0.95 + bob;

    /* Reload — наклон правой руки вниз и обратно */
    if (state.reload) this._reloadT = Math.max(this._reloadT, 1.0);
    if (this._reloadT > 0) {
      const k = 1 - this._reloadT;            // 0..1 progression
      const a = Math.sin(k * Math.PI);        // up/down
      this.armR.rotation.x = -1.4 + a * -0.8;
      this.armL.rotation.x = -0.8 + a * -1.2;
      this._reloadT = Math.max(0, this._reloadT - dt * 0.7);
    }

    /* Recoil — мгновенный толчок руки + торса при выстреле */
    if (state.fire) this._recoilT = 0.18;
    if (this._recoilT > 0) {
      const k = this._recoilT / 0.18;
      this.armR.rotation.x -= k * 0.35;
      this.torso.rotation.x -= k * 0.06;
      this._recoilT = Math.max(0, this._recoilT - dt);
    }
  }

  /* Полностью развалить — для ragdoll-режима смерти.
     Возвращает массив "limb parts" с size, world-position и весом. */
  collectRagdollParts() {
    const parts = [];
    const collect = (mesh, name) => {
      if (!mesh) return;
      const p = new THREE.Vector3();
      const q = new THREE.Quaternion();
      mesh.getWorldPosition(p);
      mesh.getWorldQuaternion(q);
      parts.push({
        name,
        mesh,
        size: mesh.userData.partSize,
        pos: p,
        quat: q,
        hitZone: mesh.userData.hitZone,
      });
    };
    collect(this.headMesh, "head");
    collect(this.torsoMesh, "torso");
    collect(this.armLMesh, "armL");
    collect(this.armRMesh, "armR");
    collect(this.legLMesh, "legL");
    collect(this.legRMesh, "legR");
    return parts;
  }

  /* Скрыть весь обычный mesh — после того как ragdoll взял управление. */
  hideForRagdoll() {
    this._dead = true;
    this.model.visible = false;
  }

  /* Восстановить (для респауна). */
  revive() {
    this._dead = false;
    this.model.visible = true;
    this._reloadT = 0;
    this._recoilT = 0;
  }

  /* Удалить из сцены. */
  dispose(scene) {
    if (scene && this.model.parent === scene) scene.remove(this.model);
    this.model.traverse(o => {
      if (o.isMesh) {
        o.geometry?.dispose?.();
        o.material?.dispose?.();
      }
    });
  }
}

/* ============================================================
   makeWeapon — оружие, идёт в weaponHand персонажа
   ============================================================ */
export function makeWeapon(makeMat, addOutline) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.12, 0.16, 0.72),
    makeMat(0x1a1a1a, { bands: 2, rim: 0.5 })
  );
  addOutline(body, 0x000000, 0.05);

  const grip = new THREE.Mesh(
    new THREE.BoxGeometry(0.1, 0.22, 0.14),
    makeMat(0x2a2218, { bands: 2 })
  );
  grip.position.set(0, -0.18, 0.18);
  addOutline(grip);

  const sight = new THREE.Mesh(
    new THREE.BoxGeometry(0.04, 0.04, 0.16),
    makeMat(0x0a0a0a, { bands: 2 })
  );
  sight.position.set(0, 0.11, 0.04);

  const mag = new THREE.Mesh(
    new THREE.BoxGeometry(0.08, 0.18, 0.18),
    makeMat(0x141414, { bands: 2 })
  );
  mag.position.set(0, -0.20, 0.0);
  addOutline(mag);

  g.add(body, grip, sight, mag);
  g.userData = { muzzle: new THREE.Vector3(0, 0.03, -0.4) };
  return g;
}
