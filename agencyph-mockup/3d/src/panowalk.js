// panowalk: repainted pictures over the live 3D. Rooms = 360° panoramas at fixed standing points (WALK INSIDE);
// outside views = one still laid exactly over the settled 3D frame. Everything is named in panos/manifest.json:
//   rooms.<roomId>.points[] = { id, pos:[x,y,z] (world, the capture eye), yaw0, src, src4k?, startYaw?, links:[{to:"<roomId>/<pointId>"}] }
//       yaw0 = the walk yaw the picture's CENTRE COLUMN looks along (degrees, 0 = +z, positive turns RIGHT); yaw grows to the right across the picture.
//       src = equirectangular 2:1; src4k = smaller copy for phones / maxTextureSize < 8192.
//   stills.<viewId>.landscape | portrait = { src, cam:{ pos, target, fov (vertical), aspect, clock? } }
//       cam = the live camera the source frame was captured from; clock = page clock of that frame on a swaying view (hero).
// Switches: ?pano=0 (no panoramas, live walk) · ?stills=0 (no outside stills).
const FOV = [45, 85], PITCH = 35, FADE = 0.5, SETTLE = 0.8, ALIGN = 0.9, RAD = Math.PI / 180;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function create(A) {
  const { THREE, renderer, camera, cur, canvas } = A;
  const usePano = A.params.get('pano') !== '0', useStills = A.params.get('stills') !== '0';
  const small = A.low || renderer.capabilities.maxTextureSize < 8192;
  const note = document.getElementById('loadnote'), marksEl = document.getElementById('panomarks');
  const stillEl = document.getElementById('still');
  let manifest = { rooms: {}, stills: {} };

  // ---------- panorama ----------
  const scene = new THREE.Scene(), geo = new THREE.SphereGeometry(10, 128, 64); geo.scale(-1, 1, 1);   // seen from inside; centre column toward -x
  const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthTest: false, depthWrite: false, toneMapped: false });   // the picture is final colour
  const sphere = new THREE.Mesh(geo, mat); sphere.frustumCulled = false; scene.add(sphere);
  const P = { on: false, pt: null, yaw: 0, pitch: 0, fov: 68, alpha: 0, leaving: false, then: null, cb: null, tex: null, file: '', size: null, marks: [] };

  const point = (roomId, id) => {
    if (!usePano) return null;
    const list = manifest.rooms[roomId] && manifest.rooms[roomId].points, p = list && (list.find((x) => x.id === id) || list[0]);
    return p ? { ...p, room: roomId } : null;
  };
  const quiet = () => { if (note.textContent.includes('PANORAMA')) note.classList.remove('on'); };
  function drop() { quiet(); if (P.tex) { P.tex.dispose(); P.tex.image.close(); } P.tex = null; P.file = ''; P.size = null; mat.map = null; mat.needsUpdate = true; P.loading = null; }
  function load(pt) {
    const file = (small && pt.src4k) || pt.src;
    if (P.file === file) return P.loading;
    drop(); P.file = file;
    note.textContent = 'LOADING THE PANORAMA…'; note.classList.add('on');
    // decoded off the main thread (during the flight); the GPU upload, which stalls a frame on a big picture, waits for the first
    // draw, when the camera already stands still
    return (P.loading = new THREE.ImageBitmapLoader().setOptions({ imageOrientation: 'flipY' }).loadAsync(file).then((bm) => {
      if (P.file !== file) return bm.close();       // left again before it arrived
      const tex = new THREE.Texture(bm), w = Math.min(bm.width, renderer.capabilities.maxTextureSize);
      P.size = [w, Math.round(w * bm.height / bm.width)];
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = renderer.capabilities.getMaxAnisotropy(); tex.wrapS = THREE.RepeatWrapping; tex.needsUpdate = true;
      P.tex = tex; mat.map = tex; mat.needsUpdate = true; quiet();
    }).catch((e) => {
      console.warn('[crest] panorama not loaded, live walk instead:', file, e && e.message || e); quiet();
      if (P.file !== file) return;
      const fail = P.cb && P.cb.fail; P.on = false; drop(); if (fail) fail();
    }));
  }
  // the camera has arrived at the standing point: take over the look, fade the picture in when it is there
  function engage(pt, look, cb) {
    Object.assign(P, { on: true, pt, cb, leaving: false, then: null, yaw: look.yaw, pitch: clamp(look.pitch, -PITCH, PITCH), fov: clamp(look.fov, ...FOV) });
    load(pt);
    sphere.rotation.y = (90 - pt.yaw0) * RAD;
    marksEl.textContent = '';
    P.marks = (pt.links || []).map((l) => {
      const [room, id] = l.to.split('/'), to = point(room, id), at = to && cb.floorOf(to);
      if (!at) return null;
      const el = document.createElement('button'); el.className = 'panomark'; el.dataset.to = l.to; el.title = cb.nameOf(room); el.setAttribute('aria-label', `Go to ${el.title}`);
      el.innerHTML = `<span>${el.title}</span>`; el.onclick = () => cb.go(room, to.id); marksEl.appendChild(el);
      return { el, at: new THREE.Vector3(...at) };
    }).filter(Boolean);
    drive();
  }
  // fade back to the live 3D, free the texture, then call `then` (a move, a photo); a second call replaces `then`
  function leave(then = null) {
    if (!P.on) { drop(); if (then) then(); return; }
    P.leaving = true; P.then = then; P.marks = []; marksEl.textContent = '';
  }
  function drive() {
    const y = P.yaw * RAD, p = P.pitch * RAD, e = P.pt.pos;
    cur.pos.set(e[0], e[1], e[2]); cur.fov = P.fov;
    cur.target.set(e[0] - Math.sin(y) * Math.cos(p) * 10, e[1] + Math.sin(p) * 10, e[2] + Math.cos(y) * Math.cos(p) * 10);
  }
  const driving = () => P.on && !P.leaving;
  function setLook(yaw, pitch = P.pitch, fov = P.fov) {
    P.yaw = ((yaw + 540) % 360) - 180; P.pitch = clamp(pitch, -PITCH, PITCH); P.fov = clamp(fov, ...FOV);
    if (P.cb) P.cb.look(P.yaw, P.pitch, P.fov);
  }
  const touches = new Map(); let pinch = 0;
  canvas.addEventListener('pointerdown', (e) => {
    dismiss();
    if (!driving()) return;
    touches.set(e.pointerId, [e.clientX, e.clientY]); pinch = 0;
    try { canvas.setPointerCapture(e.pointerId); } catch {}
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = touches.get(e.pointerId); if (!p || !driving()) return;
    const k = P.fov / innerHeight, dx = e.clientX - p[0], dy = e.clientY - p[1];
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.size === 1) return setLook(P.yaw - dx * k, P.pitch + dy * k);
    const [a, b] = [...touches.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (pinch && d) setLook(P.yaw, P.pitch, P.fov * pinch / d);
    pinch = d;
  });
  const up = (e) => { touches.delete(e.pointerId); pinch = 0; };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  addEventListener('wheel', (e) => { dismiss(); if (driving() && e.target === canvas) { e.preventDefault(); setLook(P.yaw, P.pitch, P.fov + e.deltaY * 0.04); } }, { passive: false });
  document.getElementById('pins').addEventListener('pointerdown', () => dismiss());

  // ---------- outside stills ----------
  const S = { k: 0, wait: 0, shown: 0, off: false, view: null, cam: null, src: '', ready: new Map(), asked: new Set(), pos: new THREE.Vector3(), target: new THREE.Vector3(), look: new THREE.Vector3(), shift: 0 };
  // the still for this view and window shape, only if it was captured from (close to) the camera the view uses here
  function wanted() {
    const st = A.state(), e = st.settled && !S.off && manifest.stills[st.view], s = e && e[innerWidth < innerHeight ? 'portrait' : 'landscape'];
    if (!s || st.level !== st.viewLevel) return null;
    const shape = innerWidth / innerHeight / s.cam.aspect; if (shape < 0.85 || shape > 1.16) return null;
    const v = A.viewSpec(st.view), vp = new THREE.Vector3(...v.pos), vt = new THREE.Vector3(...v.target), d = vp.distanceTo(vt);
    if (vt.distanceTo(S.look.set(...s.cam.target)) > 0.08 * d || vp.distanceTo(S.look.set(...s.cam.pos)) > 0.12 * d) return null;   // the tolerance covers the hero's slow sway
    return { view: st.view, ...s };
  }
  function off() { stillEl.classList.remove('on'); S.shown = 0; S.wait = 0; }
  // the visitor touched something: the still goes now and stays away until the next view change
  function dismiss() {
    if (!useStills) return;
    if (S.k >= 1 && S.cam && S.cam.clock != null) S.shift = S.cam.clock - A.clock();   // the sway resumes from the frame that was showing
    S.off = true; off();
  }
  function reset() { S.off = false; }
  // a flight is about to start: it starts from what is on screen, not from under the still
  function beforeFly() {
    if (S.k > 0) { dismiss(); cur.pos.copy(camera.position); cur.target.copy(S.look); cur.fov = camera.fov; S.k = 0; }
  }
  function stillStep(dt) {
    const w = useStills && wanted();
    if (w) {
      if (!S.asked.has(w.src)) { S.asked.add(w.src); const im = new Image(); im.src = w.src; im.alt = ''; im.decode().then(() => S.ready.set(w.src, im), () => console.warn('[crest] still not loaded:', w.src)); }
      if (S.src !== w.src) { off(); S.k = 0; S.src = w.src; }
      S.view = w.view; S.cam = w.cam; S.pos.set(...w.cam.pos); S.target.set(...w.cam.target); S.wait += dt;
      if (S.wait >= SETTLE && S.ready.has(w.src)) {
        S.k = Math.min(1, S.k + dt / ALIGN);      // first ease the live camera onto the capture camera, then fade
        // (the decoded Image itself goes into the page: one download)
        if (S.k >= 1) { if (!S.shown) { stillEl.replaceChildren(S.ready.get(w.src)); stillEl.classList.add('on'); } S.shown += dt; }
      }
    } else { if (S.shown || S.wait) off(); S.k = Math.max(0, S.k - dt / FADE); }
  }
  // called with the live camera placed: pull it toward the capture camera by k; returns what it should look at
  function blend() {
    S.look.copy(cur.target);
    if (S.k <= 0) return S.look;
    const k = S.k * S.k * (3 - 2 * S.k);
    // the fov that makes the live frame match the picture as object-fit: cover shows it in this window
    const fov = 2 * Math.atan(Math.tan(S.cam.fov * RAD / 2) * Math.min(1, S.cam.aspect / camera.aspect)) / RAD;
    camera.position.lerp(S.pos, k); camera.fov = cur.fov + (fov - cur.fov) * k; camera.updateProjectionMatrix();
    return S.look.lerp(S.target, k);
  }

  // drop every picture at once, no fade (debug camera and test hooks place the camera themselves)
  function clear() {
    dismiss(); S.k = 0;
    Object.assign(P, { on: false, leaving: false, then: null, alpha: 0, marks: [] }); marksEl.textContent = ''; drop();
  }

  // ---------- per frame ----------
  function update(dt) {
    dt = Math.max(0, dt);        // the first animation frame can be a hair before the clock it is compared with
    stillStep(dt);
    if (!P.on) return;
    if (driving()) drive();
    P.alpha = clamp(P.alpha + (driving() && P.tex ? dt : -dt) / FADE, 0, 1);
    if (P.leaving && P.alpha === 0) { const then = P.then; P.on = false; P.leaving = false; P.then = null; drop(); if (then) then(); }
  }
  const v = new THREE.Vector3();
  function render() {
    if (P.alpha > 0 && P.tex) {
      sphere.position.copy(camera.position); mat.opacity = P.alpha;
      renderer.autoClear = false; renderer.render(scene, camera); renderer.autoClear = true;
    }
    for (const m of P.marks) {
      v.copy(m.at).project(camera);
      const show = P.alpha > 0.5 && v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
      m.el.style.display = show ? '' : 'none';
      if (show) { m.el.style.left = `${(v.x * 0.5 + 0.5) * innerWidth}px`; m.el.style.top = `${(-v.y * 0.5 + 0.5) * innerHeight}px`; }
    }
  }

  return {
    // after the first frame is interactive: nothing in panos/ is part of the initial load
    async start() {
      try { const m = await (await fetch('panos/manifest.json')).json(); manifest = { rooms: m.rooms || {}, stills: m.stills || {} }; }
      catch (e) { console.warn('[crest] no panorama manifest:', e && e.message || e); }
    },
    get manifest() { return manifest; },
    point, load, engage, leave, clear, update, blend, render, dismiss, reset, beforeFly, setLook,
    defaultFov: () => (innerWidth < innerHeight ? 80 : 68),
    busy: () => P.on,
    loaded: () => P.loading || Promise.resolve(),
    get covered() { return P.alpha >= 1; },
    get swayShift() { return S.shift; },
    get state() {
      const mode = !P.on ? 'off' : P.leaving ? 'out' : !P.tex ? 'loading' : P.alpha < 1 ? 'in' : 'pano';
      return { mode, room: P.on ? P.pt.room : null, point: P.on ? P.pt.id : null, texture: P.size, file: P.file || null, yaw: P.yaw, pitch: P.pitch, fov: P.fov, alpha: P.alpha };
    },
    get still() { return { shown: S.shown > 0, view: S.shown > 0 ? S.view : null, align: S.k }; },
  };
}
