/* SNOW — экранный RTX-постобработчик (HDR RenderTarget + DepthTexture):
   1. Ray-Marched Volumetric Light (честный объёмный свет фонаря в атмосфере)
   2. Smart Glare & Anamorphic/Starburst Specular Highlights (умные блики от льда и фонаря)
   3. Filmic ACES ToneMapping + легкая оптическая хроматика */
(function () {
  'use strict';

  const SNOW = window.SNOW = window.SNOW || {};

  const POST_VERT = `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }
  `;

  const POST_FRAG = `
    precision highp float;

    uniform sampler2D uColorTex;
    uniform sampler2D uDepthTex;
    uniform vec2 uResolution;
    uniform float uTime;

    // Параметры камеры для восстановления 3D-позиции пикселя из глубины
    uniform mat4 uInvProj;
    uniform mat4 uCamWorld;
    uniform vec3 uCamPos;
    uniform float uNear;
    uniform float uFar;

    // Источник света (фонарь)
    uniform vec3 uLampPos;
    uniform vec3 uLampColor;
    uniform float uLampIntensity;
    uniform float uLampRange;

    // Настройки RTX-эффектов
    uniform float uVolumetric;    // сила объёмного света (0..2)
    uniform float uBloom;         // сила умного свечения бликов
    uniform float uGlare;         // сила лучистых бликов на льду и лампе
    uniform float uExposure;

    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    // Восстановление мировой позиции точки из буфера глубины
    vec3 worldPosFromDepth(vec2 uv, float depth) {
      vec4 ndc = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      vec4 viewPos = uInvProj * ndc;
      viewPos /= max(viewPos.w, 0.00001);
      return (uCamWorld * viewPos).xyz;
    }

    // Фазовая функция Хеньи-Гринштейна (рассеяние света в морозном воздухе)
    float hgPhase(float cosTheta, float g) {
      float g2 = g * g;
      return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(1.0 + g2 - 2.0 * g * cosTheta, 0.001), 1.5));
    }

    // Честный Ray-Marching объёмного света от фонаря вдоль луча взгляда
    vec3 traceVolumetric(vec3 ro, vec3 rd, float maxDist, float jitter) {
      const int STEPS = 20;
      float marchDist = min(maxDist, 36.0);
      float stepSize = marchDist / float(STEPS);
      vec3 accum = vec3(0.0);

      for (int i = 0; i < STEPS; i++) {
        float t = (float(i) + jitter) * stepSize;
        vec3 p = ro + rd * t;

        vec3 toLamp = uLampPos - p;
        float d2 = dot(toLamp, toLamp);
        float d = sqrt(d2);

        if (d < uLampRange * 1.45) {
          vec3 L = toLamp / max(d, 0.001);
          float cosTheta = dot(rd, L);

          float atten = 1.0 / (1.0 + 0.18 * d + 0.24 * d2);
          float edge = 1.0 - smoothstep(uLampRange * 0.65, uLampRange * 1.45, d);
          float phase = mix(0.25, hgPhase(cosTheta, 0.58), 0.75);

          float mist = 0.85 + 0.15 * sin(p.x * 1.4 + uTime * 0.6) * cos(p.z * 1.4 + uTime * 0.45);

          accum += uLampColor * (atten * edge * phase * mist * stepSize);
        }
      }
      return accum * uLampIntensity * 0.055 * uVolumetric;
    }

    // Выделение ярких участков (HDR порог для бликов)
    vec3 extractBright(vec3 c, float threshold) {
      float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
      float knee = max(0.0, lum - threshold);
      return c * (knee / max(lum, 0.0001));
    }

    // Умный многолучевой блик (Bloom + Starburst Glare на искрящемся снегу и лампе)
    vec3 sampleSmartGlare(vec2 uv) {
      vec2 texel = 1.0 / uResolution;
      vec3 bloom = vec3(0.0);
      vec3 glare = vec3(0.0);

      const int RINGS = 12;
      for (int i = 0; i < RINGS; i++) {
        float a = float(i) * 0.52359877;
        vec2 dir = vec2(cos(a), sin(a));
        vec3 s1 = texture2D(uColorTex, uv + dir * texel * 3.5).rgb;
        vec3 s2 = texture2D(uColorTex, uv + dir * texel * 11.0).rgb;
        vec3 s3 = texture2D(uColorTex, uv + dir * texel * 24.0).rgb;
        bloom += extractBright(s1, 0.78) * 0.50;
        bloom += extractBright(s2, 0.82) * 0.32;
        bloom += extractBright(s3, 0.88) * 0.18;
      }
      bloom /= float(RINGS);

      for (int axis = 0; axis < 3; axis++) {
        float ang = float(axis) * 1.04719755 + 0.25;
        vec2 d = vec2(cos(ang), sin(ang)) * texel;
        for (int k = 1; k <= 6; k++) {
          float fk = float(k);
          float w = exp(-fk * 0.42);
          vec2 off = d * (fk * 4.5);
          vec3 cA = extractBright(texture2D(uColorTex, uv + off).rgb, 0.92);
          vec3 cB = extractBright(texture2D(uColorTex, uv - off).rgb, 0.92);
          glare += (cA + cB) * w;
        }
      }
      glare *= 0.055 * uGlare;

      return bloom * uBloom + glare;
    }

    // ACES Filmic Tone Mapping
    vec3 acesFilm(vec3 x) {
      float a = 2.51;
      float b = 0.03;
      float c = 2.43;
      float d = 0.59;
      float e = 0.14;
      return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
    }

    void main() {
      vec2 toCenter = vUv - 0.5;
      float r2 = dot(toCenter, toCenter);
      vec2 caOffset = toCenter * r2 * 0.0032;

      vec3 col;
      col.r = texture2D(uColorTex, vUv + caOffset).r;
      col.g = texture2D(uColorTex, vUv).g;
      col.b = texture2D(uColorTex, vUv - caOffset).b;

      float rawDepth = texture2D(uDepthTex, vUv).r;
      vec3 worldPos = worldPosFromDepth(vUv, rawDepth);
      vec3 rayVec = worldPos - uCamPos;
      float dist = length(rayVec);
      vec3 rd = rayVec / max(dist, 0.0001);

      if (rawDepth > 0.9995) {
        dist = 36.0;
      }

      float jitter = hash(gl_FragCoord.xy + fract(uTime) * 137.0);

      if (uVolumetric > 0.001) {
        col += traceVolumetric(uCamPos, rd, dist, jitter);
      }

      if (uBloom > 0.001 || uGlare > 0.001) {
        col += sampleSmartGlare(vUv);
      }

      col *= uExposure;
      col = acesFilm(col);
      col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));

      gl_FragColor = vec4(col, 1.0);
    }
  `;

  class RTXPost {
    constructor(renderer, camera, lamp, opts) {
      const o = opts || {};
      this.renderer = renderer;
      this.camera = camera;
      this.enabled = o.enabled !== false;

      const rtOpts = {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: THREE.HalfFloatType,
        depthBuffer: true,
        stencilBuffer: false
      };

      this.target = new THREE.WebGLRenderTarget(1, 1, rtOpts);
      this.target.depthTexture = new THREE.DepthTexture(1, 1);
      this.target.depthTexture.type = THREE.UnsignedIntType;

      // Отдельный буфер фона для сквозного преломления через лёд
      this.bgTarget = new THREE.WebGLRenderTarget(1, 1, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: THREE.HalfFloatType
      });
      this.bgTexture = this.bgTarget.texture;

      this.uniforms = {
        uColorTex: { value: this.target.texture },
        uDepthTex: { value: this.target.depthTexture },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uTime: { value: 0 },

        uInvProj: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uCamPos: { value: new THREE.Vector3() },
        uNear: { value: camera.near },
        uFar: { value: camera.far },

        uLampPos: lamp ? lamp.uLampPos : { value: new THREE.Vector3(0, 5, 0) },
        uLampColor: lamp ? lamp.uLampColor : { value: new THREE.Color(1.0, 0.68, 0.38) },
        uLampIntensity: lamp ? lamp.uLampIntensity : { value: 9.0 },
        uLampRange: lamp ? lamp.uLampRange : { value: 11.0 },

        uVolumetric: { value: o.volumetric != null ? o.volumetric : 1.0 },
        uBloom: { value: o.bloom != null ? o.bloom : 0.65 },
        uGlare: { value: o.glare != null ? o.glare : 0.75 },
        uExposure: { value: o.exposure != null ? o.exposure : 1.05 }
      };

      this.material = new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        vertexShader: POST_VERT,
        fragmentShader: POST_FRAG,
        depthWrite: false,
        depthTest: false
      });

      const quadGeo = new THREE.PlaneGeometry(2, 2);
      this.quad = new THREE.Mesh(quadGeo, this.material);
      this.quad.frustumCulled = false;

      this.postScene = new THREE.Scene();
      this.postScene.add(this.quad);
      this.postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    }

    setSize(w, h, pr) {
      const rw = Math.max(1, Math.floor(w * pr));
      const rh = Math.max(1, Math.floor(h * pr));
      this.target.setSize(rw, rh);
      this.uniforms.uResolution.value.set(rw, rh);
      this.bgTarget.setSize(rw, rh);
    }

    render(scene, time, iceBlock) {
      if (!this.enabled) {
        this.renderer.render(scene, this.camera);
        return;
      }

      // 1. Рендерим фон без ледяной глыбы, чтобы она могла его преломлять
      if (iceBlock) iceBlock.mesh.visible = false;
      this.renderer.setRenderTarget(this.bgTarget);
      this.renderer.clear();
      this.renderer.render(scene, this.camera);

      // 2. Рендерим полную сцену (вместе с глыбой) в основной HDR-буфер
      if (iceBlock) iceBlock.mesh.visible = true;
      this.renderer.setRenderTarget(this.target);
      this.renderer.clear();
      this.renderer.render(scene, this.camera);

      // 3. Постобработка (объёмный свет + блики + тонемаппинг)
      this.camera.updateMatrixWorld();
      this.uniforms.uInvProj.value.copy(this.camera.projectionMatrixInverse);
      this.uniforms.uCamWorld.value.copy(this.camera.matrixWorld);
      this.uniforms.uCamPos.value.copy(this.camera.position);
      this.uniforms.uTime.value = time;

      this.renderer.setRenderTarget(null);
      this.renderer.render(this.postScene, this.postCam);
    }
  }

  SNOW.RTXPost = RTXPost;
})();

