/* SNOW — процедурный ландшафт в стиле Half-Life 2:
   переходы от глубокого снега к потрескавшемуся льду, неровные кочки,
   заструги и обледенелые камни/обломки. */
(function () {
  'use strict';

  const SNOW = window.SNOW = window.SNOW || {};

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function smoothstep(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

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

  // Гребневой шум (Ridge noise) для трещин льда и острых застругов
  function ridgeNoise(x, y) {
    const n = vnoise(x, y) * 2.0 - 1.0;
    return 1.0 - Math.abs(n);
  }

  class Landscape {
    constructor(field, opts) {
      const o = opts || {};
      this.field = field;
      this.group = new THREE.Group();
      this.group.name = 'hl2-landscape';
      this.colliders = [];

      // Координаты центра ледяного пятна/озера (по умолчанию чуть сбоку от фонаря)
      this.iceCenter = o.iceCenter || { x: -6.5, z: -4.5 };
      this.iceRadius = o.iceRadius != null ? o.iceRadius : 6.8;
      this.roughRadius = o.roughRadius != null ? o.roughRadius : 11.5; // откуда начинаются крупные неровности

      this.applyTerrain();
      this.buildProps(o.propsCount != null ? o.propsCount : 18);
    }

    /* 1. Модификация карты высот и плотности снега (Лёд + Неровности) */
    applyTerrain() {
      const f = this.field;
      const N = f.N;
      const h = f.h;
      const c = f.c;
      const icx = this.iceCenter.x;
      const icz = this.iceCenter.z;
      const iceR = this.iceRadius;

      for (let y = 0; y < N; y++) {
        const wz = f.toWorldZ(y);
        for (let x = 0; x < N; x++) {
          const wx = f.toWorldX(x);
          const i = y * N + x;

          // Расстояние от центра карты (фонаря) — возле столба оставляем умеренный рельеф
          const distCenter = Math.hypot(wx, wz);

          // --- ЗОНА А: ПРОЦЕДУРНЫЙ ЛЁД ---
          const dxIce = wx - icx;
          const dzIce = wz - icz;
          // Искажаем форму озера шумом, чтобы берег был рваным и естественным
          const warp = (vnoise(wx * 0.25, wz * 0.25) - 0.5) * 3.4
                     + (vnoise(wx * 0.75, wz * 0.75) - 0.5) * 1.1;
          const distIce = Math.hypot(dxIce, dzIce) + warp;

          // Маска льда: 1.0 внутри озера, 0.0 снаружи
          const iceMask = 1.0 - smoothstep(iceR * 0.58, iceR, distIce);

          if (iceMask > 0.001) {
            // Снег на льду сдут до минимума, остаются только редкие перемёты и трещины
            const iceLevel = 0.065;
            const cracks = Math.pow(ridgeNoise(wx * 0.65 + 4.1, wz * 0.65 - 2.3), 6.0) * 0.018;
            const microIce = (vnoise(wx * 3.2, wz * 3.2) - 0.5) * 0.012;
            const snowPatch = Math.pow(vnoise(wx * 0.55 - 8.0, wz * 0.55 + 3.0), 3.0) * 0.085;

            const targetIceH = iceLevel - cracks + microIce + snowPatch;
            h[i] = h[i] * (1.0 - iceMask) + targetIceH * iceMask;

            // Плотный лёд: уплотнение близко к 255 (даёт зеркальные блики и твёрдую поступь)
            const icePack = Math.min(255, Math.floor(235 * iceMask + (1.0 - snowPatch * 8.0) * 20));
            c[i] = Math.max(c[i], icePack);
          }

          // --- ЗОНА Б: НЕРОВНОСТИ (кочки, заструги, перепады высот в стиле HL2) ---
          const roughMask = smoothstep(this.roughRadius * 0.65, this.roughRadius * 1.35, distCenter) * (1.0 - iceMask);
          if (roughMask > 0.001) {
            // Крупные холмы и ямы
            const hills = (vnoise(wx * 0.14 + 12.4, wz * 0.14 - 7.1) - 0.45) * 0.58;
            // Острые ветровые заструги (ridge noise)
            const ridges = (ridgeNoise(wx * 0.35, wz * 0.22) - 0.5) * 0.24;
            // Мелкие жёсткие кочки промёрзшей земли под снегом
            const bumps = (vnoise(wx * 1.45, wz * 1.45) - 0.5) * 0.09;

            h[i] = Math.max(0.02, h[i] + (hills + ridges + bumps) * roughMask);

            // На гребнях кочек снег плотнее выдут ветром
            if (ridges > 0.04) {
              c[i] = Math.max(c[i], Math.min(255, Math.floor(140 * roughMask)));
            }
          }
        }
      }

      f.markRect(0, 0, N - 1, N - 1);
      f.cdirty = true;
    }

    /* 2. Обледенелые валуны / куски бетона и торосы по краям неровностей */
    buildProps(count) {
      const f = this.field;

      // Материал обледенелого бетона/камня в духе HL2 (тёмно-серый, слегка бликующий)
      const rockMat = new THREE.MeshStandardMaterial({
        color: 0x242a34,
        roughness: 0.68,
        metalness: 0.18
      });

      // Снежная шапка сверху
      const capMat = new THREE.MeshStandardMaterial({
        color: 0xaec0dc,
        roughness: 0.92,
        metalness: 0.0,
        emissive: 0x08101e,
        emissiveIntensity: 0.9
      });

      for (let k = 0; k < count; k++) {
        // Размещаем объекты по периметру (от 6 до 20 метров от центра)
        const ang = (k / count) * Math.PI * 2 + hash2(k, 11) * 0.45;
        const dist = 6.5 + hash2(k, 23) * 14.0;
        const wx = Math.cos(ang) * dist;
        const wz = Math.sin(ang) * dist;

        // Не ставим прямо на точку спавна игрока (0.9, 12.8)
        if (Math.hypot(wx - 0.9, wz - 12.8) < 3.0) continue;

        const gy = f.surface(wx, wz);
        const rx = 0.35 + hash2(k, 31) * 0.65;
        const ry = 0.22 + hash2(k, 47) * 0.42;
        const rz = 0.35 + hash2(k, 59) * 0.65;

        // Угловатая низкополигональная форма (IcosahedronGeometry даёт сколы как в Source)
        const geo = new THREE.IcosahedronGeometry(1, 1);
        const pos = geo.attributes.position;
        for (let v = 0; v < pos.count; v++) {
          const vx = pos.getX(v);
          const vy = pos.getY(v);
          const vz = pos.getZ(v);
          const n = 0.78 + 0.36 * hash2((vx * 10 + k) | 0, (vz * 10) | 0);
          pos.setXYZ(v, vx * rx * n, vy * ry * n, vz * rz * n);
        }
        geo.computeVertexNormals();

        const mesh = new THREE.Mesh(geo, rockMat);
        mesh.position.set(wx, gy - ry * 0.18, wz);
        mesh.rotation.set(
          (hash2(k, 71) - 0.5) * 0.3,
          hash2(k, 83) * Math.PI * 2,
          (hash2(k, 97) - 0.5) * 0.3
        );
        this.group.add(mesh);

        // Припорошенная снегом верхушка
        const cap = new THREE.Mesh(geo, capMat);
        cap.position.set(wx, gy - ry * 0.14 + 0.025, wz);
        cap.rotation.copy(mesh.rotation);
        cap.scale.set(0.96, 0.92, 0.96);
        this.group.add(cap);

        // Коллайдер, чтобы игрок упирался в крупные камни
        this.colliders.push({
          x: wx,
          z: wz,
          radius: Math.max(rx, rz) * 0.72
        });
      }
    }
  }

  SNOW.Landscape = Landscape;
})();

