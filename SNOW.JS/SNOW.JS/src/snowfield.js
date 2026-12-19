/* SNOW — поле высот снега.
   Симуляция живёт в Float32Array (N x N), рендер читает её как DataTexture.
   Всё, что делает снег "живым": накопление слоя, дрейф от ветра,
   уплотнение под ногой, вытеснение массы по краям следа. */
(function () {
  'use strict';

  const SNOW = window.SNOW = window.SNOW || {};

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function smoothstep(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  // --- дешёвый value-noise для дрейфа -------------------------------------
  function hash2(x, y) {
    let n = (x * 374761393 + y * 668265263) | 0;
    n = (n ^ (n >> 13)) | 0;
    n = (n * 1274126177) | 0;
    return ((n ^ (n >> 16)) >>> 0) / 4294967295;
  }
  function vnoise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash2(xi, yi), b = hash2(xi + 1, yi);
    const c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
    return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
  }

  class SnowField {
    /* opts: size, resolution, base, rate, maxAdd — все необязательны */
    constructor(opts) {
      const o = opts || {};
      const N = this.N = o.resolution || 1024;
      const SIZE = this.size = o.size || 48;

      this.texel = SIZE / N;
      this.base = o.base != null ? o.base : 0.42;
      this.rate = o.rate != null ? o.rate : 0.00008;   // скорость накопления, м/с
      this.maxAdd = o.maxAdd != null ? o.maxAdd : 0.06; // добавка поверх базового слоя, м

      this.h = new Float32Array(N * N);   // высота снега над землёй, м
      this.c = new Uint8Array(N * N);     // уплотнение 0..255

      this.h.fill(this.base);

      // низкочастотное поле дрейфа (куда ветер наметает больше)
      this.D = 128;
      this.drift = new Float32Array(this.D * this.D);
      this.buildDrift();

      // --- текстуры для шейдера ---
      this.texH = new THREE.DataTexture(this.h, N, N, THREE.RedFormat, THREE.FloatType);
      this.texH.minFilter = THREE.LinearFilter;
      this.texH.magFilter = THREE.LinearFilter;
      this.texH.wrapS = this.texH.wrapT = THREE.ClampToEdgeWrapping;
      this.texH.generateMipmaps = false;
      this.texH.needsUpdate = true;

      this.texC = new THREE.DataTexture(this.c, N, N, THREE.RedFormat, THREE.UnsignedByteType);
      this.texC.minFilter = THREE.NearestFilter;
      this.texC.magFilter = THREE.NearestFilter;
      this.texC.wrapS = this.texC.wrapT = THREE.ClampToEdgeWrapping;
      this.texC.generateMipmaps = false;
      this.texC.needsUpdate = true;

      // границы "грязной" области (в текселях)
      this.dx0 = N; this.dy0 = N; this.dx1 = -1; this.dy1 = -1;
      this.cdirty = false;
      this._glH = null;
      this._glC = null;
      this._strip = 0;
    }

    /* ---------------- координаты ---------------- */
    toTexelX(wx) { return (wx / this.size + 0.5) * this.N - 0.5; }
    toTexelY(wz) { return (0.5 - wz / this.size) * this.N - 0.5; }
    toWorldX(x) { return (x + 0.5) / this.N * this.size - this.size / 2; }
    toWorldZ(y) { return this.size / 2 - (y + 0.5) / this.N * this.size; }

    /* билинейная высота поверхности */
    surface(wx, wz) {
      const N = this.N;
      const fx = this.toTexelX(wx), fy = this.toTexelY(wz);
      if (fx < 0 || fy < 0 || fx > N - 2 || fy > N - 2) return 0;
      const x0 = fx | 0, y0 = fy | 0;
      const tx = fx - x0, ty = fy - y0;
      const h = this.h, i = y0 * N + x0;
      const a = h[i], b = h[i + 1], c = h[i + N], d = h[i + N + 1];
      return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
    }

    packAt(wx, wz) {
      const N = this.N;
      const fx = this.toTexelX(wx), fy = this.toTexelY(wz);
      if (fx < 0 || fy < 0 || fx > N - 2 || fy > N - 2) return 0;
      const x0 = fx | 0, y0 = fy | 0;
      const tx = fx - x0, ty = fy - y0;
      const c = this.c, i = y0 * N + x0;
      const a = c[i], b = c[i + 1], e = c[i + N], d = c[i + N + 1];
      return ((a + (b - a) * tx) * (1 - ty) + (e + (d - e) * tx) * ty) / 255;
    }

    /* ---------------- дрейф от ветра (статичный) ---------------- */
    buildDrift() {
      const D = this.D, dr = this.drift, SIZE = this.size;
      const scale = 0.085;
      for (let y = 0; y < D; y++) {
        const wz = (0.5 - (y + 0.5) / D) * SIZE;
        for (let x = 0; x < D; x++) {
          const wx = ((x + 0.5) / D - 0.5) * SIZE;
          const u = wx * scale;
          const v = wz * scale;
          let n = vnoise(u, v) * 0.6 + vnoise(u * 2.3 + 11.7, v * 2.3 + 3.1) * 0.28
                + vnoise(u * 5.1 - 4.2, v * 5.1 + 8.8) * 0.12;
          // снежные "волны" вытянуты по ветру
          n = 0.5 + (n - 0.5) * 1.5;
          dr[y * D + x] = clamp(n, 0.05, 1.6);
        }
      }
    }

    driftAt(wx, wz) {
      const D = this.D, SIZE = this.size;
      const fx = clamp((wx / SIZE + 0.5) * D - 0.5, 0, D - 1.001);
      const fy = clamp((0.5 - wz / SIZE) * D - 0.5, 0, D - 1.001);
      const x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0;
      const a = this.drift[y0 * D + x0], b = this.drift[y0 * D + x0 + 1];
      const c = this.drift[(y0 + 1) * D + x0], d = this.drift[(y0 + 1) * D + x0 + 1];
      return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
    }

    /* ---------------- накопление снега ----------------
       Снег ложится очень тонко: скорость намеренно маленькая, а поверх
       начального слоя допускается всего несколько сантиметров, чтобы
       следы не засыпало. Идём полосами по 1/16 поля за кадр. */
    accumulate(dt) {
      const N = this.N;
      const STRIPS = 16;
      const rows = Math.ceil(N / STRIPS);
      const y0 = this._strip * rows;
      const y1 = Math.min(N, y0 + rows);
      this._strip = (this._strip + 1) % STRIPS;

      const add = this.rate * dt * STRIPS;   // компенсация за пропущенные полосы
      const h = this.h;
      const b = this.base;
      for (let y = y0; y < y1; y++) {
        const wz = this.toWorldZ(y);
        let i = y * N;
        for (let x = 0; x < N; x++, i++) {
          const d = this.driftAt(this.toWorldX(x), wz);
          const cap = b * (0.58 + 0.82 * d) + this.maxAdd;
          if (h[i] < cap) h[i] = Math.min(cap, h[i] + add * d);
        }
      }
      this.markRect(0, y0, N - 1, y1 - 1);
    }

    /* ---------------- следы ---------------- */

    // маска следа стопы в локальных координатах
    static footShape(lu, lv) {
      const w = 0.050 + 0.016 * smoothstep(-0.17, 0.09, lu);
      const d = Math.sqrt((lu / 0.158) * (lu / 0.158) + (lv / w) * (lv / w));
      if (d > 1.55) return 0;
      const mask = 1 - smoothstep(0.60, 1.06, d);
      // пятка и подушечка жмут сильнее, свод почти не продавливает
      const prof = 0.52
        + 0.52 * Math.exp(-Math.pow((lu - 0.055) / 0.062, 2))
        + 0.42 * Math.exp(-Math.pow((lu + 0.108) / 0.055, 2));
      return { mask, prof, d };
    }

    stampFoot(wx, wz, ang, side, strength) {
      const N = this.N, TEXEL = this.texel;
      const cs = Math.cos(ang), sn = Math.sin(ang);
      const ox = wx - sn * side * 0.105;
      const oz = wz + cs * side * 0.105;

      const R = 0.29;
      const tx0 = Math.max(0, Math.floor(this.toTexelX(ox - R)));
      const tx1 = Math.min(N - 1, Math.ceil(this.toTexelX(ox + R)));
      const ty0 = Math.max(0, Math.floor(this.toTexelY(oz + R)));
      const ty1 = Math.min(N - 1, Math.ceil(this.toTexelY(oz - R)));
      if (tx1 < tx0 || ty1 < ty0) return;

      const h = this.h, c = this.c;
      const SS = [0.25, 0.75];           // 2x2 суперсэмплинг — сглаживает край
      for (let y = ty0; y <= ty1; y++) {
        const cy = this.toWorldZ(y);
        for (let x = tx0; x <= tx1; x++) {
          const cx = this.toWorldX(x);
          let mask = 0, prof = 0;
          for (let sy = 0; sy < 2; sy++) {
            for (let sx = 0; sx < 2; sx++) {
              const px = cx + (SS[sx] - 0.5) * TEXEL - ox;
              const pz = cy + (SS[sy] - 0.5) * TEXEL - oz;
              const lu = px * cs + pz * sn;
              const lv = -px * sn + pz * cs;
              const s = SnowField.footShape(lu, lv);
              if (s) { mask += s.mask * 0.25; prof += s.prof * s.mask * 0.25; }
            }
          }
          if (mask < 0.002) continue;
          const i = y * N + x;
          const h0 = h[i];
          if (h0 < 0.004) continue;
          const p = prof / mask;
          const dep = Math.min(h0 * 0.90, strength * p * mask);
          h[i] = Math.max(0, h0 - dep * 0.90);
          c[i] = Math.max(c[i], Math.min(255, (mask * 235) | 0));
        }
      }
      // валик по периметру — отдельный проход, чтобы не мешал маске
      const ringR = 0.29;
      const rx0 = Math.max(0, Math.floor(this.toTexelX(ox - ringR)));
      const rx1 = Math.min(N - 1, Math.ceil(this.toTexelX(ox + ringR)));
      const ry0 = Math.max(0, Math.floor(this.toTexelY(oz + ringR)));
      const ry1 = Math.min(N - 1, Math.ceil(this.toTexelY(oz - ringR)));
      for (let y = ry0; y <= ry1; y++) {
        const cy = this.toWorldZ(y);
        for (let x = rx0; x <= rx1; x++) {
          const cx = this.toWorldX(x);
          const px = cx - ox, pz = cy - oz;
          const lu = px * cs + pz * sn, lv = -px * sn + pz * cs;
          const w = 0.050 + 0.016 * smoothstep(-0.17, 0.09, lu);
          const d = Math.sqrt((lu / 0.158) * (lu / 0.158) + (lv / w) * (lv / w));
          if (d < 0.95 || d > 1.6) continue;
          const rim = Math.sin(Math.PI * smoothstep(0.95, 1.6, d)) * 0.9;
          const i = y * N + x;
          h[i] += strength * rim * 0.16;
        }
      }

      this.markRect(tx0, ty0, tx1, ty1);
      this.markRect(rx0, ry0, rx1, ry1);
      this.cdirty = true;
    }

    // широкая неглубокая борозда между шагами (подошва тащит снег)
    stampSmear(x0, z0, x1, z1, width, depth) {
      const dx = x1 - x0, dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      const steps = Math.max(1, Math.ceil(len / (this.texel * 1.2)));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        this.stampSoft(x0 + dx * t, z0 + dz * t, width, depth * (0.6 + 0.4 * Math.sin(t * Math.PI)));
      }
    }

    stampSoft(wx, wz, radius, depth) {
      const N = this.N;
      const tx0 = Math.max(0, Math.floor(this.toTexelX(wx - radius)));
      const tx1 = Math.min(N - 1, Math.ceil(this.toTexelX(wx + radius)));
      const ty0 = Math.max(0, Math.floor(this.toTexelY(wz + radius)));
      const ty1 = Math.min(N - 1, Math.ceil(this.toTexelY(wz - radius)));
      const h = this.h;
      for (let y = ty0; y <= ty1; y++) {
        const cz = this.toWorldZ(y) - wz;
        for (let x = tx0; x <= tx1; x++) {
          const cx = this.toWorldX(x) - wx;
          const r = Math.sqrt(cx * cx + cz * cz) / radius;
          if (r > 1) continue;
          const m = 1 - smoothstep(0.0, 1.0, r);
          const i = y * N + x;
          h[i] = Math.max(0, h[i] - depth * m);
        }
      }
      this.markRect(tx0, ty0, tx1, ty1);
    }

    stampCrater(wx, wz, radius, depth) {
      const N = this.N;
      const tx0 = Math.max(0, Math.floor(this.toTexelX(wx - radius)));
      const tx1 = Math.min(N - 1, Math.ceil(this.toTexelX(wx + radius)));
      const ty0 = Math.max(0, Math.floor(this.toTexelY(wz + radius)));
      const ty1 = Math.min(N - 1, Math.ceil(this.toTexelY(wz - radius)));
      const h = this.h, c = this.c;
      for (let y = ty0; y <= ty1; y++) {
        const cz = this.toWorldZ(y) - wz;
        for (let x = tx0; x <= tx1; x++) {
          const cx = this.toWorldX(x) - wx;
          const r = Math.sqrt(cx * cx + cz * cz) / radius;
          if (r > 1.8) continue;
          const i = y * N + x;
          if (r <= 1) {
            const m = 1 - smoothstep(0.15, 1.0, r);
            const d = Math.min(h[i] * 0.85, depth * m);
            h[i] -= d * 0.8;
            h[i] = Math.max(0, h[i]);
            c[i] = Math.max(c[i], Math.min(255, (m * 210) | 0));
          } else {
            const rim = Math.sin(Math.PI * smoothstep(1.0, 1.8, r));
            h[i] += depth * rim * 0.35;
          }
        }
      }
      this.markRect(tx0, ty0, tx1, ty1);
      this.cdirty = true;
    }

    /* ---------------- перезаливка ---------------- */
    fill() {
      const N = this.N, base = this.base;
      const h = this.h, c = this.c;
      for (let y = 0; y < N; y++) {
        const wz = this.toWorldZ(y);
        for (let x = 0; x < N; x++) {
          const i = y * N + x;
          const wx = this.toWorldX(x);
          const d = this.driftAt(wx, wz);
          // крупные надувы + ветровая рябь
          const rip = Math.sin((wx * 0.82 + wz * 0.57) * 14.0 + vnoise(wx * 2.2, wz * 2.2) * 7.0);
          h[i] = base * (0.58 + 0.82 * d)
               + base * 0.030 * rip
               + base * 0.10 * (vnoise(wx * 5.5, wz * 5.5) - 0.5);
          c[i] = 0;
        }
      }
      this.markRect(0, 0, N - 1, N - 1);
      this.cdirty = true;
    }

    markRect(x0, y0, x1, y1) {
      if (x0 < this.dx0) this.dx0 = x0;
      if (y0 < this.dy0) this.dy0 = y0;
      if (x1 > this.dx1) this.dx1 = x1;
      if (y1 > this.dy1) this.dy1 = y1;
    }

    _upload(renderer, tex, glTex, data, glType, x0, y0, w, h) {
      const N = this.N;
      const gl = renderer.getContext();
      gl.bindTexture(gl.TEXTURE_2D, glTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, N);
      const bpe = glType === gl.FLOAT ? 4 : 1;
      const view = new (glType === gl.FLOAT ? Float32Array : Uint8Array)(
        data.buffer, (y0 * N + x0) * bpe, (h - 1) * N + w
      );
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, y0, w, h, gl.RED, glType, view);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      renderer.resetState();
    }

    flush(renderer) {
      if (this.dx1 < this.dx0) { this.cdirty = false; return; }
      const N = this.N;
      const x0 = Math.max(0, this.dx0), y0 = Math.max(0, this.dy0);
      const x1 = Math.min(N - 1, this.dx1), y1 = Math.min(N - 1, this.dy1);
      const w = x1 - x0 + 1, hh = y1 - y0 + 1;
      this.dx0 = N; this.dy0 = N; this.dx1 = -1; this.dy1 = -1;

      const propsH = renderer.properties.get(this.texH);
      const propsC = renderer.properties.get(this.texC);
      const glH = propsH && propsH.__webglTexture;
      const glC = propsC && propsC.__webglTexture;

      try {
        if (glH && glC) {
          this._upload(renderer, this.texH, glH, this.h, renderer.getContext().FLOAT, x0, y0, w, hh);
          if (this.cdirty) {
            this._upload(renderer, this.texC, glC, this.c, renderer.getContext().UNSIGNED_BYTE, x0, y0, w, hh);
          }
        } else {
          this.texH.needsUpdate = true;
          if (this.cdirty) this.texC.needsUpdate = true;
        }
      } catch (e) {
        this.texH.needsUpdate = true;
        if (this.cdirty) this.texC.needsUpdate = true;
      }
      this.cdirty = false;
    }
  }

  SNOW.SnowField = SnowField;
})();
