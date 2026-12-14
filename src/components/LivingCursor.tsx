import { useEffect, useRef, useState } from 'react';

type CursorMode = 'default' | 'interactive' | 'text';

interface Ripple {
  id: number;
  x: number;
  y: number;
}

export function LivingCursor({ paused }: { paused: boolean }) {
  const [enabled, setEnabled] = useState(false);
  const [visible, setVisible] = useState(false);
  const [mode, setMode] = useState<CursorMode>('default');
  const [pressed, setPressed] = useState(false);
  const [ripples, setRipples] = useState<Ripple[]>([]);

  const membraneRef = useRef<HTMLDivElement | null>(null);
  const coreRef = useRef<HTMLDivElement | null>(null);

  const posRef = useRef({ x: -100, y: -100 });
  const lagRef = useRef({ x: -100, y: -100 });
  const velRef = useRef({ x: 0, y: 0 });
  const visibleRef = useRef(false);
  const modeRef = useRef<CursorMode>('default');
  const pressedRef = useRef(false);
  const pausedRef = useRef(paused);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    const finePointer = window.matchMedia('(pointer: fine)');
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    const updateEnabled = () => {
      const active = finePointer.matches && !reducedMotion.matches;
      setEnabled(active);
      document.documentElement.classList.toggle('living-cursor-active', active);
    };

    updateEnabled();
    finePointer.addEventListener('change', updateEnabled);
    reducedMotion.addEventListener('change', updateEnabled);

    return () => {
      document.documentElement.classList.remove('living-cursor-active');
      finePointer.removeEventListener('change', updateEnabled);
      reducedMotion.removeEventListener('change', updateEnabled);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;

    let rafId = 0;
    const timeouts = new Set<number>();

    const trackTimeout = (fn: () => void, ms: number) => {
      const id = window.setTimeout(() => {
        timeouts.delete(id);
        fn();
      }, ms);
      timeouts.add(id);
    };

    const wakeLoop = () => {
      if (!rafId) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const updateSpotlight = (target: EventTarget | null, clientX: number, clientY: number) => {
      if (!(target instanceof Element)) return;
      const livingEl = target.closest('.living-btn, .living-btn-primary, .living-orb, .living-dock');
      if (livingEl instanceof HTMLElement) {
        const rect = livingEl.getBoundingClientRect();
        const px = ((clientX - rect.left) / Math.max(rect.width, 1)) * 100;
        const py = ((clientY - rect.top) / Math.max(rect.height, 1)) * 100;
        livingEl.style.setProperty('--px', `${px.toFixed(1)}%`);
        livingEl.style.setProperty('--py', `${py.toFixed(1)}%`);
      }
    };

    const detectMode = (target: EventTarget | null): CursorMode => {
      if (!(target instanceof Element)) return 'default';
      if (target.closest('textarea, input[type="text"]')) return 'text';
      if (target.closest('button, a, label, input[type="range"], input[type="color"], [role="button"]')) {
        return 'interactive';
      }
      return 'default';
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      if (e.target instanceof HTMLIFrameElement) {
        if (visibleRef.current) {
          visibleRef.current = false;
          setVisible(false);
        }
        return;
      }

      if (!visibleRef.current) {
        visibleRef.current = true;
        lagRef.current = { x: e.clientX, y: e.clientY };
        setVisible(true);
      }

      posRef.current = { x: e.clientX, y: e.clientY };
      updateSpotlight(e.target, e.clientX, e.clientY);

      const nextMode = detectMode(e.target);
      if (nextMode !== modeRef.current) {
        modeRef.current = nextMode;
        setMode(nextMode);
      }

      wakeLoop();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      pressedRef.current = true;
      setPressed(true);
      wakeLoop();

      const id = Date.now() + Math.random();
      setRipples((prev) => [...prev.slice(-4), { id, x: e.clientX, y: e.clientY }]);
      trackTimeout(() => {
        setRipples((prev) => prev.filter((r) => r.id !== id));
      }, 520);

      if (e.target instanceof Element) {
        const livingEl = e.target.closest('.living-btn, .living-btn-primary, .living-orb, .living-dock');
        if (livingEl instanceof HTMLElement) {
          livingEl.classList.remove('living-clicked');
          void livingEl.offsetWidth;
          livingEl.classList.add('living-clicked');
          trackTimeout(() => {
            livingEl.classList.remove('living-clicked');
          }, 480);
        }
      }
    };

    const onPointerUp = () => {
      pressedRef.current = false;
      setPressed(false);
      wakeLoop();
    };

    const onPointerLeave = () => {
      visibleRef.current = false;
      setVisible(false);
    };

    function tick(now: number) {
      rafId = 0;
      if (!visibleRef.current) return;

      const target = posRef.current;
      const lag = lagRef.current;

      const dx = target.x - lag.x;
      const dy = target.y - lag.y;
      const follow = pausedRef.current ? 0.35 : 0.22;

      lag.x += dx * follow;
      lag.y += dy * follow;

      velRef.current.x = velRef.current.x * 0.72 + dx * 0.28;
      velRef.current.y = velRef.current.y * 0.72 + dy * 0.28;

      const speed = Math.hypot(velRef.current.x, velRef.current.y);
      const angle = Math.atan2(velRef.current.y, velRef.current.x) * (180 / Math.PI);
      const stretch = Math.min(0.45, speed * 0.014);

      if (coreRef.current) {
        coreRef.current.style.transform = `translate3d(${target.x}px, ${target.y}px, 0) translate(-50%, -50%) scale(${
          pressedRef.current ? 0.72 : 1
        })`;
      }

      if (membraneRef.current) {
        const modeScale =
          modeRef.current === 'interactive'
            ? pressedRef.current
              ? 0.92
              : 1.38
            : modeRef.current === 'text'
              ? 0.85
              : pressedRef.current
                ? 0.76
                : 1.0;

        const breath = pausedRef.current ? 1 : 1 + Math.sin(now * 0.004) * 0.05;
        const sx = modeScale * breath * (1 + stretch);
        const sy = modeScale * breath * (1 - stretch * 0.45);

        if (modeRef.current === 'text') {
          membraneRef.current.style.transform = `translate3d(${lag.x}px, ${lag.y}px, 0) translate(-50%, -50%) scale(${
            pressedRef.current ? 0.85 : 1
          })`;
        } else {
          membraneRef.current.style.transform = `translate3d(${lag.x}px, ${lag.y}px, 0) translate(-50%, -50%) rotate(${angle.toFixed(
            1
          )}deg) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
        }
      }

      const settled = Math.hypot(dx, dy) < 0.08 && speed < 0.08;
      if (!pausedRef.current || !settled) {
        rafId = requestAnimationFrame(tick);
      }
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    document.addEventListener('mouseleave', onPointerLeave);
    if (visibleRef.current) {
      wakeLoop();
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      for (const id of timeouts) clearTimeout(id);
      timeouts.clear();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('mouseleave', onPointerLeave);
    };
  }, [enabled, paused]);

  if (!enabled) return null;

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none fixed inset-0 z-50 overflow-hidden transition-opacity duration-200 ${
        visible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      {ripples.map((r) => (
        <span
          key={r.id}
          style={{ left: r.x, top: r.y }}
          className="living-cursor-ripple"
        />
      ))}

      <div
        ref={membraneRef}
        data-mode={mode}
        data-pressed={pressed ? 'true' : 'false'}
        className="living-cursor-membrane"
      />
      <div
        ref={coreRef}
        data-mode={mode}
        className="living-cursor-core"
      />
    </div>
  );
}
