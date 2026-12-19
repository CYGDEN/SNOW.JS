/* SNOW — контроллер камеры: микро-плавность мыши, зум, динамический FOV, пружины и Fly-режим */
(function () {
  'use strict';

  const SNOW = window.SNOW = window.SNOW || {};

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  class CameraRig {
    constructor(camera, opts) {
      const o = opts || {};
      this.camera = camera;

      // Целевые и текущие углы обзора
      this.targetYaw = o.yaw != null ? o.yaw : Math.PI;
      this.targetPitch = o.pitch != null ? o.pitch : -0.08;
      this.yaw = this.targetYaw;
      this.pitch = this.targetPitch;

      // Буфер микро-сглаживания сырого ввода мыши
      this.rawDx = 0;
      this.rawDy = 0;
      this.smoothDx = 0;
      this.smoothDy = 0;

      // Параметры плавности
      this.lookSmooth = o.lookSmooth != null ? o.lookSmooth : 34;
      this.microFilter = o.microFilter != null ? o.microFilter : 0.45;

      // Динамический FOV и зум (приближение на ПКМ)
      this.baseFov = o.baseFov != null ? o.baseFov : (camera.fov || 74);
      this.sprintFovAdd = o.sprintFovAdd != null ? o.sprintFovAdd : 7.5;
      this.zoomFov = o.zoomFov != null ? o.zoomFov : 44;
      this.currentFov = this.baseFov;
      this.fovChanged = false;

      // Свободная камера (Fly-режим по клавише F)
      this.flyMode = false;
      this.flySpeed = o.flySpeed != null ? o.flySpeed : 9.0;
      this.flyPos = new THREE.Vector3();
      this.flyVel = new THREE.Vector3();

      // Пружины тела (шаги, приземление, крен)
      this.bob = 0;  this.bobVel = 0;
      this.sway = 0; this.swayVel = 0;
      this.roll = 0; this.rollVel = 0;

      // Микро-наклон камеры от поворота головы
      this.lookRoll = 0;
      this.time = 0;
    }

    /* Переключение режима свободной камеры */
    toggleFly(playerState) {
      this.flyMode = !this.flyMode;
      if (this.flyMode) {
        this.flyPos.set(playerState.x, playerState.y + playerState.eye, playerState.z);
        this.flyVel.set(0, 0, 0);
      }
      return this.flyMode;
    }

    /* Накопление сырых дельт мыши с учётом текущего зума */
    addLook(dx, dy, sens) {
      const zoomScale = this.currentFov / this.baseFov;
      this.rawDx += dx * sens * zoomScale;
      this.rawDy += dy * sens * zoomScale;
    }

    /* Импульсы от движений игрока */
    addStepImpulse(dip, side, soft) {
      this.bobVel -= dip * 44;
      this.swayVel += side * (0.55 + soft * 0.55);
      this.rollVel += side * (0.55 + soft * 0.65);
    }

    addJumpImpulse(vel) {
      this.bobVel += vel;
    }

    addLandImpulse(impact, soft) {
      this.bobVel -= 0.6 * impact + soft * 0.25;
    }

    /* Обновление каждый кадр */
    update(dt, state, input) {
      dt = Math.min(dt, 0.05);
      this.time += dt;
      this.fovChanged = false;

      // 1. Микро-фильтрация ввода мыши
      this.smoothDx += (this.rawDx - this.smoothDx) * this.microFilter;
      this.smoothDy += (this.rawDy - this.smoothDy) * this.microFilter;
      this.rawDx -= this.smoothDx;
      this.rawDy -= this.smoothDy;

      this.targetYaw -= this.smoothDx;
      this.targetPitch = clamp(this.targetPitch - this.smoothDy, -1.48, 1.48);

      // 2. Плавная интерполяция углов
      const lookK = 1 - Math.exp(-this.lookSmooth * dt);
      const prevYaw = this.yaw;
      this.yaw += (this.targetYaw - this.yaw) * lookK;
      this.pitch += (this.targetPitch - this.pitch) * lookK;

      // Микро-крен при резком повороте
      const yawSpeed = (this.yaw - prevYaw) / Math.max(dt, 0.0001);
      const targetLookRoll = clamp(-yawSpeed * 0.004, -0.025, 0.025);
      this.lookRoll += (targetLookRoll - this.lookRoll) * (1 - Math.exp(-14 * dt));

      // 3. Расчёт целевого FOV (зум приоритетнее спринта)
      let targetFov = this.baseFov;
      if (state.zoom) {
        targetFov = this.zoomFov;
      } else if (state.sprint && !this.flyMode) {
        const speedRatio = clamp((state.speed - 2.8) / 2.3, 0, 1);
        targetFov = this.baseFov + this.sprintFovAdd * speedRatio;
      }

      if (Math.abs(this.currentFov - targetFov) > 0.01) {
        this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-10 * dt));
        if (this.camera.fov !== undefined) {
          this.camera.fov = this.currentFov;
          if (typeof this.camera.updateProjectionMatrix === 'function') {
            this.camera.updateProjectionMatrix();
          }
          this.fovChanged = true;
        }
      }

      const cam = this.camera;
      cam.rotation.order = 'YXZ';
      cam.rotation.y = this.yaw;
      cam.rotation.x = this.pitch;

      // 4. Режим свободной камеры (Fly)
      if (this.flyMode) {
        let fwd = 0, str = 0, up = 0;
        if (input && input.keys) {
          if (input.keys['KeyW'] || input.keys['ArrowUp']) fwd += 1;
          if (input.keys['KeyS'] || input.keys['ArrowDown']) fwd -= 1;
          if (input.keys['KeyD'] || input.keys['ArrowRight']) str += 1;
          if (input.keys['KeyA'] || input.keys['ArrowLeft']) str -= 1;
          if (input.keys['Space'] || input.keys['KeyE']) up += 1;
          if (input.keys['KeyC'] || input.keys['ControlLeft']) up -= 1;
        }
        const sprintMul = (input && input.keys && (input.keys['ShiftLeft'] || input.keys['ShiftRight'])) ? 2.4 : 1.0;

        // Направление взгляда в 3D
        const sinY = Math.sin(this.yaw), cosY = Math.cos(this.yaw);
        const cosP = Math.cos(this.pitch), sinP = Math.sin(this.pitch);

        const dirX = -sinY * cosP * fwd + cosY * str;
        const dirY = sinP * fwd + up;
        const dirZ = -cosY * cosP * fwd - sinY * str;

        const len = Math.hypot(dirX, dirY, dirZ);
        const speed = this.flySpeed * sprintMul;
        const tx = len > 0.001 ? (dirX / len) * speed : 0;
        const ty = len > 0.001 ? (dirY / len) * speed : 0;
        const tz = len > 0.001 ? (dirZ / len) * speed : 0;

        const fk = 1 - Math.exp(-10 * dt);
        this.flyVel.x += (tx - this.flyVel.x) * fk;
        this.flyVel.y += (ty - this.flyVel.y) * fk;
        this.flyVel.z += (tz - this.flyVel.z) * fk;

        this.flyPos.addScaledVector(this.flyVel, dt);
        cam.position.copy(this.flyPos);
        cam.rotation.z = this.lookRoll;
        return;
      }

      // 5. Физика пружинок шага (обычный режим ходьбы)
      const spring = (val, vel, kk, cc) => {
        const a = -kk * val - cc * vel;
        return [val + (vel + a * dt) * dt, vel + a * dt];
      };
      [this.bob, this.bobVel] = spring(this.bob, this.bobVel, 150, 17);
      [this.sway, this.swayVel] = spring(this.sway, this.swayVel, 90, 12);
      [this.roll, this.rollVel] = spring(this.roll, this.rollVel, 90, 11);

      const walkBob = state.onGround
        ? Math.sin(this.time * 9.2) * 0.006 * Math.min(1, state.speed / 3)
        : 0;

      const sinY = Math.sin(this.yaw);
      const cosY = Math.cos(this.yaw);

      cam.position.set(
        state.x + cosY * this.sway * 0.02,
        state.y + state.eye + this.bob + walkBob,
        state.z - sinY * this.sway * 0.02
      );
      cam.rotation.z = this.roll * 0.02 + this.lookRoll;
    }
  }

  SNOW.CameraRig = CameraRig;
})();

