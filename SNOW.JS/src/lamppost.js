/* SNOW — фонарный столб: единственный источник света в ночном поле.
   Внутри: геометрия фонаря, светящийся плафон, ореолы и общие uniform-ы
   uLamp*, которые читают шейдеры снега и частиц. */
(function () {
  'use strict';

  const SNOW = window.SNOW = window.SNOW || {};

  function makeGlowTexture(stops) {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    for (let i = 0; i < stops.length; i++) g.addColorStop(stops[i][0], stops[i][1]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);

    const tex = new THREE.CanvasTexture(canvas);
    tex.encoding = THREE.sRGBEncoding;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
  }

  function addMesh(parent, geo, mat, x, y, z) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x || 0, y || 0, z || 0);
    parent.add(m);
    return m;
  }

  function addHalo(parent, texture, scale, opacity, order) {
    const mat = new THREE.SpriteMaterial({
      map: texture,
      color: 0xffffff,
      transparent: true,
      opacity: opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      fog: false,
      toneMapped: false
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.setScalar(scale);
    sprite.renderOrder = order;
    parent.add(sprite);
    return sprite;
  }

  class Lamppost {
    constructor(cfg, field) {
      const c = cfg || {};
      const x = c.x || 0;
      const z = c.z || 0;
      const H = c.height != null ? c.height : 4.95;
      const groundY = field ? field.surface(x, z) : 0;

      this.x = x;
      this.z = z;
      this.height = H;
      this.groundY = groundY;
      this.baseIntensity = c.intensity != null ? c.intensity : 9.0;
      this.basePointIntensity = c.pointLightIntensity != null ? c.pointLightIntensity : 2.2;
      this.flickerAmp = c.flicker != null ? c.flicker : 0.045;

      const group = this.group = new THREE.Group();
      group.name = 'lamppost';
      group.position.set(x, groundY - 0.035, z);

      /* ---------- материалы ---------- */
      const iron = new THREE.MeshStandardMaterial({
        color: 0x171a21, roughness: 0.5, metalness: 0.72
      });
      const ironDull = new THREE.MeshStandardMaterial({
        color: 0x11141a, roughness: 0.72, metalness: 0.45
      });
      const snowMat = new THREE.MeshStandardMaterial({
        color: 0xb5c1db, roughness: 0.95, metalness: 0.0,
        emissive: 0x0a1322, emissiveIntensity: 1.0
      });

      /* ---------- основание ---------- */
      addMesh(group, new THREE.CylinderGeometry(0.27, 0.33, 0.20, 16), ironDull, 0, 0.10, 0);
      addMesh(group, new THREE.CylinderGeometry(0.185, 0.27, 0.13, 16), ironDull, 0, 0.265, 0);
      addMesh(group, new THREE.CylinderGeometry(0.125, 0.185, 0.46, 16), ironDull, 0, 0.56, 0);
      addMesh(group, new THREE.CylinderGeometry(0.147, 0.147, 0.055, 16), iron, 0, 0.8175, 0);
      addMesh(group, new THREE.CylinderGeometry(0.095, 0.128, 0.08, 16), iron, 0, 0.885, 0);

      /* ---------- столб ---------- */
      const poleBottom = 0.925;
      const poleTop = H - 0.56;
      const poleLen = poleTop - poleBottom;
      const poleR0 = 0.078, poleR1 = 0.050;
      addMesh(group, new THREE.CylinderGeometry(poleR1, poleR0, poleLen, 16), iron, 0, (poleTop + poleBottom) * 0.5, 0);

      const poleRadiusAt = (y) => poleR0 + (poleR1 - poleR0) * ((y - poleBottom) / poleLen);
      const ringHeights = [1.0, H * 0.52, H - 1.06];
      for (let i = 0; i < ringHeights.length; i++) {
        const y = ringHeights[i];
        const r = poleRadiusAt(y) + 0.016;
        addMesh(group, new THREE.CylinderGeometry(r, r, 0.05, 16), iron, 0, y, 0);
      }

      const ladderY = H - 0.88;
      addMesh(group, new THREE.BoxGeometry(0.42, 0.032, 0.034), iron, 0, ladderY, 0);
      const knobGeo = new THREE.SphereGeometry(0.034, 10, 8);
      addMesh(group, knobGeo, iron, -0.21, ladderY, 0);
      addMesh(group, knobGeo, iron, 0.21, ladderY, 0);

      /* ---------- воротник и чаша под плафоном ---------- */
      addMesh(group, new THREE.CylinderGeometry(0.118, 0.118, 0.05, 16), iron, 0, H - 0.575, 0);
      addMesh(group, new THREE.CylinderGeometry(0.158, 0.068, 0.21, 16), iron, 0, H - 0.435, 0);
      addMesh(group, new THREE.CylinderGeometry(0.185, 0.105, 0.075, 6), iron, 0, H - 0.2875, 0);

      /* ---------- светящийся плафон ---------- */
      const rTop = 0.203, rBot = 0.128, glassH = 0.50;

      const glassMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.86,
        side: THREE.DoubleSide,
        depthWrite: false,
        fog: false,
        toneMapped: true
      });
      glassMat.color.setRGB(1.70, 1.02, 0.42);

      const glass = addMesh(
        group,
        new THREE.CylinderGeometry(rTop, rBot, glassH, 6, 1, true),
        glassMat, 0, H, 0
      );
      glass.renderOrder = 10;

      const coreMat = new THREE.MeshBasicMaterial({ color: 0xffe7bd, fog: false, toneMapped: false });
      const core = addMesh(group, new THREE.SphereGeometry(0.062, 12, 10), coreMat, 0, H, 0);
      core.scale.set(1, 1.9, 1);

      const barGeo = new THREE.CylinderGeometry(0.013, 0.013, Math.sqrt(glassH * glassH + (rTop - rBot) * (rTop - rBot)), 6);
      const up = new THREE.Vector3(0, 1, 0);
      for (let k = 0; k < 6; k++) {
        const a = k * Math.PI / 3;
        const sx = Math.sin(a), sz = Math.cos(a);
        const bar = new THREE.Mesh(barGeo, iron);
        bar.position.set(sx * (rTop + rBot) * 0.5, H, sz * (rTop + rBot) * 0.5);
        bar.quaternion.setFromUnitVectors(up, new THREE.Vector3(sx * (rTop - rBot), glassH, sz * (rTop - rBot)).normalize());
        group.add(bar);
      }
      addMesh(group, new THREE.CylinderGeometry(rBot + 0.004, rBot + 0.004, 0.036, 6, 1, true), iron, 0, H - glassH * 0.5, 0);
      addMesh(group, new THREE.CylinderGeometry(rTop + 0.004, rTop + 0.004, 0.036, 6, 1, true), iron, 0, H + glassH * 0.5, 0);

      /* ---------- крыша, снег на ней и навершие ---------- */
      addMesh(group, new THREE.CylinderGeometry(0.315, 0.215, 0.05, 6), iron, 0, H + 0.272, 0);
      addMesh(group, new THREE.ConeGeometry(0.305, 0.20, 6), iron, 0, H + 0.39, 0);
      addMesh(group, new THREE.ConeGeometry(0.318, 0.198, 6), snowMat, 0, H + 0.391, 0);
      addMesh(group, new THREE.CylinderGeometry(0.032, 0.045, 0.06, 10), iron, 0, H + 0.485, 0);
      addMesh(group, new THREE.SphereGeometry(0.043, 12, 9), iron, 0, H + 0.525, 0);
      addMesh(group, new THREE.CylinderGeometry(0.005, 0.022, 0.15, 8), iron, 0, H + 0.615, 0);

      /* ---------- снежные надувы у подножия ---------- */
      if (c.snowBase !== false) {
        const moundGeo = new THREE.SphereGeometry(1, 14, 8);
        const drifts = [
          [0.02, 0.015, 0.03, 0.52, 0.15, 0.50],
          [-0.30, 0.010, 0.13, 0.30, 0.11, 0.34],
          [0.27, 0.010, -0.16, 0.28, 0.10, 0.31],
          [-0.05, 0.010, -0.28, 0.26, 0.09, 0.25],
          [0.20, 0.010, 0.24, 0.22, 0.08, 0.24]
        ];
        for (let i = 0; i < drifts.length; i++) {
          const d = drifts[i];
          const m = addMesh(group, moundGeo, snowMat, d[0], d[1], d[2]);
          m.scale.set(d[3], d[4], d[5]);
        }
      }

      /* ---------- свет и ореолы ---------- */
      const halo = c.halo || {};
      this.coreScale = halo.coreScale || 2.2;
      this.outerScale = halo.outerScale || 6.2;

      const pointLight = this.pointLight = new THREE.PointLight(
        c.cssColor != null ? c.cssColor : 0xffb45e,
        this.basePointIntensity,
        c.pointLightDistance != null ? c.pointLightDistance : 12,
        2
      );
      pointLight.position.set(0, H, 0);
      group.add(pointLight);

      const coreTex = makeGlowTexture([
        [0.00, 'rgba(255,246,224,1)'],
        [0.10, 'rgba(255,216,154,0.92)'],
        [0.32, 'rgba(255,176,88,0.36)'],
        [0.68, 'rgba(255,150,64,0.07)'],
        [1.00, 'rgba(255,140,50,0)']
      ]);
      const outerTex = makeGlowTexture([
        [0.00, 'rgba(255,194,118,0.55)'],
        [0.22, 'rgba(255,172,88,0.24)'],
        [0.55, 'rgba(255,150,70,0.07)'],
        [1.00, 'rgba(255,140,60,0)']
      ]);

      const coreHalo = addHalo(group, coreTex, this.coreScale, halo.coreOpacity != null ? halo.coreOpacity : 0.9, 31);
      const outerHalo = addHalo(group, outerTex, this.outerScale, halo.outerOpacity != null ? halo.outerOpacity : 0.42, 30);
      coreHalo.position.set(0, H, 0);
      outerHalo.position.set(0, H, 0);
      this.halos = [coreHalo, outerHalo];

      const rgb = c.color || [1.0, 0.68, 0.38];
      const lightPos = new THREE.Vector3(x, group.position.y + H, z);
      this.lightPosition = lightPos;
      this.uniforms = {
        uLampPos: { value: lightPos },
        uLampColor: { value: new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2]) },
        uLampIntensity: { value: this.baseIntensity },
        uLampRange: { value: c.range != null ? c.range : 11.0 }
      };

      this.collider = {
        x: x,
        z: z,
        radius: c.collisionRadius != null ? c.collisionRadius : 0.34
      };
    }

    update(time) {
      if (this.flickerAmp <= 0) return;
      const w = Math.sin(time * 2.3) * 0.5 + Math.sin(time * 5.7) * 0.35 + Math.sin(time * 13.1) * 0.15;
      const mult = 1 + w * this.flickerAmp;
      this.uniforms.uLampIntensity.value = this.baseIntensity * mult;
      this.pointLight.intensity = this.basePointIntensity * mult;
      this.halos[0].scale.setScalar(this.coreScale * (1 + w * this.flickerAmp * 0.6));
      this.halos[1].scale.setScalar(this.outerScale * (1 + w * this.flickerAmp * 0.4));
    }
  }

  SNOW.Lamppost = Lamppost;
})();

