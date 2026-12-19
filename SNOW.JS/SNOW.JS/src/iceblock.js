/* SNOW — отдельная глыба настоящего льда:
   PBR-блики (GGX), преломление фона с дисперсией, внутренняя глубина с трещинами (Parallax)
   и подповерхностное янтарное свечение от фонаря. */
(function () {
  'use strict';

  const SNOW = window.SNOW = window.SNOW || {};

  function hash2(x, y) {
    let n = (x * 374761393 + y * 668265263) | 0;
    n = (n ^ (n >> 13)) | 0;
    n = (n * 1274126177) | 0;
    return ((n ^ (n >> 16)) >>> 0) / 4294967295;
  }

  const ICE_VERT = `
    varying vec3 vWorldPos;
    varying vec3 vNormal;
    varying vec3 vLocalPos;
    varying vec4 vClipPos;

    void main() {
      vLocalPos = position;
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorldPos = wp.xyz;
      vNormal = normalize(mat3(modelMatrix) * normal);
      vClipPos = projectionMatrix * viewMatrix * wp;
      gl_Position = vClipPos;
    }
  `;

  const ICE_FRAG = `
    precision highp float;

    uniform sampler2D uSceneTex;     // буфер сцены за льдом для преломления
    uniform float uHasSceneTex;
    uniform vec3 uCamPos;
    uniform float uTime;

    // Фонарь
    uniform vec3 uLampPos;
    uniform vec3 uLampColor;
    uniform float uLampIntensity;
    uniform float uLampRange;

    // Небо для отражений Френеля
    uniform vec3 uSkyCol;
    uniform vec3 uHorizonCol;

    varying vec3 vWorldPos;
    varying vec3 vNormal;
    varying vec3 vLocalPos;
    varying vec4 vClipPos;

    float hash3(vec3 p) {
      p = fract(p * vec3(443.897, 441.423, 437.195));
      p += dot(p, p.yzx + 19.19);
      return fract((p.x + p.y) * p.z);
    }

    float noise3(vec3 p) {
      vec3 i = floor(p);
      vec3 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x),
            mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
        mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x),
            mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y),
        f.z
      );
    }

    // Гребневой 3D-шум для внутренних трещин и слоёв заморозки
    float crack3D(vec3 p) {
      float n = noise3(p) * 2.0 - 1.0;
      return pow(1.0 - abs(n), 7.0);
    }

    // PBR GGX Distribution для острых зеркальных бликов на сколах льда
    float distributionGGX(vec3 N, vec3 H, float roughness) {
      float a = roughness * roughness;
      float a2 = a * a;
      float NdotH = max(dot(N, H), 0.0);
      float denom = (NdotH * NdotH * (a2 - 1.0) + 1.0);
      return a2 / max(3.14159265 * denom * denom, 0.0001);
    }

    void main() {
      vec3 V = normalize(uCamPos - vWorldPos);

      // --- 1. Микро-рельеф сколов и талых борозд на поверхности льда ---
      vec3 p = vWorldPos * 3.8;
      float eps = 0.03;
      float n0 = noise3(p) * 0.65 + noise3(p * 2.7) * 0.35;
      vec3 grad = vec3(
        noise3(p + vec3(eps, 0.0, 0.0)) - n0,
        noise3(p + vec3(0.0, eps, 0.0)) - n0,
        noise3(p + vec3(0.0, 0.0, eps)) - n0
      ) / eps;

      // Сочетаем жёсткую грань скола (vNormal) с волнистой поверхностью льда
      vec3 N = normalize(vNormal + grad * 0.16);
      if (!gl_FrontFacing) N = -N;

      float NdotV = clamp(dot(N, V), 0.001, 1.0);

      // --- 2. Экранное преломление с хроматической дисперсией ---
      vec2 screenUV = (vClipPos.xy / max(vClipPos.w, 0.0001)) * 0.5 + 0.5;
      // Вектор преломления (коэффициент преломления льда IOR = 1.31)
      vec3 refrVec = refract(-V, N, 1.0 / 1.31);
      vec2 refrOffset = (N.xy - vNormal.xy * 0.4 + refrVec.xy * 0.25) * 0.075;

      vec3 refractedBg = vec3(0.04, 0.08, 0.14);
      if (uHasSceneTex > 0.5) {
        // Разделяем R, G, B каналы для эффекта призмы по краям граней
        float r = texture2D(uSceneTex, clamp(screenUV + refrOffset * 1.12, 0.002, 0.998)).r;
        float g = texture2D(uSceneTex, clamp(screenUV + refrOffset * 1.00, 0.002, 0.998)).g;
        float b = texture2D(uSceneTex, clamp(screenUV + refrOffset * 0.88, 0.002, 0.998)).b;
        refractedBg = vec3(r, g, b);
      }

      // --- 3. Внутренний объём льда: трещины и вмёрзшие пузырьки (Parallax Ray-March) ---
      vec3 innerAccum = vec3(0.0);
      float innerDensity = 0.0;
      const int LAYERS = 6;
      for (int i = 0; i < LAYERS; i++) {
        float depth = (float(i) + 0.5) * 0.16;
        vec3 samplePos = vWorldPos + refrVec * depth;

        // Внутренние трещины
        float c1 = crack3D(samplePos * 2.4 + vec3(1.2, 0.5, -0.8));
        float c2 = crack3D(samplePos * 5.2 - vec3(0.4, 2.1, 1.7)) * 0.55;
        // Вмёрзшие микро-пузырьки воздуха
        float bubbles = smoothstep(0.79, 0.88, noise3(samplePos * 18.0));

        float layerVal = (c1 + c2 + bubbles * 0.65) * exp(-depth * 1.3);
        innerDensity += layerVal * 0.28;
      }

      // --- 4. Свет фонаря: PBR-блики (GGX) + Подповерхностное свечение (SSS) ---
      vec3 toLamp = uLampPos - vWorldPos;
      float lampDist = length(toLamp);
      vec3 L = toLamp / max(lampDist, 0.0001);
      vec3 H = normalize(L + V);

      float atten = 1.0 / (1.0 + 0.20 * lampDist + 0.18 * lampDist * lampDist);
      float window = 1.0 - smoothstep(uLampRange * 0.75, uLampRange * 1.25, lampDist);
      float lampGain = uLampIntensity * atten * window;

      // Острый ледяной блик GGX (низкая шероховатость = 0.11)
      float roughness = clamp(0.09 + innerDensity * 0.12, 0.08, 0.28);
      float D = distributionGGX(N, H, roughness);
      float NdotL = max(dot(N, L), 0.0);
      vec3 specular = uLampColor * (D * NdotL * lampGain * 0.38);

      // Подповерхностное рассеивание (свет фонаря "застревает" в трещинах и пузырьках внутри глыбы)
      float backLight = pow(clamp(dot(V, -L) * 0.5 + 0.5, 0.0, 1.0), 2.5);
      float sss = (0.35 + backLight * 1.15) * (0.25 + innerDensity * 1.35);
      vec3 innerWarm = uLampColor * (lampGain * sss * 0.24);

      // Холодный ледяной оттенок толщины (поглощение красного в глубоком льду)
      vec3 iceTint = vec3(0.58, 0.78, 0.96);
      vec3 coldInternal = mix(uHorizonCol, uSkyCol, 0.6) * (0.55 + innerDensity * 1.2) * iceTint;

      // Сквозной свет с учётом поглощения толщей льда
      vec3 transmitted = refractedBg * iceTint * exp(-innerDensity * 0.65) + innerWarm + coldInternal;

      // --- 5. Отражения по закону Френеля (небо, горизонт, отблеск фонаря) ---
      float F0 = 0.018; // базовое отражение льда
      float fresnel = F0 + (1.0 - F0) * pow(1.0 - NdotV, 4.2);

      vec3 R = reflect(-V, N);
      float skyUp = clamp(R.y * 0.5 + 0.5, 0.0, 1.0);
      vec3 envRefl = mix(uHorizonCol * 1.3, uSkyCol * 2.2, pow(skyUp, 0.65));

      // Отражение самого ореола фонаря в зеркальной грани льда
      float lampRefl = pow(max(dot(R, L), 0.0), 28.0);
      envRefl += uLampColor * (lampRefl * lampGain * 0.45);

      // Собираем финальный физический цвет льда
      vec3 finalCol = mix(transmitted, envRefl, clamp(fresnel * 1.15, 0.0, 0.96)) + specular;

      // Мягкие края в основании, где глыба уходит в сугроб
      float snowBlend = smoothstep(-0.35, -0.05, vLocalPos.y);
      float alpha = mix(0.95, 0.88, (1.0 - fresnel) * (1.0 - innerDensity * 0.5)) * mix(0.6, 1.0, snowBlend);

      gl_FragColor = vec4(finalCol, clamp(alpha, 0.45, 0.98));
    }
  `;

  class IceBlock {
    /* opts: x, z, scale, lamp, field, postfx, sky */
    constructor(opts) {
      const o = opts || {};
      const field = o.field || null;
      const lamp = o.lamp || null;
      const postfx = o.postfx || null;
      const sky = o.sky || null;

      const x = o.x != null ? o.x : -3.4;
      const z = o.z != null ? o.z : 3.2;
      const gy = field ? field.surface(x, z) : 0.4;

      this.x = x;
      this.z = z;
      this.group = new THREE.Group();
      this.group.name = 'ice-block';

      // Создаём сколотую кристаллическую форму глыбы (высота ~ 1.45 м)
      const geo = new THREE.DodecahedronGeometry(1.0, 2);
      const pos = geo.attributes.position;
      const sx = o.scaleX != null ? o.scaleX : 0.95;
      const sy = o.scaleY != null ? o.scaleY : 1.35;
      const sz = o.scaleZ != null ? o.scaleZ : 0.85;

      for (let i = 0; i < pos.count; i++) {
        let vx = pos.getX(i);
        let vy = pos.getY(i);
        let vz = pos.getZ(i);

        // Вытягиваем вверх и сужаем к вершине как природный торос
        const topTaper = vy > 0 ? (1.0 - vy * 0.28) : 1.0;
        // Крупные плоские грани скола
        const facet = 0.84 + 0.28 * hash2(Math.round(vx * 3.1), Math.round(vz * 3.1 + vy * 2.0));

        vx *= sx * topTaper * facet;
        vy *= sy * (0.9 + 0.18 * hash2(Math.round(vy * 4.0), 7));
        vz *= sz * topTaper * facet;

        pos.setXYZ(i, vx, vy, vz);
      }
      geo.computeVertexNormals();

      this.uniforms = {
        uSceneTex: { value: postfx ? postfx.bgTexture : null },
        uHasSceneTex: { value: postfx ? 1.0 : 0.0 },
        uCamPos: { value: new THREE.Vector3() },
        uTime: { value: 0 },

        uLampPos: lamp ? lamp.uLampPos : { value: new THREE.Vector3(0, 5, 0) },
        uLampColor: lamp ? lamp.uLampColor : { value: new THREE.Color(1.0, 0.68, 0.38) },
        uLampIntensity: lamp ? lamp.uLampIntensity : { value: 9.0 },
        uLampRange: lamp ? lamp.uLampRange : { value: 11.0 },

        uSkyCol: sky ? sky.uniforms.uZenith : { value: new THREE.Color(0.01, 0.025, 0.06) },
        uHorizonCol: sky ? sky.uniforms.uHorizon : { value: new THREE.Color(0.015, 0.03, 0.07) }
      };

      const mat = new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        vertexShader: ICE_VERT,
        fragmentShader: ICE_FRAG,
        transparent: true,
        depthWrite: true,
        side: THREE.FrontSide
      });

      this.mesh = new THREE.Mesh(geo, mat);
      this.mesh.position.set(x, gy + sy * 0.42, z);
      this.mesh.rotation.y = 0.45;
      this.mesh.renderOrder = 12; // рисуется после непрозрачной сцены, чтобы видеть фон
      this.group.add(this.mesh);

      // Вокруг основания глыбы чуть приминаем снег и делаем ледяную корку
      if (field) {
        field.stampCrater(x, z, Math.max(sx, sz) * 1.15, 0.08);
      }

      this.collider = {
        x: x,
        z: z,
        radius: Math.max(sx, sz) * 0.78
      };
    }

    update(camPos, time) {
      this.uniforms.uCamPos.value.copy(camPos);
      this.uniforms.uTime.value = time;
    }
  }

  SNOW.IceBlock = IceBlock;
})();

