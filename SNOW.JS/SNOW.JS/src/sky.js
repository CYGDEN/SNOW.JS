/* SNOW — ночное небо: градиентный купол, тонкий серп луны и редкие звёзды.
   Луна здесь только декорация и не освещает сцену: единственный свет — фонарь. */
(function () {
  'use strict';

  const SNOW = window.SNOW = window.SNOW || {};

  const DOME_VERT = `
    varying vec3 vDir;
    void main() {
      vDir = normalize(position);
      vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      gl_Position = p.xyww;
    }
  `;

  const DOME_FRAG = `
    precision highp float;
    uniform vec3  uZenith;
    uniform vec3  uHorizon;
    uniform vec3  uMoonDir;
    uniform vec3  uMoonColor;
    uniform float uMoonIntensity;
    uniform float uMoonRadius;
    uniform float uMoonHalo;
    varying vec3 vDir;

    void main() {
      vec3 d = normalize(vDir);

      // от почти чёрного зенита к чуть более светлому горизонту
      float up = clamp(d.y, 0.0, 1.0);
      vec3 col = mix(uHorizon, uZenith, pow(up, 0.42));
      col = mix(col, uHorizon * 0.85, smoothstep(0.0, -0.12, d.y));
      col += vec3(0.0015, 0.003, 0.007) * exp(-max(d.y, 0.0) * 11.0);

      // серп: вычитаем смещённый диск из основного
      vec3 md = normalize(uMoonDir);
      float md0 = dot(d, md);
      float r = uMoonRadius;
      float disk = smoothstep(cos(r * 1.10), cos(r * 0.92), md0);
      vec3 t = normalize(cross(md, vec3(0.0, 1.0, 0.0)));
      vec3 b = cross(md, t);
      vec3 md2 = normalize(md + t * r * 0.62 + b * r * 0.18);
      float disk2 = smoothstep(cos(r * 1.02), cos(r * 0.88), dot(d, md2));
      float crescent = clamp(disk - disk2, 0.0, 1.0);

      float m = max(md0, 0.0);
      col += uMoonColor * crescent * uMoonIntensity;
      col += uMoonColor * (pow(m, 1400.0) * 0.34 + pow(m, 120.0) * uMoonHalo) * uMoonIntensity;

      gl_FragColor = vec4(col, 1.0);
      #include <tonemapping_fragment>
      #include <encodings_fragment>
    }
  `;

  const STAR_VERT = `
    attribute vec3 aColor;
    attribute float aSize;
    attribute float aPhase;
    uniform float uTime;
    uniform float uPixelRatio;
    varying vec3 vColor;
    varying float vAlpha;

    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * mv;

      float tw = 0.74 + 0.22 * sin(uTime * (0.65 + aPhase * 0.9) + aPhase * 31.0);
      float horizon = smoothstep(0.045, 0.28, normalize(position).y);
      vColor = aColor;
      vAlpha = tw * horizon;
      gl_PointSize = clamp(aSize * uPixelRatio * (0.94 + 0.10 * tw), 1.0, 5.0);
    }
  `;

  const STAR_FRAG = `
    precision highp float;
    varying vec3 vColor;
    varying float vAlpha;

    void main() {
      vec2 p = gl_PointCoord - 0.5;
      float d = length(p);
      float a = smoothstep(0.5, 0.08, d);
      float core = smoothstep(0.28, 0.0, d);
      if (a * vAlpha < 0.01) discard;
      gl_FragColor = vec4(vColor * (0.72 + 0.38 * core), a * vAlpha);
    }
  `;

  class NightSky {
    constructor(cfg) {
      const c = cfg || {};
      this.group = new THREE.Group();
      this.group.name = 'night-sky';

      /* ---------- купол ---------- */
      this.radius = 420;
      const moonDir = c.moonDir || [-0.36, 0.31, -0.88];
      const zenith = c.zenith || [0.0015, 0.003, 0.009];
      const horizon = c.horizon || [0.006, 0.012, 0.028];
      const moonColor = c.moonColor || [0.46, 0.56, 0.78];

      this.uniforms = {
        uZenith: { value: new THREE.Color().setRGB(zenith[0], zenith[1], zenith[2]) },
        uHorizon: { value: new THREE.Color().setRGB(horizon[0], horizon[1], horizon[2]) },
        uMoonDir: { value: new THREE.Vector3().fromArray(moonDir).normalize() },
        uMoonColor: { value: new THREE.Color().setRGB(moonColor[0], moonColor[1], moonColor[2]) },
        uMoonIntensity: { value: c.moonIntensity != null ? c.moonIntensity : 0.72 },
        uMoonRadius: { value: c.moonRadius != null ? c.moonRadius : 0.034 },
        uMoonHalo: { value: c.moonHalo != null ? c.moonHalo : 0.05 }
      };

      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(this.radius, 32, 16),
        new THREE.ShaderMaterial({
          uniforms: this.uniforms,
          vertexShader: DOME_VERT,
          fragmentShader: DOME_FRAG,
          side: THREE.BackSide,
          depthWrite: false,
          depthTest: false,
          fog: false
        })
      );
      dome.frustumCulled = false;
      dome.renderOrder = -1000;
      this.group.add(dome);
      this.dome = dome;

      /* ---------- звёзды ---------- */
      this.starUniforms = {
        uTime: { value: 0 },
        uPixelRatio: { value: 1 }
      };
      this._buildStars(c.stars != null ? c.stars : 900, moonDir);
    }

    _buildStars(count, moonDir) {
      const md = new THREE.Vector3().fromArray(moonDir).normalize();
      const starRadius = 400;
      const positions = [];
      const colors = [];
      const sizes = [];
      const phases = [];

      const tints = [
        [0.74, 0.83, 1.00],
        [0.90, 0.94, 1.00],
        [1.00, 0.87, 0.70]
      ];
      const d = new THREE.Vector3();
      let guard = 0;
      while (positions.length / 3 < count && guard < count * 20) {
        guard++;
        const y = 0.045 + Math.random() * 0.955;
        const phi = Math.random() * Math.PI * 2;
        const h = Math.sqrt(Math.max(0, 1 - y * y));
        d.set(Math.cos(phi) * h, y, Math.sin(phi) * h);
        if (d.dot(md) > 0.995) continue;             // не селим звёзды на луне

        const mag = Math.pow(Math.random(), 3.0);    // много тусклых, мало ярких
        const bright = 0.20 + 0.62 * mag;
        const tint = tints[Math.random() < 0.62 ? 0 : (Math.random() < 0.72 ? 1 : 2)];

        positions.push(d.x * starRadius, d.y * starRadius, d.z * starRadius);
        colors.push(tint[0] * bright, tint[1] * bright, tint[2] * bright);
        sizes.push(0.80 + 1.55 * mag);
        phases.push(Math.random());
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 3));
      geo.setAttribute('aSize', new THREE.Float32BufferAttribute(sizes, 1));
      geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1));
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), starRadius * 1.1);

      const mat = new THREE.ShaderMaterial({
        uniforms: this.starUniforms,
        vertexShader: STAR_VERT,
        fragmentShader: STAR_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.AdditiveBlending,
        fog: false
      });

      this.stars = new THREE.Points(geo, mat);
      this.stars.frustumCulled = false;
      this.stars.renderOrder = -900;
      this.group.add(this.stars);
    }

    setPixelRatio(pr) {
      this.starUniforms.uPixelRatio.value = pr;
    }

    update(camPos, time) {
      this.group.position.copy(camPos);
      this.starUniforms.uTime.value = time;
    }
  }

  SNOW.NightSky = NightSky;
})();
