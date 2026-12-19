/* SNOW — сборка ночной сцены и главный цикл.
   Здесь только оркестрация: модули про свет, небо, снег, ландшафт, лёд и игрока
   подключаются отдельными файлами и настраиваются через CONFIG. */
(function () {
  'use strict';

  const SNOW = window.SNOW;
  const CFG = SNOW.CONFIG;

  const canvas = document.createElement('canvas');
  document.body.insertBefore(canvas, document.body.firstChild);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, CFG.renderer.maxPixelRatio));
  renderer.outputEncoding = THREE.LinearEncoding;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setClearColor(0x010206, 1);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x010206);
  const baseFov = (CFG.camera && CFG.camera.baseFov) || 74;
  const camera = new THREE.PerspectiveCamera(baseFov, 1, 0.04, 700);

  /* ---------------- мир ---------------- */
  const field = new SNOW.SnowField(CFG.world);
  field.fill();

  // Ландшафт в стиле HL2: ледяное пятно и неровности
  const landscape = SNOW.Landscape ? new SNOW.Landscape(field, {
    iceCenter: { x: -6.5, z: -4.5 },
    iceRadius: 6.8,
    roughRadius: 11.5,
    propsCount: 18
  }) : null;
  if (landscape) scene.add(landscape.group);

  const lamp = new SNOW.Lamppost(CFG.lamp, field);
  scene.add(lamp.group);

  const terrain = new SNOW.SnowTerrain(field, {
    segments: CFG.world.segments,
    night: CFG.night,
    lamp: lamp.uniforms
  });
  scene.add(terrain.mesh);

  const sky = new SNOW.NightSky(CFG.sky);
  scene.add(sky.group);

  const fall = new SNOW.Snowfall(CFG.snow.count, Object.assign({}, CFG.snow, { lamp: lamp.uniforms }));
  scene.add(fall.points);

  const spray = new SNOW.Spray(CFG.spray.max, Object.assign({}, CFG.spray, { lamp: lamp.uniforms }));
  scene.add(spray.points);

  const colliders = [lamp.collider];
  if (landscape) Array.prototype.push.apply(colliders, landscape.colliders);

  const player = new SNOW.Player(field, spray, camera, Object.assign({}, CFG.player, CFG.camera, {
    colliders: colliders
  }));
  player.y = field.surface(player.x, player.z) - 0.12;
  player.sink = 0.12;
  player.update(0, null);

  /* ---------------- экранный RTX-постпроцесс ---------------- */
  const postfx = new SNOW.RTXPost(renderer, camera, lamp.uniforms, CFG.postfx);

  /* ---------------- отдельная глыба льда с PBR и преломлением ---------------- */
  const iceBlock = SNOW.IceBlock ? new SNOW.IceBlock({
    x: -3.2,
    z: 3.4,
    scaleX: 0.95,
    scaleY: 1.45,
    scaleZ: 0.85,
    lamp: lamp.uniforms,
    field: field,
    postfx: postfx,
    sky: sky
  }) : null;
  if (iceBlock) {
    scene.add(iceBlock.group);
    player.colliders.push(iceBlock.collider);
  }

  /* ---------------- ввод ---------------- */
  let started = false;
  let locked = false;
  const input = { keys: Object.create(null), jump: false, zoom: false };
  const intro = document.getElementById('intro');
  const hint = document.getElementById('hint');

  function start() {
    if (started) return;
    started = true;
    intro.classList.add('gone');
    hint.classList.add('show');
    setTimeout(function () { hint.classList.remove('show'); }, 6000);
    player.initAudio();
    if (player.audio && player.audio.state === 'suspended') player.audio.resume();
    requestLock();
  }

  function requestLock() {
    try {
      const p = canvas.requestPointerLock && canvas.requestPointerLock();
      if (p && p.catch) p.catch(function () {});
    } catch (e) { /* ignore */ }
  }

  intro.addEventListener('click', start);
  canvas.addEventListener('click', function () { if (started && !locked) requestLock(); });

  document.addEventListener('pointerlockchange', function () {
    locked = document.pointerLockElement === canvas;
    if (locked) hint.classList.remove('show');
    else input.zoom = false;
  });

  document.addEventListener('mousemove', function (e) {
    if (!locked) return;
    player.addLook(e.movementX || 0, e.movementY || 0, 0.0021);
  });

  // Зум по удержанию правой кнопки мыши
  window.addEventListener('mousedown', function (e) {
    if (started && locked && e.button === 2) input.zoom = true;
  });
  window.addEventListener('mouseup', function (e) {
    if (e.button === 2) input.zoom = false;
  });
  window.addEventListener('contextmenu', function (e) {
    e.preventDefault();
  });

  window.addEventListener('keydown', function (e) {
    if (!started) {
      if (e.code === 'Enter' || e.code === 'Space') { start(); e.preventDefault(); }
      return;
    }
    input.keys[e.code] = true;
    if (e.code === 'Space') { input.jump = true; e.preventDefault(); }
    if (e.code.indexOf('Arrow') === 0) e.preventDefault();

    // Свежий снег по клавише R (с сохранением льда, неровностей и примятости под глыбой)
    if (e.code === 'KeyR') {
      field.fill();
      if (landscape) landscape.applyTerrain();
      if (iceBlock) field.stampCrater(iceBlock.x, iceBlock.z, 1.1, 0.08);
      spray.n = 0;
    }

    // Свободная камера (Fly-режим) по клавише F
    if (e.code === 'KeyF') {
      player.camRig.toggleFly({ x: player.x, y: player.y, z: player.z, eye: player.eye });
    }

    // Вкл / Выкл экранный RTX-шейдер по клавише G
    if (e.code === 'KeyG') {
      postfx.enabled = !postfx.enabled;
      renderer.outputEncoding = postfx.enabled ? THREE.LinearEncoding : THREE.sRGBEncoding;
      renderer.toneMapping = postfx.enabled ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    }
  });

  window.addEventListener('keyup', function (e) {
    input.keys[e.code] = false;
    if (e.code === 'Space') input.jump = false;
  });

  window.addEventListener('blur', function () {
    input.keys = Object.create(null);
    input.zoom = false;
    input.jump = false;
  });

  /* ---------------- размер и масштаб частиц ---------------- */
  function updateParticleScale() {
    const h = window.innerHeight;
    const pr = renderer.getPixelRatio();
    const scale = (h * pr) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)));
    fall.uniforms.uScale.value = scale;
    spray.uniforms.uScale.value = scale;
  }

  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    const pr = renderer.getPixelRatio();
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();

    postfx.setSize(w, h, pr);
    updateParticleScale();
    sky.setPixelRatio(pr);
  }
  window.addEventListener('resize', resize);
  resize();

  /* ---------------- главный цикл ---------------- */
  const clock = new THREE.Clock();

  function frame() {
    requestAnimationFrame(frame);
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;

    if (started) {
      player.update(dt, input);
      if (player.camRig.fovChanged) {
        updateParticleScale();
      }
      field.accumulate(dt);
    }
    field.flush(renderer);

    lamp.update(t);
    terrain.update(camera.position, t);
    sky.update(camera.position, t);
    fall.update(dt, camera.position);
    spray.update(dt);
    if (iceBlock) iceBlock.update(camera.position, t);

    postfx.render(scene, t, iceBlock);
  }

  window.__snow = {
    field, landscape, player, camera, terrain, spray, fall, lamp, sky, iceBlock, postfx, scene, renderer, config: CFG
  };

  frame();
})();

