/* =================================================================
 * ai_bots.js
 * Простая state-машина для ботов CT/T.
 * Уровни:
 *   easy   — медленные, плохая точность, большие задержки
 *   medium — быстрее, иногда промахивается
 *   hard   — быстрая реакция, прячется за укрытиями, кооперация
 *
 * BotManager управляет:
 *   - спавном ботов по командам
 *   - линией зрения / стрельбой по игроку
 *   - респауном после смерти раунда
 * ================================================================= */

import * as THREE from "three";

const DIFF_PRESETS = {
  easy:   { reaction: 1.2,  accuracy: 0.45, fireRate: 0.55, moveSpeed: 2.2, sight: 18, dmg: 12 },
  medium: { reaction: 0.55, accuracy: 0.72, fireRate: 0.30, moveSpeed: 3.2, sight: 26, dmg: 22 },
  hard:   { reaction: 0.18, accuracy: 0.92, fireRate: 0.15, moveSpeed: 4.2, sight: 36, dmg: 33 },
};

const STATES = {
  IDLE:   "IDLE",
  PATROL: "PATROL",
  CHASE:  "CHASE",
  FIGHT:  "FIGHT",
  COVER:  "COVER",
  PLANT:  "PLANT",
  DEFUSE: "DEFUSE",
  DEAD:   "DEAD",
};

let _id = 0;

export class Bot {
  constructor({ team, scene, model, walls, preset, mgr }) {
    this.id = ++_id;
    this.team = team;       // "CT" | "T"
    this.hp = 100;
    this.alive = true;
    this.scene = scene;
    this.walls = walls;
    this.preset = preset;
    this.mgr = mgr;
    this.state = STATES.PATROL;
    this.target = null;
    this.path = null;
    this.lastSeen = 0;
    this.nextFire = 0;
    this.reactionTimer = 0;
    this.coverPoint = null;

    this.model = model;
    this.model.userData = { bot: this, team };
    // подставим userData.botRoot на все дочерние меши (для raycast)
    this.model.traverse((o) => { if (o.isMesh) o.userData.botRoot = this.model; });

    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.yaw = Math.random() * Math.PI * 2;
    this.wanderTarget = null;
    this.wanderTimer = 0;
  }

  setPos(v) {
    this.position.copy(v);
    this.position.y = 0;
    this.model.position.copy(this.position);
  }

  /* === ОСНОВНОЙ TICK === */
  update(dt, ctx) {
    if (!this.alive) return;

    // 1. ищем цель
    const enemy = this._findEnemy(ctx);
    if (enemy && this._canSee(enemy.position, ctx)) {
      this.target = enemy;
      this.lastSeen = performance.now();
      if (this.state !== STATES.FIGHT && this.state !== STATES.COVER) {
        this.reactionTimer = this.preset.reaction;
        this.state = STATES.FIGHT;
      }
    } else if (this.target && performance.now() - this.lastSeen > 4000) {
      this.target = null;
      this.state = STATES.PATROL;
    }

    // 2. поведение
    switch (this.state) {
      case STATES.PATROL: this._patrol(dt, ctx); break;
      case STATES.FIGHT:  this._fight(dt, ctx); break;
      case STATES.COVER:  this._cover(dt, ctx); break;
      case STATES.CHASE:  this._chase(dt, ctx); break;
    }

    // 3. apply move
    this._applyMove(dt);
    this.model.rotation.y = this.yaw;
  }

  _findEnemy(ctx) {
    // игрок враг, если разная команда
    if (ctx.player && ctx.player.alive && ctx.player.team !== this.team) return ctx.player;
    // другие боты противоположной команды
    for (const b of this.mgr.bots) {
      if (b !== this && b.alive && b.team !== this.team) return b;
    }
    return null;
  }

  _canSee(pos, ctx) {
    const eye = this.position.clone(); eye.y = 1.55;
    const tgt = pos.clone(); tgt.y = 1.55;
    const dist = eye.distanceTo(tgt);
    if (dist > this.preset.sight) return false;
    const dir = tgt.sub(eye).normalize();
    const ray = new THREE.Ray(eye, dir);
    for (const wall of ctx.walls) {
      const hit = ray.intersectBox(wall, new THREE.Vector3());
      if (hit && eye.distanceTo(hit) < dist) return false;
    }
    return true;
  }

  _patrol(dt, ctx) {
    this.wanderTimer -= dt;
    if (!this.wanderTarget || this.wanderTimer <= 0 || this.position.distanceTo(this.wanderTarget) < 1.5) {
      // выбрать новую цель — спавны противника или bombsite
      const sites = ctx.sites ? [ctx.sites.A, ctx.sites.B] : [];
      const pool = sites.length ? sites : [new THREE.Vector3(0,0,0)];
      this.wanderTarget = pool[Math.floor(Math.random() * pool.length)].clone();
      this.wanderTarget.x += (Math.random() - 0.5) * 6;
      this.wanderTarget.z += (Math.random() - 0.5) * 6;
      this.wanderTimer = 3 + Math.random() * 4;
    }
    this._moveTowards(this.wanderTarget, this.preset.moveSpeed * 0.7, dt);
  }

  _fight(dt, ctx) {
    if (!this.target) { this.state = STATES.PATROL; return; }
    const tpos = this.target.position;
    const dist = this.position.distanceTo(tpos);

    // повернуться к цели
    const dx = tpos.x - this.position.x, dz = tpos.z - this.position.z;
    const wantedYaw = Math.atan2(-dx, -dz);
    this.yaw = this._lerpAngle(this.yaw, wantedYaw, dt * (this.preset === DIFF_PRESETS.hard ? 8 : 4));

    // если близко — стрейф, если далеко — приблизиться
    if (dist > 14) {
      this._moveTowards(tpos, this.preset.moveSpeed, dt);
    } else {
      // лёгкий стрейф
      const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
      const sgn = (Math.floor(performance.now() / 700) % 2 === 0) ? 1 : -1;
      this._moveDir(right.multiplyScalar(sgn), this.preset.moveSpeed * 0.8, dt);
    }

    // стрельба
    this.reactionTimer -= dt;
    if (this.reactionTimer > 0) return;

    if (performance.now() / 1000 > this.nextFire && this._canSee(tpos, ctx)) {
      this.nextFire = performance.now() / 1000 + this.preset.fireRate;
      this._fire(ctx);
    }

    // hard переходит в cover при низком HP
    if (this.preset === DIFF_PRESETS.hard && this.hp < 40) {
      this.state = STATES.COVER;
      this._chooseCover(ctx);
    }
  }

  _chooseCover(ctx) {
    // ищем ближайший wall-aabb и идём за него
    let best = null, bestDist = Infinity;
    for (const w of ctx.walls) {
      const c = new THREE.Vector3(); w.getCenter(c);
      const d = c.distanceTo(this.position);
      if (d < bestDist && d > 1.5 && d < 14) { bestDist = d; best = c; }
    }
    this.coverPoint = best || this.position.clone();
  }

  _cover(dt, ctx) {
    if (!this.coverPoint) { this.state = STATES.FIGHT; return; }
    this._moveTowards(this.coverPoint, this.preset.moveSpeed, dt);
    if (this.position.distanceTo(this.coverPoint) < 1.2) {
      // подождать и снова в бой
      this.hp = Math.min(100, this.hp + 8 * dt); // регенерация (для hard‑ботов)
      if (this.hp > 70) this.state = STATES.FIGHT;
    }
  }

  _chase(dt, ctx) {
    if (!this.target) { this.state = STATES.PATROL; return; }
    this._moveTowards(this.target.position, this.preset.moveSpeed, dt);
  }

  _fire(ctx) {
    const origin = this.position.clone(); origin.y = 1.55;
    const tpos = this.target.position.clone(); tpos.y = 1.55;
    const dir = tpos.sub(origin).normalize();

    // accuracy: добавим случайный угол
    const miss = (1.0 - this.preset.accuracy) * 0.18;
    dir.x += (Math.random() - 0.5) * miss;
    dir.y += (Math.random() - 0.5) * miss * 0.3;
    dir.z += (Math.random() - 0.5) * miss;
    dir.normalize();

    // проверяем попал ли по игроку
    if (this.target.takeHit) {
      // считаем «по-настоящему»: рейкаст
      const ray = new THREE.Raycaster(origin, dir, 0.5, 80);
      const wallHit = this._raycastWalls(ray, ctx);
      const dist = origin.distanceTo(this.target.position);
      const playerBox = new THREE.Box3(
        new THREE.Vector3(this.target.position.x - 0.4, 0, this.target.position.z - 0.4),
        new THREE.Vector3(this.target.position.x + 0.4, 1.9, this.target.position.z + 0.4),
      );
      const playerHit = ray.ray.intersectBox(playerBox, new THREE.Vector3());
      if (playerHit && (!wallHit || origin.distanceTo(playerHit) < origin.distanceTo(wallHit))) {
        // hit
        ctx && this.mgr.onBotShootPlayer?.(this.preset.dmg, this);
      }
    }

    // визуальный tracer
    const endPoint = origin.clone().add(dir.clone().multiplyScalar(40));
    this.mgr.onShot?.(origin, dir, endPoint);
  }

  _raycastWalls(ray, ctx) {
    let best = null, bestDist = Infinity;
    for (const w of ctx.walls) {
      const hit = ray.ray.intersectBox(w, new THREE.Vector3());
      if (hit) {
        const d = ray.ray.origin.distanceTo(hit);
        if (d < bestDist) { bestDist = d; best = hit; }
      }
    }
    return best;
  }

  _moveTowards(target, speed, dt) {
    const dir = new THREE.Vector3().subVectors(target, this.position);
    dir.y = 0;
    if (dir.lengthSq() < 0.001) return;
    dir.normalize();
    // повернуться лицом
    const wantedYaw = Math.atan2(-dir.x, -dir.z);
    this.yaw = this._lerpAngle(this.yaw, wantedYaw, dt * 6);
    this._moveDir(dir, speed, dt);
  }

  _moveDir(dir, speed, dt) {
    const next = this.position.clone().addScaledVector(dir, speed * dt);
    next.y = 0;
    const pbox = new THREE.Box3(
      new THREE.Vector3(next.x - 0.3, 0.1, next.z - 0.3),
      new THREE.Vector3(next.x + 0.3, 1.8, next.z + 0.3),
    );
    for (const w of this.walls) if (w.intersectsBox(pbox)) return;
    this.position.copy(next);
  }

  _applyMove(dt) {
    this.model.position.copy(this.position);
  }

  _lerpAngle(a, b, t) {
    let d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return a + d * Math.min(1, t);
  }

  takeHit(dmg, by) {
    if (!this.alive) return;
    this.hp -= dmg;
    if (this.hp <= 0) {
      this.alive = false;
      this.state = STATES.DEAD;
      this.model.visible = false;
      if (by) by.kills = (by.kills || 0) + 1;
    } else if (this.preset === DIFF_PRESETS.hard && this.hp < 40) {
      this.state = STATES.COVER;
    }
  }

  respawn(spawnPos) {
    this.hp = 100;
    this.alive = true;
    this.model.visible = true;
    this.state = STATES.PATROL;
    this.target = null;
    this.setPos(spawnPos);
  }
}

/* ============================================================
   BotManager
   ============================================================ */
export class BotManager {
  constructor(opts) {
    this.opts = opts;
    this.scene = opts.scene;
    this.walls = opts.walls;
    this.spawns = opts.spawns;
    this.sites = opts.sites;
    this.makeCharacter = opts.makeCharacter;
    this.onShot = opts.onShot;
    this.onBotShootPlayer = opts.onBotShootPlayer;
    this.TEAM = opts.teams;
    this.bots = [];
    this.preset = DIFF_PRESETS[opts.difficulty || "medium"];
  }

  setDifficulty(d) {
    this.preset = DIFF_PRESETS[d] || DIFF_PRESETS.medium;
    for (const b of this.bots) b.preset = this.preset;
  }

  spawn(count = 6) {
    const half = Math.ceil(count / 2);
    for (let i = 0; i < half; i++)         this._spawnOne(this.TEAM.CT, i);
    for (let i = 0; i < count - half; i++) this._spawnOne(this.TEAM.T,  i);
  }

  _spawnOne(team, idx) {
    const model = this.makeCharacter(team);
    const bot = new Bot({
      team, scene: this.scene, model,
      walls: this.walls, preset: this.preset, mgr: this,
    });
    const spawns = this.spawns[team];
    const sp = spawns[idx % spawns.length].clone();
    sp.x += (Math.random() - 0.5) * 2;
    sp.z += (Math.random() - 0.5) * 2;
    bot.setPos(sp);
    this.bots.push(bot);
    this.scene.add(model);
  }

  update(dt, ctx) {
    for (const b of this.bots) {
      b.update(dt, { ...ctx, walls: this.walls });
    }
  }

  /* список мешей для рейкаста от игрока */
  getHitMeshes() {
    const out = [];
    for (const b of this.bots) if (b.alive) out.push(b.model);
    return out;
  }

  respawnAll() {
    for (const b of this.bots) {
      const spawns = this.spawns[b.team];
      const sp = spawns[Math.floor(Math.random() * spawns.length)].clone();
      b.respawn(sp);
    }
  }

  dispose() {
    for (const b of this.bots) this.scene.remove(b.model);
    this.bots = [];
  }
}
