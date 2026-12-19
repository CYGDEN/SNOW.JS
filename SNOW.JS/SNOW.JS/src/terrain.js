/* SNOW — меш снежного поля и ночной шейдер.
   Свет фонаря считается прямо во фрагментном шейдере: снег получает тёплое
   пятно, рельефные искры, эффект свежеосевших микро-снежинок и холодный остаток ночного неба. */
(function () {
  'use strict';

  const SNOW = window.SNOW = window.SNOW || {};

  function colorFrom(arr, fallback) {
    const a = arr || fallback;
    return new THREE.Color().setRGB(a[0], a[1], a[2]);
  }

  const VERT = `
    uniform sampler2D uHeight;
    uniform float uRes;
    uniform float uWorld;

    varying vec3  vWorldPos;
    varying vec3  vNrm;
    varying vec2  vUv;
    varying float vH;

    float bil(sampler2D t, vec2 uv) { return texture2D(t, uv).r; }

    void main() {
      vUv = uv;
      float h = bil(uHeight, uv);
      vH = h;

      float e = 1.6 / uRes;
      float hL = bil(uHeight, uv - vec2(e, 0.0));
      float hR = bil(uHeight, uv + vec2(e, 0.0));
      float hD = bil(uHeight, uv - vec2(0.0, e));
      float hU = bil(uHeight, uv + vec2(0.0, e));

      float span = 2.0 * e * uWorld;
      float gx = (hR - hL) / span;
      float gz = -(hU - hD) / span;
      vNrm = normalize(vec3(-gx, 1.0, -gz));

      vec3 p = position;
      p.y += h;
      vec4 wp = modelMatrix * vec4(p, 1.0);
      vWorldPos = wp.xyz;
      gl_Position = projectionMatrix * viewMatrix * wp;
    }
  `;

  const FRAG = `
    precision highp float;

    uniform sampler2D uHeight;
    uniform sampler2D uPackTex;
    uniform float uRes;
    uniform float uWorld;

    // фонарь (общие uniform-ы с Lamppost и частицами)
    uniform vec3  uLampPos;
    uniform vec3  uLampColor;
    uniform float uLampIntensity;
    uniform float uLampRange;

    // ночная атмосфера
    uniform vec3  uSkyCol;
    uniform vec3  uGndCol;
    uniform float uAmbient;
    uniform vec3  uFogCol;
    uniform vec3  uCamPos;
    uniform float uTime;
    uniform float uFogDensity;
    uniform float uGlitter;
    uniform float uFresnel;

    varying vec3  vWorldPos;
    varying vec3  vNrm;
    varying vec2  vUv;
    varying float vH;

    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }

    float vnoise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
                 mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
    }

    // Свежеосевшие снежинки на поверхности (два слоя масштаба)
    float settledLayer(vec2 q, float scale, float density, float speed, float t) {
      vec2 grid = q * scale;
      vec2 cell = floor(grid);
      vec2 f = fract(grid) - 0.5;
      float rnd = hash(cell);
      if (rnd < density) return 0.0;
      vec2 offset = (vec2(hash(cell + 13.7), hash(cell + 29.3)) - 0.5) * 0.55;
      float d = length(f - offset);
      float cycle = fract(t * speed + rnd * 19.0);
      float life = smoothstep(0.0, 0.14, cycle) * (1.0 - smoothstep(0.60, 1.0, cycle));
      float dotMask = smoothstep(0.28, 0.04, d);
      return dotMask * life * (0.45 + 0.55 * fract(rnd * 31.0));
    }

    void main() {
      vec3 toCam = uCamPos - vWorldPos;
      float dist = length(toCam);
      vec3 V = toCam / max(dist, 0.0001);

      // ---- крупный рельеф прямо из карты высот: чёткие края следов ----
      float e = 2.0 / uRes;
      float hC = texture2D(uHeight, vUv).r;
      float hL = texture2D(uHeight, vUv - vec2(e, 0.0)).r;
      float hR = texture2D(uHeight, vUv + vec2(e, 0.0)).r;
      float hD = texture2D(uHeight, vUv - vec2(0.0, e)).r;
      float hU = texture2D(uHeight, vUv + vec2(0.0, e)).r;

      float span = 2.0 * e * uWorld;
      float gx = (hR - hL) / span;
      float gz = -(hU - hD) / span;
      vec3 nGeo = normalize(vec3(-gx, 1.0, -gz));

      // вогнутость -> затенение (следы, ямки)
      float curv = (hL + hR + hD + hU - 4.0 * hC);
      float ao = clamp(1.0 - curv * 5.0, 0.48, 1.0);

      float cVal = texture2D(uPackTex, vUv).r;
      float packed = clamp(cVal * 1.15 + 0.175, 0.0, 1.0);

      // ---- микрорельеф: крупа, заструги, ветровые бороздки ----
      float fade = exp(-dist * 0.11);
      vec2 q = vWorldPos.xz;

      float g0 = vnoise(q * 19.0);
      float g1 = vnoise(q * 58.0 + 5.3);
      float b0 = vnoise(q * 19.0 + vec2(0.17, 0.0)) - g0;
      float b1 = vnoise(q * 58.0 + vec2(5.3 + 0.2, 5.3)) - g1;
      float b2 = vnoise(q * 19.0 + vec2(0.0, 0.17)) - g0;
      float b3 = vnoise(q * 58.0 + vec2(5.3, 5.3 + 0.2)) - g1;

      float ripArg = dot(q, vec2(0.82, 0.57)) * 13.0 + vnoise(q * 2.2) * 7.0;
      float rip = sin(ripArg);
      vec2 ripD = vec2(0.82, 0.57) * cos(ripArg) * 15.0;

      vec3 micro = vec3(-(b0 * 2.2 + b1 * 3.0) - ripD.x * rip * 0.024,
                        0.0,
                        -(b2 * 2.2 + b3 * 3.0) - ripD.y * rip * 0.024) * fade;

      // объединяем нормаль с микрорельефом
      vec3 n = normalize(nGeo + micro * (0.42 - 0.20 * packed));
      n = normalize(mix(vNrm, n, 0.72));

      // ---- материал ----
      vec3 albedo = mix(vec3(0.86, 0.90, 0.965), vec3(0.77, 0.82, 0.915), packed * 0.55);
      albedo *= 0.94 + 0.06 * smoothstep(0.0, 0.16, vH);

      // ---- эффект прилипших свежих снежинок на поверхности ----
      float nearFlakeFade = exp(-dist * 0.15);
      float flakes = 0.0;
      if (nearFlakeFade > 0.015) {
        float fLarge = settledLayer(q, 38.0, 0.76, 0.055, uTime);
        float fSmall = settledLayer(q + vec2(7.3, 4.1), 82.0, 0.70, 0.085, uTime);
        flakes = (fLarge * 0.75 + fSmall * 0.55) * nearFlakeFade;
        albedo = mix(albedo, vec3(0.97, 0.985, 1.0), clamp(flakes * 0.48, 0.0, 0.55));
      }

      // ---- фонарь: единственный источник света ----
      vec3 toLamp = uLampPos - vWorldPos;
      float lampDist = length(toLamp);
      vec3 L = toLamp / max(lampDist, 0.0001);

      float ndl = dot(n, L);
      float diff = max(ndl, 0.0);
      float wrap = clamp(ndl * 0.5 + 0.55, 0.0, 1.0);
      diff = mix(diff, wrap * wrap, 0.42);

      float window = 1.0 - smoothstep(uLampRange * 0.72, uLampRange, lampDist);
      float atten = 1.0 / (1.0 + 0.25 * lampDist + 0.22 * lampDist * lampDist);
      float lampGain = uLampIntensity * atten * window;

      // ---- холодный ночной остаток ----
      vec3 amb = mix(uGndCol, uSkyCol, clamp(n.y * 0.5 + 0.5, 0.0, 1.0));

      vec3 col = albedo * (amb * uAmbient + uLampColor * (lampGain * diff)) * ao;

      // свежие осевшие снежинки ловят мягкий тёплый отблеск фонаря
      if (flakes > 0.001) {
        col += uLampColor * (lampGain * flakes * 0.14 * (0.35 + 0.65 * diff));
      }

      // ---- искры: кристаллики ловят свет фонаря ----
      if (fade > 0.02 && uGlitter > 0.0) {
        vec3 nS = normalize(n + vec3(
          vnoise(q * 240.0) - 0.5,
          0.0,
          vnoise(q * 240.0 + 37.1) - 0.5) * 1.5 * fade);
        vec3 Hv = normalize(L + V);
        float spec = pow(max(dot(nS, Hv), 0.0), 80.0);
        col += uLampColor * (lampGain * uGlitter * spec * (0.25 + 0.55 * packed + flakes * 0.5) * 1.25 * ao * fade);
      }

      // ---- кромка: слабый холодный блик неба ----
      float fres = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 4.0);
      col += uSkyCol * (fres * uFresnel);

      // ---- ночная мгла: дальше от камеры всё тонет в темноте ----
      float fog = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
      col = mix(col, uFogCol, clamp(fog, 0.0, 1.0));

      gl_FragColor = vec4(col, 1.0);

      #include <tonemapping_fragment>
      #include <encodings_fragment>
    }
  `;

  class SnowTerrain {
    constructor(field, opts) {
      const o = opts || {};
      const night = o.night || {};
      const lamp = o.lamp || null;
      this.field = field;

      const seg = o.segments || 512;
      const geo = new THREE.PlaneGeometry(field.size, field.size, seg, seg);
      geo.rotateX(-Math.PI / 2);

      this.uniforms = {
        uHeight: { value: field.texH },
        uPackTex: { value: field.texC },
        uRes: { value: field.N },
        uWorld: { value: field.size },

        uLampPos: lamp ? lamp.uLampPos : { value: new THREE.Vector3(0, 5, 0) },
        uLampColor: lamp ? lamp.uLampColor : { value: new THREE.Color(1.0, 0.68, 0.38) },
        uLampIntensity: lamp ? lamp.uLampIntensity : { value: 0.0 },
        uLampRange: lamp ? lamp.uLampRange : { value: 1.0 },

        uSkyCol: { value: colorFrom(night.ambientSky, [0.020, 0.034, 0.074]) },
        uGndCol: { value: colorFrom(night.ambientGround, [0.006, 0.011, 0.026]) },
        uAmbient: { value: night.ambient != null ? night.ambient : 0.62 },
        uFogCol: { value: colorFrom(night.fogColor, [0.004, 0.008, 0.018]) },
        uCamPos: { value: new THREE.Vector3() },
        uTime: { value: 0 },
        uFogDensity: { value: night.fogDensity != null ? night.fogDensity : 0.043 },
        uGlitter: { value: night.glitter != null ? night.glitter : 0.45 },
        uFresnel: { value: night.fresnel != null ? night.fresnel : 0.10 }
      };

      const mat = new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        vertexShader: VERT,
        fragmentShader: FRAG
      });

      this.mesh = new THREE.Mesh(geo, mat);
      this.mesh.frustumCulled = false;
    }

    update(camPos, time) {
      this.uniforms.uCamPos.value.copy(camPos);
      this.uniforms.uTime.value = time;
    }
  }

  SNOW.SnowTerrain = SnowTerrain;
})();

