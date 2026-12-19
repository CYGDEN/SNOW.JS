/* SNOW — ходок по снегу: шаги, проваливание, следы, пыль, звук */
(function () {
  'use strict';

  const SNOW = window.SNOW = window.SNOW || {};

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  class Player {
    constructor(field, spray, camera, opts) {
      const o = opts || {};
      this.field = field;
      this.spray = spray;
      this.camRig = new SNOW.CameraRig(camera, o);

      this.x = o.x != null ? o.x : 0;
      this.z = o.z != null ? o.z : 6;
      this.vx = 0; this.vz = 0;
      this.y = 0; this.vy = 0;
      this.onGround = true;
      this.eye = o.eye != null ? o.eye : 1.66;
      this.radius = o.radius != null ? o.radius : 0.22;
      this.colliders = o.colliders ? o.colliders.slice() : [];

      this.sink = 0;

      this.side = 1;
      this.stepDist = 0;
      this.stepQueue = [];
      this.prevFoot = { x: this.x, z: this.z };
      this.time = 0;
      this.standTimer = 0;
      this.airTime = 0;

      this.keys = Object.create(null);
      this.audio = null;
      this.noiseBuf = null;
      this.footY = 0;
    }

    get yaw() { return this.camRig.yaw; }
    set yaw(v) { this.camRig.yaw = this.camRig.targetYaw = v; }
    get pitch() { return this.camRig.pitch; }
    set pitch(v) { this.camRig.pitch = this.camRig.targetPitch = v; }
    get camera() { return this.camRig.camera; }

    /* ------- звук ------- */
    initAudio() {
      if (this.audio) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        const ctx = new AC();
        this.audio = ctx;
        const len = Math.floor(ctx.sampleRate * 0.5);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        this.noiseBuf = buf;
      } catch (e) { /* без звука */ }
    }

    crunch(soft, side) {
      const ctx = this.audio;
      if (!ctx || ctx.state === 'suspended') return;
      const t = ctx.currentTime;
      const dur = 0.12 + soft * 0.11;

      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      src.playbackRate.value = 0.55 + Math.random() * 0.35 + soft * 0.25;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 0.8 + Math.random() * 0.5;
      bp.frequency.setValueAtTime(1500 + Math.random() * 700 - soft * 500, t);
      bp.frequency.exponentialRampToValueAtTime(380 + Math.random() * 120, t + dur);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass'; hp.frequency.value = 160;
      const g = ctx.createGain();
      const vol = 0.16 + soft * 0.24;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.010 + soft * 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(bp); bp.connect(hp); hp.connect(g); g.connect(ctx.destination);
      src.start(t); src.stop(t + dur + 0.03);

      // глухой "ух" веса тела
      const o = ctx.createOscillator();
      const og = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(92 - side * 6, t);
      o.frequency.exponentialRampToValueAtTime(42, t + 0.09);
      og.gain.setValueAtTime(0.0001, t);
      og.gain.exponentialRampToValueAtTime(0.10 + soft * 0.14, t + 0.008);
      og.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
      o.connect(og); og.connect(ctx.destination);
      o.start(t); o.stop(t + 0.13);
    }

    /* ------- локальная "мягкость" снега под точкой ------- */
    softnessAt(x, z) {
      const h = this.field.surface(x, z);
      const p = Math.max(this.field.packAt(x, z), 0.30);
      return clamp((1 - p * 0.92) * clamp(h / 0.30, 0, 1), 0, 1);
    }

    /* ------- шаг ------- */
    triggerStep(speed) {
      const fx = this.vx, fz = this.vz;
      const sp = Math.hypot(fx, fz);
      if (sp < 0.15) return;
      const ang = Math.atan2(fz, fx);
      const hx = Math.cos(ang), hz = Math.sin(ang);
      const soft = this.softnessAt(this.x, this.z);
      const strength = (0.062 + 0.070 * soft) * (0.85 + 0.25 * clamp(sp / 4, 0, 1));
      const speedScale = clamp(1.25 - sp * 0.07, 0.8, 1.25);
      this.side = -this.side;
      const side = this.side;

      const marks = [
        [0.000, -0.085, 0.42],
        [0.032, -0.030, 0.80],
        [0.070, 0.030, 1.00],
        [0.108, 0.085, 0.70]
      ];
      for (let i = 0; i < marks.length; i++) {
        const m = marks[i];
        this.stepQueue.push({
          at: this.time + m[0] * speedScale,
          x: this.x + hx * m[1] + this.vx * m[0] * speedScale,
          z: this.z + hz * m[1] + this.vz * m[0] * speedScale,
          dx: hx * m[1], dz: hz * m[1],
          ang, side,
          strength: strength * m[2],
          soft, major: i === 2
        });
      }

      if (soft > 0.12) {
        const dd = 0.026 * soft;
        this.field.stampSmear(this.prevFoot.x, this.prevFoot.z, this.x, this.z, 0.075, dd);
      }
      this.prevFoot.x = this.x; this.prevFoot.z = this.z;

      if (soft > 0.04) {
        const gy = this.field.surface(this.x, this.z);
        const power = (0.55 + soft * 0.85) * (0.7 + sp * 0.09);
        this.spray.burst(this.x - hx * 0.06, gy, this.z - hz * 0.06,
          -hx * 0.4, -hz * 0.4, power, Math.round(8 + soft * 20));
      }

      this.crunch(soft, side);

      const dip = (0.012 + soft * 0.030) * (0.6 + Math.min(1, sp / 3.5) * 0.6);
      this.camRig.addStepImpulse(dip, side, soft);
    }

    /* ------- основной апдейт ------- */
    update(dt, input) {
      dt = Math.min(dt, 0.05);
      this.time += dt;
      const f = this.field;

      // Если включена свободная камера — тело игрока стоит на месте, двигается только камера
      if (this.camRig.flyMode) {
        this.vx = 0;
        this.vz = 0;
        this.camRig.update(dt, {
          x: this.x,
          y: this.y,
          z: this.z,
          eye: this.eye,
          speed: 0,
          onGround: this.onGround,
          sprint: false,
          zoom: !!(input && input.zoom)
        }, input);
        return { soft: this.softnessAt(this.x, this.z), speed: 0 };
      }

      // --- желаемое направление ---
      let fwd = 0, str = 0;
      if (input) {
        if (input.keys['KeyW'] || input.keys['ArrowUp']) fwd += 1;
        if (input.keys['KeyS'] || input.keys['ArrowDown']) fwd -= 1;
        if (input.keys['KeyD'] || input.keys['ArrowRight']) str += 1;
        if (input.keys['KeyA'] || input.keys['ArrowLeft']) str -= 1;
      }

      const yaw = this.camRig.yaw;
      const sinY = Math.sin(yaw), cosY = Math.cos(yaw);
      let wx = -sinY * fwd + cosY * str;
      let wz = -cosY * fwd - sinY * str;
      const wl = Math.hypot(wx, wz);
      if (wl > 0.0001) { wx /= wl; wz /= wl; }

      const softHere = this.softnessAt(this.x, this.z);
      const sprint = !!(input && (input.keys['ShiftLeft'] || input.keys['ShiftRight']) && fwd > 0 && !input.zoom);
      const maxSpeed = (sprint ? 5.1 : 3.05) * (1 - 0.34 * softHere);
      const targetVx = wx * maxSpeed, targetVz = wz * maxSpeed;
      const accel = this.onGround ? (wl > 0 ? 11 : 14) : 2.2;
      const k = 1 - Math.exp(-accel * dt);
      this.vx += (targetVx - this.vx) * k;
      this.vz += (targetVz - this.vz) * k;

      const sp = Math.hypot(this.vx, this.vz);

      // --- перемещение ---
      this.x += this.vx * dt;
      this.z += this.vz * dt;
      const lim = f.size * 0.5 - 2.2;
      if (this.x < -lim) { this.x = -lim; this.vx = Math.max(0, this.vx); }
      if (this.x > lim) { this.x = lim; this.vx = Math.min(0, this.vx); }
      if (this.z < -lim) { this.z = -lim; this.vz = Math.max(0, this.vz); }
      if (this.z > lim) { this.z = lim; this.vz = Math.min(0, this.vz); }

      // --- столкновение с круглыми препятствиями ---
      for (let i = 0; i < this.colliders.length; i++) {
        const c = this.colliders[i];
        const dx = this.x - c.x, dz = this.z - c.z;
        const minD = c.radius + this.radius;
        const d2 = dx * dx + dz * dz;
        if (d2 < minD * minD) {
          let d = Math.sqrt(d2), nx, nz;
          if (d < 0.0001) { d = 1; nx = 1; nz = 0; } else { nx = dx / d; nz = dz / d; }
          this.x = c.x + nx * minD;
          this.z = c.z + nz * minD;
          const vn = this.vx * nx + this.vz * nz;
          if (vn < 0) { this.vx -= vn * nx; this.vz -= vn * nz; }
        }
      }

      // --- контакт с рыхлым снегом: проваливание ---
      const hHere = f.surface(this.x, this.z);
      const packHere = f.packAt(this.x, this.z);
      const sinkMax = 0.19;
      const sinkTarget = this.onGround ? Math.min(Math.max(0, hHere - 0.02), sinkMax) * Math.pow(1 - packHere, 1.4) : 0;
      this.sink += (sinkTarget - this.sink) * (1 - Math.exp(-9 * dt));

      const groundY = hHere - this.sink;

      // --- прыжок ---
      if (input && input.jump && this.onGround && this.sink < 0.25) {
        this.onGround = false;
        this.vy = 3.55 - softHere * 0.45;
        this.airTime = 0;
        input.jump = false;
        this.field.stampSoft(this.x, this.z, 0.15, 0.018 * softHere);
        if (softHere > 0.1) {
          this.spray.burst(this.x, hHere, this.z, 0, 0, 0.5 + softHere * 0.5, 14);
          this.crunch(softHere * 0.7, this.side);
        }
        this.camRig.addJumpImpulse(0.55);
      }

      if (!this.onGround) {
        this.airTime += dt;
        this.vy -= 8.6 * dt;
        this.y += this.vy * dt;
        this.sink *= Math.exp(-8 * dt);
        if (this.y <= groundY && this.vy < 0) {
          this.y = groundY;
          this.onGround = true;
          const impact = clamp(-this.vy / 4.2, 0.15, 1.3);
          const soft = this.softnessAt(this.x, this.z);
          const dark = (0.055 + 0.085 * soft) * impact;
          f.stampCrater(this.x, this.z, 0.17 + 0.06 * soft, dark);
          if (soft > 0.05) {
            this.spray.burst(this.x, groundY + 0.02, this.z, this.vx * 0.1, this.vz * 0.1,
              0.7 + 0.8 * impact * (0.5 + soft), Math.round(16 + 16 * impact));
          }
          this.crunch(soft, 0);
          this.camRig.addLandImpulse(impact, soft);
          this.vy = 0;
        }
      } else {
        this.y += (groundY - this.y) * (1 - Math.exp(-22 * dt));
      }

      // --- шаги ---
      if (this.onGround && sp > 0.2) {
        const softNow = this.softnessAt(this.x, this.z);
        const stride = 0.60 + 0.20 * (1 - softNow) + sp * 0.045;
        this.stepDist += sp * dt;
        if (this.stepDist >= stride) {
          this.stepDist -= stride;
          this.triggerStep(sp);
        }
      } else {
        this.stepDist *= Math.exp(-4 * dt);
      }

      // --- очередь отпечатков ---
      for (let i = this.stepQueue.length - 1; i >= 0; i--) {
        const s = this.stepQueue[i];
        if (this.time >= s.at) {
          f.stampFoot(s.x, s.z, s.ang, s.side, s.strength);
          if (s.major && s.soft > 0.3) {
            const gy = f.surface(s.x, s.z);
            this.spray.burst(s.x, gy + 0.01, s.z,
              Math.cos(s.ang) * 0.25, Math.sin(s.ang) * 0.25,
              0.28 + s.soft * 0.25, 4);
          }
          this.stepQueue.splice(i, 1);
        }
      }

      // --- стоим на месте: снег под ногами постепенно утаптывается ---
      if (this.onGround) {
        this.standTimer += dt;
        if (this.standTimer > 0.16) {
          this.standTimer = 0;
          const soft = this.softnessAt(this.x, this.z);
          if (soft > 0.15) {
            f.stampSoft(this.x - 0.09, this.z, 0.085, 0.010 * soft);
            f.stampSoft(this.x + 0.09, this.z, 0.085, 0.010 * soft);
          }
        }
      }

      // --- обновление камеры ---
      this.camRig.update(dt, {
        x: this.x,
        y: this.y,
        z: this.z,
        eye: this.eye,
        speed: sp,
        onGround: this.onGround,
        sprint: sprint,
        zoom: !!(input && input.zoom)
      }, input);

      return { soft: softHere, speed: sp };
    }

    addLook(dx, dy, sens) {
      this.camRig.addLook(dx, dy, sens);
    }
  }

  SNOW.Player = Player;
})();

