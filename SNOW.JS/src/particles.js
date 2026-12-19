/* SNOW — снегопад (GPU-частицы) и снежная пыль из-под ботинка (CPU).
   Частицы сами подсвечиваются у фонаря: вдали — холодные и тусклые,
   в луче — тёплые и яркие. */
(function () {
  'use strict';

  const SNOW = window.SNOW = window.SNOW || {};

  function rawColor(arr, fallback) {
    const a = arr || fallback;
    return new THREE.Color().setRGB(a[0], a[1], a[2]);
  }

  /* ------------------------------------------------------------------ */
  /*  Падающий снег: точки живут в шейдере, CPU их не трогает.          */
  /*  Плотная коробка вокруг камеры + заворачивание по модулю.           */
  /* ------------------------------------------------------------------ */
  class Snowfall {
    /* opts: lamp (lamppost.uniforms), radius, height, wind, fallSpeed, size, coldColor, warmColor */
    constructor(count, opts) {
      const o = opts || {};
      const lamp = o.lamp || null;

      this.count = count || o.count || 22000;
      this.radius = o.radius || 13;     // полуширина коробки вокруг камеры, м
      this.height = o.height || 15;     // высота слоя, м
      this.time = 0;

      const wind = o.wind || [1.05, 0.42];
      const n = this.count;
      const pos = new Float32Array(n * 3);
      const seed = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        pos[i * 3] = Math.random();
        pos[i * 3 + 1] = Math.random();
        pos[i * 3 + 2] = Math.random();
        seed[i * 3] = Math.random();
        seed[i * 3 + 1] = Math.random();
        seed[i * 3 + 2] = Math.random();
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

      this.uniforms = {
        uTime: { value: 0 },
        uCenter: { value: new THREE.Vector3() },
        uWind: { value: new THREE.Vector2(wind[0], wind[1]) },  // м/с
        uFall: { value: o.fallSpeed != null ? o.fallSpeed : 1.15 }, // м/с
        uSize: { value: o.size != null ? o.size : 0.030 },          // м
        uScale: { value: 900 },
        uBox: { value: new THREE.Vector2(this.radius, this.height) },

        uLampPos: lamp ? lamp.uLampPos : { value: new THREE.Vector3(0, -1000, 0) },
        uLampColor: lamp ? lamp.uLampColor : { value: new THREE.Color(1.0, 0.68, 0.38) },
        uLampIntensity: lamp ? lamp.uLampIntensity : { value: 0.0 },
        uLampRange: lamp ? lamp.uLampRange : { value: 1.0 },
        uColdColor: { value: rawColor(o.coldColor, [0.50, 0.60, 0.80]) },
        uWarmColor: { value: rawColor(o.warmColor, [1.0, 0.84, 0.60]) }
      };

      const mat = new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        vertexShader: `
          attribute vec3 aSeed;
          uniform float uTime, uFall, uSize, uScale, uLampIntensity, uLampRange;
          uniform vec3 uCenter, uLampPos, uLampColor, uColdColor, uWarmColor;
          uniform vec2 uWind, uBox;
          varying float vA;
          varying vec3 vColor;

          void main() {
            float R = uBox.x;
            float H = uBox.y;

            // падение: вертикаль свёрнута в кольцо высотой H
            float speed = uFall * (0.65 + aSeed.x * 1.05);
            float y = mod(position.y * H - uTime * speed, H);

            // ветер + собственное покачивание снежинки
            float drift = 0.7 + aSeed.y * 0.6;
            float x = position.x * 2.0 * R + uTime * uWind.x * drift;
            float z = position.z * 2.0 * R + uTime * uWind.y * drift;
            x += sin(uTime * (0.5 + aSeed.z * 0.9) + aSeed.x * 37.0) * 0.30;
            z += cos(uTime * (0.4 + aSeed.z * 0.8) + aSeed.y * 23.0) * 0.30;

            // заворачиваем коробку вокруг камеры
            vec3 rel;
            rel.x = mod(x - uCenter.x + R, 2.0 * R) - R;
            rel.z = mod(z - uCenter.z + R, 2.0 * R) - R;
            rel.y = y - H * 0.35;

            vec3 wp = vec3(uCenter.x + rel.x, uCenter.y + rel.y, uCenter.z + rel.z);

            vec4 mv = viewMatrix * vec4(wp, 1.0);
            gl_Position = projectionMatrix * mv;

            float d = max(-mv.z, 0.1);
            float px = uSize * (0.55 + aSeed.y * 0.9) * uScale / d;
            gl_PointSize = clamp(px, 1.0, 8.0);

            float edge = 1.0 - smoothstep(R * 0.72, R, length(rel.xz));
            float nearFade = smoothstep(0.45, 1.5, d);

            // свет фонаря на снежинке: чем ближе к плафону, тем теплее
            float dl = length(uLampPos - wp);
            float fall = pow(clamp(1.0 - dl / max(uLampRange, 0.001), 0.0, 1.0), 1.7)
                       / (1.0 + 0.08 * dl * dl);
            float glow = clamp(fall * uLampIntensity * 1.55, 0.0, 1.0);

            vec3 cold = uColdColor * (0.55 + 0.45 * aSeed.z);
            vec3 warm = mix(uWarmColor, uLampColor, 0.25);
            vColor = mix(cold, warm, glow);
            vA = edge * nearFade * (0.55 + 0.45 * aSeed.z) * mix(0.28, 1.0, glow);
          }
        `,
        fragmentShader: `
          precision highp float;
          varying float vA;
          varying vec3 vColor;
          void main() {
            vec2 c = gl_PointCoord - 0.5;
            float a = smoothstep(0.5, 0.12, length(c));
            if (a * vA < 0.012) discard;
            gl_FragColor = vec4(vColor, a * vA * 0.92);
          }
        `
      });

      this.points = new THREE.Points(geo, mat);
      this.points.frustumCulled = false;
      this.points.renderOrder = 5;
    }

    update(dt, camPos) {
      this.time += dt;
      this.uniforms.uTime.value = this.time;
      this.uniforms.uCenter.value.copy(camPos);
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Снежная пыль из-под ног                                            */
  /* ------------------------------------------------------------------ */
  class Spray {
    /* opts: lamp (lamppost.uniforms), coldColor, warmColor */
    constructor(max, opts) {
      const o = opts || {};
      const lamp = o.lamp || null;

      this.max = max || o.max || 800;
      this.n = 0;
      this.pos = new Float32Array(this.max * 3);
      this.vel = new Float32Array(this.max * 3);
      this.life = new Float32Array(this.max);
      this.maxLife = new Float32Array(this.max);
      this.size = new Float32Array(this.max);
      this.alpha = new Float32Array(this.max);

      const geo = new THREE.BufferGeometry();
      this.aPos = new THREE.BufferAttribute(this.pos, 3);
      this.aSize = new THREE.BufferAttribute(this.size, 1);
      this.aAlpha = new THREE.BufferAttribute(this.alpha, 1);
      geo.setAttribute('position', this.aPos);
      geo.setAttribute('aSize', this.aSize);
      geo.setAttribute('aAlpha', this.aAlpha);
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

      this.uniforms = {
        uScale: { value: 900 },
        uLampPos: lamp ? lamp.uLampPos : { value: new THREE.Vector3(0, -1000, 0) },
        uLampColor: lamp ? lamp.uLampColor : { value: new THREE.Color(1.0, 0.68, 0.38) },
        uLampIntensity: lamp ? lamp.uLampIntensity : { value: 0.0 },
        uLampRange: lamp ? lamp.uLampRange : { value: 1.0 },
        uColdColor: { value: rawColor(o.coldColor, [0.26, 0.34, 0.52]) },
        uWarmColor: { value: rawColor(o.warmColor, [1.0, 0.86, 0.66]) }
      };

      const mat = new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        transparent: true,
        depthWrite: false,
        vertexShader: `
          attribute float aSize;
          attribute float aAlpha;
          uniform float uScale, uLampIntensity, uLampRange;
          uniform vec3 uLampPos, uLampColor, uColdColor, uWarmColor;
          varying float vA;
          varying vec3 vColor;

          void main() {
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vec4 mv = viewMatrix * wp;
            gl_Position = projectionMatrix * mv;
            float d = max(-mv.z, 0.1);
            gl_PointSize = clamp(aSize * uScale / d, 1.0, 40.0);

            float dl = length(uLampPos - wp.xyz);
            float fall = pow(clamp(1.0 - dl / max(uLampRange, 0.001), 0.0, 1.0), 1.6)
                       / (1.0 + 0.10 * dl * dl);
            float glow = clamp(fall * uLampIntensity * 1.9, 0.0, 1.0);

            vColor = mix(uColdColor, mix(uWarmColor, uLampColor, 0.2), glow);
            vA = aAlpha * smoothstep(0.25, 0.8, d) * mix(0.55, 1.0, glow);
          }
        `,
        fragmentShader: `
          precision highp float;
          varying float vA;
          varying vec3 vColor;
          void main() {
            vec2 c = gl_PointCoord - 0.5;
            float a = smoothstep(0.5, 0.1, length(c));
            if (a * vA < 0.015) discard;
            gl_FragColor = vec4(vColor, a * vA);
          }
        `
      });
      this.points = new THREE.Points(geo, mat);
      this.points.frustumCulled = false;
      this.points.renderOrder = 6;
      this.geo = geo;
      geo.setDrawRange(0, 0);
    }

    spawn(x, y, z, vx, vy, vz, size, life) {
      if (this.n >= this.max) {
        // переиспользуем самый старый
        let oldest = 0;
        for (let i = 1; i < this.max; i++) if (this.life[i] < this.life[oldest]) oldest = i;
        this.n = oldest;
      }
      const i = this.n++;
      this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
      this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
      this.life[i] = life; this.maxLife[i] = life;
      this.size[i] = size;
      this.alpha[i] = 1;
    }

    /* пых снега из-под подошвы */
    burst(x, y, z, dirX, dirZ, power, count) {
      const n = count || 18;
      for (let k = 0; k < n; k++) {
        const a = Math.random() * Math.PI * 2;
        const r = Math.random();
        const up = 0.55 + Math.random() * 1.15;
        const out = 0.25 + Math.random() * 0.9;
        const px = Math.cos(a) * out, pz = Math.sin(a) * out;
        this.spawn(
          x + px * 0.05, y + 0.02 + Math.random() * 0.03, z + pz * 0.05,
          (px + dirX * 0.9) * power * (0.6 + r * 0.6),
          up * power,
          (pz + dirZ * 0.9) * power * (0.6 + r * 0.6),
          0.016 + Math.random() * 0.032,
          0.35 + Math.random() * 0.55
        );
      }
    }

    update(dt) {
      const drag = Math.exp(-2.2 * dt);
      let n = this.n;
      for (let i = 0; i < n; i++) {
        this.life[i] -= dt;
        if (this.life[i] <= 0) {
          // swap-remove
          n--;
          this.pos[i * 3] = this.pos[n * 3];
          this.pos[i * 3 + 1] = this.pos[n * 3 + 1];
          this.pos[i * 3 + 2] = this.pos[n * 3 + 2];
          this.vel[i * 3] = this.vel[n * 3];
          this.vel[i * 3 + 1] = this.vel[n * 3 + 1];
          this.vel[i * 3 + 2] = this.vel[n * 3 + 2];
          this.life[i] = this.life[n];
          this.maxLife[i] = this.maxLife[n];
          this.size[i] = this.size[n];
          this.alpha[i] = this.alpha[n];
          i--;
          continue;
        }
        const j = i * 3;
        this.vel[j + 1] -= 3.4 * dt;
        this.vel[j] *= drag;
        this.vel[j + 2] *= drag;
        this.vel[j + 1] *= drag;
        this.pos[j] += this.vel[j] * dt;
        this.pos[j + 1] += this.vel[j + 1] * dt;
        this.pos[j + 2] += this.vel[j + 2] * dt;
        const t = this.life[i] / this.maxLife[i];
        this.alpha[i] = Math.min(1, t * 1.8) * 0.85;
      }
      this.n = n;
      this.geo.setDrawRange(0, n);
      this.aPos.needsUpdate = true;
      this.aSize.needsUpdate = true;
      this.aAlpha.needsUpdate = true;
    }
  }

  SNOW.Snowfall = Snowfall;
  SNOW.Spray = Spray;
})();
