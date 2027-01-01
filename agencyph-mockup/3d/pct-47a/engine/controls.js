// controls: pointer, touch, wheel and keyboard navigation for plan / dollhouse / walk.
// Walk: drag to look (with release inertia), tap the floor to glide there, pinch or wheel to dolly,
// virtual thumbstick on coarse pointers, WASD / arrows with the existing walk hooks.
const TAP_PX = 12, TAP_MS = 380;

export function createControls(opts) {
  const { canvas, walk, getView, onTapFloor, onInteract, stickEl, knobEl } = opts;
  const pointers = new Map();
  let drag = null, pinch = null, lastTap = 0, stick = null;

  const view = () => getView();
  const coarse = () => matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
  const sens = () => {
    const w = Math.max(320, innerWidth);
    return (coarse() ? 0.0054 : 0.0038) * (900 / Math.max(700, w) * 0.35 + 0.65);
  };

  function mark() { if (onInteract) onInteract(); }

  function onDown(e) {
    if (e.target !== canvas && !canvas.contains(e.target)) return;
    canvas.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now(), type: e.pointerType });
    if (pointers.size === 1) {
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now(), moved: false, type: e.pointerType, vx: 0, vy: 0, lt: performance.now() };
      pinch = null;
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      drag = null;
    }
    mark();
  }

  function onMove(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { ...pointers.get(e.pointerId), x: e.clientX, y: e.clientY });
    const v = view();
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      if (v === 'walk') {
        walk.dolly((dist - pinch.dist) * 0.012);
        walk.look(-(mx - pinch.mx) * sens() * 0.65, -(my - pinch.my) * sens() * 0.65);
      }
      pinch = { dist, mx, my };
      mark();
      return;
    }
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > TAP_PX) drag.moved = true;
    const now = performance.now(), dt = Math.max(8, now - drag.lt) / 1000;
    drag.vx = dx / dt; drag.vy = dy / dt; drag.lt = now;
    drag.x = e.clientX; drag.y = e.clientY;
    if (v === 'walk' && drag.moved) {
      walk.look(-dx * sens(), -dy * sens());
      mark();
    }
  }

  function onUp(e) {
    const p = pointers.get(e.pointerId);
    pointers.delete(e.pointerId);
    try { canvas.releasePointerCapture?.(e.pointerId); } catch { /* already released */ }
    if (pinch && pointers.size < 2) pinch = null;
    if (!drag || drag.id !== e.pointerId) { if (!pointers.size) drag = null; return; }
    const v = view();
    const elapsed = performance.now() - drag.t;
    const tap = !drag.moved && elapsed < TAP_MS;
    if (v === 'walk') {
      if (tap && p) {
        const now = performance.now();
        if (now - lastTap < 280) walk.dolly(0.55);
        else if (onTapFloor) onTapFloor(e.clientX, e.clientY);
        lastTap = now;
      } else if (drag.moved) {
        const k = 0.00115;
        walk.lookInertia(-drag.vx * k, -drag.vy * k);
      }
    }
    drag = null;
  }

  function onWheel(e) {
    const v = view();
    if (v !== 'walk') return;
    e.preventDefault();
    const dy = e.deltaY;
    walk.dolly(-Math.sign(dy) * Math.min(0.55, Math.abs(dy) * 0.0018 + 0.08));
    mark();
  }

  function onKey(e, down) {
    const v = view();
    if (v !== 'walk' || !walk.active) return;
    const move = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight'];
    if (move.includes(e.code)) e.preventDefault();
    if (down) walk.down(e.code); else walk.up(e.code);
    if (down) mark();
  }

  // virtual stick
  function stickFrom(e) {
    if (!stickEl) return;
    const r = stickEl.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2, rad = r.width * 0.42;
    let dx = e.clientX - cx, dy = e.clientY - cy, L = Math.hypot(dx, dy);
    if (L > rad) { dx *= rad / L; dy *= rad / L; L = rad; }
    if (knobEl) { knobEl.style.transform = `translate(${dx}px, ${dy}px)`; }
    const nx = dx / rad, ny = -dy / rad;
    const mag = Math.hypot(nx, ny), dead = 0.12;
    if (mag < dead) walk.setAnalog(0, 0);
    else { const s = (mag - dead) / (1 - dead); walk.setAnalog((nx / mag) * s, (ny / mag) * s); }
    mark();
  }
  function stickEnd() {
    stick = null; walk.setAnalog(0, 0);
    if (knobEl) knobEl.style.transform = 'translate(0, 0)';
  }
  if (stickEl) {
    stickEl.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); stickEl.setPointerCapture?.(e.pointerId); stick = e.pointerId; stickFrom(e); });
    stickEl.addEventListener('pointermove', (e) => { if (stick === e.pointerId) stickFrom(e); });
    stickEl.addEventListener('pointerup', (e) => { if (stick === e.pointerId) stickEnd(); });
    stickEl.addEventListener('pointercancel', stickEnd);
  }

  canvas.addEventListener('pointerdown', onDown);
  addEventListener('pointermove', onMove);
  addEventListener('pointerup', onUp);
  addEventListener('pointercancel', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && walk.active) { walk.exit(); return; }
    if (e.code === 'KeyR' && walk.active && !e.metaKey && !e.ctrlKey) { walk.reset(); mark(); return; }
    onKey(e, true);
  });
  addEventListener('keyup', (e) => onKey(e, false));
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  return {
    coarse,
    dispose() { walk.setAnalog(0, 0); },
  };
}
