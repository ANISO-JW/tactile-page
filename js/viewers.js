// Interactive parts of the project page:
//  1) hand replay  — MuJoCo recording (exp/tools/web_export.py) played back in three.js, orbit with the mouse
//  2) fingertip    — split42r shell + bump sheet, orbit with the mouse
//  3) bump widget  — sliders for normal / shear force, bump tilts, taxels and s update
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const dark = () => {
  const t = document.documentElement.dataset.theme;
  if (t) return t === 'dark';
  return matchMedia('(prefers-color-scheme: dark)').matches;
};

// ------------------------------------------------------------------ shared stage
function makeStage(el, { up = [0, 0, 1], near = 0.001, far = 20 } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  el.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, near, far);
  camera.up.set(...up);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(up[2] ? 0.6 : 1, up[2] ? -0.4 : 1.5, up[2] ? 1.0 : 1);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xffffff, 0.5);
  fill.position.set(-1, 0.6, -0.3);
  scene.add(fill);
  const setBg = () => { scene.background = new THREE.Color(dark() ? 0x1b1e23 : 0xeef1f5); };
  setBg();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', setBg);
  const resize = () => {
    const w = el.clientWidth, h = el.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(resize).observe(el);
  resize();
  let visible = true;
  new IntersectionObserver(es => { visible = es[0].isIntersecting; }).observe(el);
  const hooks = [];
  const tick = (now) => {
    requestAnimationFrame(tick);
    if (!visible) return;
    hooks.forEach(f => f(now));
    controls.update();
    renderer.render(scene, camera);
  };
  requestAnimationFrame(tick);
  return { renderer, scene, camera, controls, onFrame: f => hooks.push(f) };
}

function fitCamera(stage, box, dir) {
  const c = box.getCenter(new THREE.Vector3());
  const r = box.getSize(new THREE.Vector3()).length() * 0.5;
  const dist = r / Math.sin(THREE.MathUtils.degToRad(stage.camera.fov * 0.5)) * 0.95;
  stage.camera.position.copy(c).add(new THREE.Vector3(...dir).normalize().multiplyScalar(dist));
  stage.controls.target.copy(c);
  stage.camera.near = dist / 100; stage.camera.far = dist * 20;
  stage.camera.updateProjectionMatrix();
}

const loadGLB = url => new Promise((res, rej) => new GLTFLoader().load(url, res, undefined, rej));

// ------------------------------------------------------------------ colour helpers
const C_IDLE = new THREE.Color(0x9aa3ad), C_LOW = new THREE.Color(0x3b82f6),
  C_MID = new THREE.Color(0xf59e0b), C_SLIP = new THREE.Color(0xef4444);
function bumpColor(fn, util, out) {
  if (fn < 0.005) return out.copy(C_IDLE);
  if (util >= 0.98) return out.copy(C_SLIP);
  if (util < 0.6) return out.copy(C_LOW).lerp(C_MID, util / 0.6);
  return out.copy(C_MID).lerp(C_SLIP, (util - 0.6) / 0.38);
}
function heat(v) {           // 0..1 -> dark blue .. yellow (viridis-like, 5 stops)
  const st = [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]];
  v = Math.min(1, Math.max(0, v)) * (st.length - 1);
  const i = Math.min(st.length - 2, Math.floor(v)), f = v - i;
  return st[i].map((a, k) => Math.round(a + (st[i + 1][k] - a) * f));
}

// ------------------------------------------------------------------ 1) hand replay
async function loadRun(base, name) {
  const meta = await (await fetch(`${base}/${name}.json`)).json();
  const buf = await (await fetch(`${base}/${meta.bin}`)).arrayBuffer();
  const arr = {};
  for (const [k, b] of Object.entries(meta.blocks)) {
    const n = b.shape.reduce((a, c) => a * c, 1);
    arr[k] = new Float32Array(buf, b.offset, n);
  }
  // per-frame summaries for the chart and readouts
  const P = meta.pads.length, NB = meta.blocks.fn.shape[2], F = meta.frames;
  const pi = meta.pads.indexOf('index'), pt = meta.pads.indexOf('thumb');
  meta.grip = new Float32Array(F); meta.nslip = new Uint8Array(F); meta.nloaded = new Uint8Array(F);
  let gmax = 1;
  for (let f = 0; f < F; f++) {
    let si = 0, st = 0, ns = 0, nl = 0;
    for (let b = 0; b < NB; b++) {
      si += arr.fn[(f * P + pi) * NB + b]; st += arr.fn[(f * P + pt) * NB + b];
      for (const p of [pi, pt]) if (arr.fn[(f * P + p) * NB + b] > 0.005) { nl++; if (arr.util[(f * P + p) * NB + b] >= 0.98) ns++; }
    }
    meta.grip[f] = si + st; meta.nslip[f] = ns; meta.nloaded[f] = nl;
  }
  for (let i = 0; i < arr.grid.length; i++) gmax = Math.max(gmax, arr.grid[i]);
  meta.gmax = gmax; meta.NB = NB; meta.P = P;
  return { meta, arr };
}

async function handViewer(root) {
  const base = root.dataset.base, names = root.dataset.runs.split(',');
  const view = root.querySelector('.view');
  const stage = makeStage(view, { up: [0, 0, 1] });
  root._stage = stage;   // handy for tuning the camera from the console
  const status = root.querySelector('.loading');
  let gltf, runs = {};
  try {
    gltf = await loadGLB(`${base}/hand.glb`);
    for (const n of names) runs[n] = await loadRun(base, n);
  } catch (e) {
    status.textContent = 'Could not load the 3D model (' + e.message + ').';
    return;
  }
  status.remove();
  const model = gltf.scene;
  stage.scene.add(model);
  const bodyNode = {};
  model.traverse(o => { const m = /^b(\d+)$/.exec(o.name); if (m) bodyNode[+m[1]] = o; });
  // each bump body gets its own material so it can be coloured by its load
  const bumpMats = {};   // "pad:i" -> [materials]
  for (const [key, b] of Object.entries(runs[names[0]].meta.tip_body)) {
    bodyNode[b]?.traverse(c => {
      if (c.isMesh) { c.material = c.material.clone(); (bumpMats[key] ||= []).push(c.material); }
    });
  }
  const floor = new THREE.GridHelper(0.6, 24, 0x8892a0, 0x8892a0);
  floor.rotation.x = Math.PI / 2; floor.material.opacity = 0.25; floor.material.transparent = true;
  stage.scene.add(floor);

  let run = runs[names[0]], frame = 0, playing = true, speed = 1, acc = 0, last = performance.now();
  const q = new THREE.Quaternion(), col = new THREE.Color();
  const slider = root.querySelector('input[type=range]');
  const playBtn = root.querySelector('.play');
  const tLabel = root.querySelector('.tlabel');
  const out = k => root.querySelector(`[data-out=${k}]`);
  const maps = [...root.querySelectorAll('canvas.map')];
  const chart = root.querySelector('canvas.chart');

  function placeStatic() {
    for (const [b, s] of Object.entries(run.meta.static_bodies)) {
      const n = bodyNode[b]; if (!n) continue;
      n.position.set(...s.pos); n.quaternion.set(s.quat[1], s.quat[2], s.quat[3], s.quat[0]);
    }
  }
  function apply(f) {
    const { meta, arr } = run, mb = meta.moving_bodies, B = mb.length;
    for (let i = 0; i < B; i++) {
      const n = bodyNode[mb[i]]; if (!n) continue;
      const p = (f * B + i) * 3, r = (f * B + i) * 4;
      n.position.set(arr.pos[p], arr.pos[p + 1], arr.pos[p + 2]);
      n.quaternion.set(arr.quat[r + 1], arr.quat[r + 2], arr.quat[r + 3], arr.quat[r]);
    }
    for (const key of Object.keys(bumpMats)) {
      const [pad, i] = key.split(':'), p = meta.pads.indexOf(pad), k = (f * meta.P + p) * meta.NB + (+i);
      bumpColor(arr.fn[k], arr.util[k], col);
      bumpMats[key].forEach(m => m.color.copy(col));
    }
    drawMaps(f); drawChart(f);
    const t = arr.t[f], pull = arr.pull[f];
    tLabel.textContent = t.toFixed(2) + ' s';
    out('pull').textContent = pull.toFixed(2) + ' N';
    out('grip').textContent = meta.grip[f].toFixed(1) + ' N';
    out('nslip').textContent = meta.nslip[f] + ' / ' + meta.nloaded[f];
    const dropped = !meta.held && meta.drop_pull !== null && pull >= meta.drop_pull - 1e-6 && t > meta.t_pull0;
    if (run.pmax === undefined) run.pmax = arr.pull.reduce((a, b) => Math.max(a, b), 0);
    const phase = t < meta.t_lift ? 'closing on the bar' : t < meta.t_pull0 ? 'holding'
      : dropped ? 'dropped' : pull >= run.pmax - 1e-6 ? 'holding at full pull' : 'pull increasing';
    const ph = out('phase'); ph.textContent = phase; ph.className = dropped ? 'bad' : (t >= meta.t_pull0 ? 'ok' : '');
    slider.value = f;
  }
  function drawMaps(f) {
    const { meta, arr } = run;
    maps.forEach(cv => {
      const pad = cv.dataset.pad, p = meta.pads.indexOf(pad); if (p < 0) return;
      const [R, C] = meta.blocks.grid.shape.slice(2), mask = meta.mask[pad];
      const ctx = cv.getContext('2d'), cw = cv.width / C, ch = cv.height / R;
      ctx.fillStyle = dark() ? '#15171a' : '#e9ecf1'; ctx.fillRect(0, 0, cv.width, cv.height);
      for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
        if (!mask[r][c]) continue;
        const v = arr.grid[((f * meta.P + p) * R + r) * C + c] / meta.gmax;
        const [rr, gg, bb] = heat(Math.sqrt(Math.max(0, v)));
        ctx.fillStyle = `rgb(${rr},${gg},${bb})`;
        ctx.fillRect(c * cw + 1, r * ch + 1, cw - 2, ch - 2);
      }
    });
  }
  function drawChart(f) {
    const { meta, arr } = run, F = meta.frames, ctx = chart.getContext('2d');
    const W = chart.width, H = chart.height, pad = 6;
    ctx.clearRect(0, 0, W, H);
    const gmax = Math.max(...Object.values(runs).map(r => Math.max(...r.meta.grip)), 4);
    const x = i => pad + (W - 2 * pad) * i / (F - 1), y = v => H - pad - (H - 2 * pad) * v / gmax;
    const line = (vals, color, w) => {
      ctx.strokeStyle = color; ctx.lineWidth = w; ctx.beginPath();
      for (let i = 0; i < F; i++) i ? ctx.lineTo(x(i), y(vals[i])) : ctx.moveTo(x(i), y(vals[i]));
      ctx.stroke();
    };
    line(arr.pull, '#c23b32', 2 * devicePixelRatio);
    line(meta.grip, '#e8752a', 2 * devicePixelRatio);
    ctx.strokeStyle = dark() ? '#e9e7e2' : '#1d1f22'; ctx.lineWidth = 1 * devicePixelRatio;
    ctx.beginPath(); ctx.moveTo(x(f), 0); ctx.lineTo(x(f), H); ctx.stroke();
  }
  function setRun(n) {
    run = runs[n];
    sizeMaps();
    slider.max = run.meta.frames - 1;
    frame = Math.min(frame, run.meta.frames - 1);
    placeStatic(); apply(frame);
    root.querySelectorAll('[data-run]').forEach(b => b.classList.toggle('on', b.dataset.run === n));
  }
  root.querySelectorAll('[data-run]').forEach(b => b.addEventListener('click', () => { setRun(b.dataset.run); frame = 0; apply(0); playing = true; playBtn.textContent = 'Pause'; }));
  root.querySelectorAll('[data-speed]').forEach(b => b.addEventListener('click', () => {
    speed = +b.dataset.speed;
    root.querySelectorAll('[data-speed]').forEach(x => x.classList.toggle('on', x === b));
  }));
  playBtn.addEventListener('click', () => { playing = !playing; playBtn.textContent = playing ? 'Pause' : 'Play'; });
  slider.addEventListener('input', () => { frame = +slider.value; playing = false; playBtn.textContent = 'Play'; apply(frame); });
  const sizeMaps = () => {   // taxel grid shape comes from the data (split42r: 16 x 8)
    const [R, C] = run.meta.blocks.grid.shape.slice(2);
    maps.forEach(cv => { cv.width = C * 22 * devicePixelRatio; cv.height = R * 22 * devicePixelRatio; cv.style.aspectRatio = `${C} / ${R}`; });
  };
  const fitChart = () => { chart.width = chart.clientWidth * devicePixelRatio; chart.height = chart.clientHeight * devicePixelRatio; apply(frame); };
  new ResizeObserver(fitChart).observe(chart);

  setRun(names[0]);
  // camera: look at the bar between thumb and index
  const ob = run.meta.moving_bodies.indexOf(run.meta.obj_body), F = run.meta.frames - 1;
  const target = new THREE.Vector3(...run.arr.pos.slice((F * run.meta.moving_bodies.length + ob) * 3, (F * run.meta.moving_bodies.length + ob) * 3 + 3));
  const home = () => {   // above the palm side: the bar and both fingertips in view (same as the videos)
    stage.controls.target.copy(target);
    stage.camera.position.copy(target).add(new THREE.Vector3(0.1, -0.065, 0.12).normalize().multiplyScalar(0.33));
    stage.controls.update();
  };
  home();
  stage.camera.near = 0.005; stage.camera.far = 5; stage.camera.updateProjectionMatrix();
  root.querySelector('[data-action=home]')?.addEventListener('click', home);

  stage.onFrame(now => {
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (!playing) return;
    acc += dt * speed * run.meta.fps;
    if (acc >= 1) {
      frame += Math.floor(acc); acc -= Math.floor(acc);
      if (frame >= run.meta.frames) frame = 0;
      apply(frame);
    }
  });
}

// ------------------------------------------------------------------ 2) fingertip
async function tipViewer(root) {
  const view = root.querySelector('.view');
  const stage = makeStage(view, { up: [0, 1, 0] });
  let gltf;
  try { gltf = await loadGLB(root.dataset.src); } catch (e) {
    root.querySelector('.loading').textContent = 'Could not load the 3D model.'; return;
  }
  root.querySelector('.loading').remove();
  stage.scene.add(gltf.scene);
  const box = new THREE.Box3().setFromObject(gltf.scene);
  fitCamera(stage, box, [0.9, 0.6, 1.0]);
  stage.controls.autoRotate = true; stage.controls.autoRotateSpeed = 1.2;
  view.addEventListener('pointerdown', () => { stage.controls.autoRotate = false; });
  const bumps = gltf.scene.getObjectByName('bumps');
  root.querySelector('[data-toggle=bumps]')?.addEventListener('change', e => { if (bumps) bumps.visible = e.target.checked; });
  root.querySelector('[data-action=reset]')?.addEventListener('click', () => { fitCamera(stage, box, [0.9, 0.6, 1.0]); });
}

// ------------------------------------------------------------------ 3) bump widget
function bumpWidget(root) {
  const MU = 0.8, K = 16 / (3 * Math.PI) * 0.5;      // l/r = 0.5 (h 1.5 mm, d 3 mm)
  const fz = root.querySelector('[name=fz]'), fx = root.querySelector('[name=fx]');
  const bump = root.querySelector('.bump'), L = root.querySelector('.tL'), R = root.querySelector('.tR');
  const arrowX = root.querySelector('.fx-arrow'), obj = root.querySelector('.obj');
  const o = k => root.querySelector(`[data-o=${k}]`);
  function upd() {
    const Fz = +fz.value, Fx = +fx.value, ratio = Fx / Fz, slip = ratio > MU;
    const eff = Math.min(ratio, MU), s = K * eff;
    bump.setAttribute('transform', `rotate(${(eff * 22).toFixed(2)} 160 196)`);
    bump.classList.toggle('slip', slip);
    const base = 8 + Fz * 4.5;
    const hL = base * (1 - s), hR = base * (1 + s);
    L.setAttribute('y', 196 - hL); L.setAttribute('height', hL);
    R.setAttribute('y', 196 - hR); R.setAttribute('height', hR);
    arrowX.setAttribute('x2', 175 + Fx * 18);
    arrowX.style.opacity = Fx > 0.02 ? 1 : 0;
    obj.setAttribute('x', 95 + (slip ? 14 : eff * 12));
    o('fz').textContent = Fz.toFixed(1) + ' N';
    o('fx').textContent = Fx.toFixed(2) + ' N';
    o('ratio').textContent = ratio.toFixed(2);
    o('s').textContent = s.toFixed(2);
    const st = o('state');
    st.textContent = slip ? 'slipping — squeeze harder' : ratio > 0.6 * MU ? 'close to the limit' : 'stable';
    st.className = slip ? 'bad' : ratio > 0.6 * MU ? 'warn' : 'ok';
  }
  fz.addEventListener('input', upd); fx.addEventListener('input', upd);
  root.querySelector('[data-action=grip]')?.addEventListener('click', () => {
    fz.value = Math.min(+fz.max, Math.max(+fz.min, (+fx.value) / (0.6 * MU))).toFixed(1); upd();
  });
  upd();
}

document.querySelectorAll('[data-viewer=hand]').forEach(handViewer);
document.querySelectorAll('[data-viewer=tip]').forEach(tipViewer);
document.querySelectorAll('[data-widget=bump]').forEach(bumpWidget);
