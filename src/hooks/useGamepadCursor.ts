import { useEffect, useRef, useCallback } from 'react';
import { useAppDispatch } from 'app/Hooks';
import {
  toggleShowModals,
  closeOptionsMenu,
  clearCardListFocus,
  setPopUp,
  clearPopUp
} from 'features/game/GameSlice';
import { GAMEPAD_BUTTONS } from './useGamepad';

// ── Tuning constants ──
const DEADZONE = 0.5;
const NAV_REPEAT_MS = 200;
const FREE_CURSOR_SPEED = 12;
const FREE_CURSOR_DZ = 0.15;
const LT_THRESHOLD = 0.5;
const SCROLL_DZ = 0.2;
const SCROLL_SPEED = 18;

// ── Data-attribute names ──
const SCOPE = 'data-gamepad-scope';
const CLS = 'gamepad-selected';

// Selector for all natively interactive elements (buttons, links, etc.)
const INTERACTIVE =
  'button:not(:disabled), a[href], input:not([type="hidden"]), select, textarea, label, [data-gamepad-selectable], [tabindex]:not([tabindex="-1"])';

/**
 * Gamepad spatial-cursor navigation hook.
 *
 * Wire once at the top-level layout so every page gets controller support.
 * Auto-detects interactive elements (buttons, links, [role="button"], etc.)
 * so most components need zero changes.
 *
 * Data attributes used by a few overlay components:
 *   data-gamepad-scope="N"  – overlay that confines the cursor (highest N wins)
 *   data-gamepad-close      – B will click this to dismiss the overlay
 *
 * Button map (standard gamepad):
 *   A          click selected · B  close overlay
 *   X          quick-chat · Y  card preview · Start  focus menu area
 *   R3         show-arena toggle · RT  pass turn
 *   LT (hold)  free mouse cursor · R-stick  scroll
 */
const useGamepadCursor = () => {
  const selRef = useRef<HTMLElement | null>(null);
  const navTimeRef = useRef(0);
  const prevBtn = useRef({ a: false, b: false, x: false, y: false, start: false, back: false, r3: false, rt: false, lt: false, lb: false, rb: false });
  const previewCard = useRef<string | null>(null);
  const freeCursor = useRef({ x: 0, y: 0 });
  const lastHover = useRef<Element | null>(null);
  const selectOpen = useRef(false);
  const selectOrigIdx = useRef(0);
  const dispatch = useAppDispatch();

  const dispatchClose = useCallback(() => {
    // Click a visible [data-gamepad-close] icon
    const closeBtn = document.querySelector<HTMLElement>('[data-gamepad-close]');
    if (closeBtn) {
      const r = closeBtn.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) { closeBtn.click(); return; }
    }
    // Dismiss FloatingUI (Escape)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    dispatch(closeOptionsMenu());
    dispatch(clearCardListFocus());
  }, [dispatch]);

  useEffect(() => {
    let raf: number;

    // Free-cursor DOM node
    const dot = document.createElement('div');
    dot.className = 'gamepad-free-cursor';
    dot.style.display = 'none';
    document.body.appendChild(dot);

    // ── Scope detection (highest priority wins) ──
    const getScope = (): HTMLElement | null => {
      let best: HTMLElement | null = null, bestP = -Infinity;
      for (const el of document.querySelectorAll<HTMLElement>(`[${SCOPE}]`)) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          const p = parseInt(el.getAttribute(SCOPE) ?? '0', 10) || 0;
          if (p > bestP) { bestP = p; best = el; }
        }
      }
      return best;
    };

    const visible = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && el.offsetParent !== null;
    };

    // Auto-detect all interactive elements; scope-confine when an overlay is open
    const getTargets = (): { els: HTMLElement[]; isGame: boolean } => {
      const scope = getScope();
      const root = scope ?? document;
      const els = Array.from(root.querySelectorAll<HTMLElement>(INTERACTIVE)).filter(visible);
      const isGame = !!scope || window.location.pathname.includes('/game/play');
      return { els, isGame };
    };

    const nearest = (cur: HTMLElement, els: HTMLElement[], dx: number, dy: number) => {
      const rc = cur.getBoundingClientRect(), cx = rc.left + rc.width / 2, cy = rc.top + rc.height / 2;
      let best: HTMLElement | null = null, bestS = Infinity;
      for (const el of els) {
        if (el === cur) continue;
        const r = el.getBoundingClientRect(), ex = r.left + r.width / 2, ey = r.top + r.height / 2;
        const vx = ex - cx, vy = ey - cy, d = vx * dx + vy * dy;
        if (d <= 0) continue;
        const dist = Math.sqrt(vx * vx + vy * vy), a = d / dist, s = dist / (a * a);
        if (s < bestS) { bestS = s; best = el; }
      }
      return best;
    };

    const select = (el: HTMLElement | null) => {
      selRef.current?.classList.remove(CLS);
      selRef.current = el;
      if (el) { el.classList.add(CLS); el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
      if (previewCard.current) { dispatch(clearPopUp()); previewCard.current = null; }
    };

    const clearHover = () => {
      lastHover.current?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      lastHover.current = null;
    };

    // ── Main polling loop ──
    const poll = () => {
      const gps = navigator.getGamepads?.();
      if (!gps) { raf = requestAnimationFrame(poll); return; }

      for (const gp of gps) {
        if (!gp) continue;
        const btn = (i: number) => gp.buttons[i]?.pressed ?? false;
        const a = btn(GAMEPAD_BUTTONS.A), b = btn(GAMEPAD_BUTTONS.B);
        const x = btn(GAMEPAD_BUTTONS.X), y = btn(GAMEPAD_BUTTONS.Y);
        const start = btn(GAMEPAD_BUTTONS.START), back = btn(GAMEPAD_BUTTONS.BACK);
        const r3 = btn(GAMEPAD_BUTTONS.R_STICK);
        const lb = btn(GAMEPAD_BUTTONS.LB), rb = btn(GAMEPAD_BUTTONS.RB);
        const rt = btn(GAMEPAD_BUTTONS.RT);
        const ltVal = gp.buttons[GAMEPAD_BUTTONS.LT]?.value ?? 0;
        const lt = ltVal > LT_THRESHOLD;
        const prev = prevBtn.current;

        // ── Right stick scroll ──
        const rx = gp.axes[2] ?? 0, ry = gp.axes[3] ?? 0;
        if (Math.abs(rx) > SCROLL_DZ || Math.abs(ry) > SCROLL_DZ) {
          const sx = Math.abs(rx) > SCROLL_DZ ? rx * SCROLL_SPEED : 0;
          const sy = Math.abs(ry) > SCROLL_DZ ? ry * SCROLL_SPEED : 0;
          let scrolled = false;
          let parent = selRef.current?.parentElement ?? null;
          while (parent) {
            const cs = getComputedStyle(parent);
            const canY = (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && parent.scrollHeight > parent.clientHeight;
            const canX = (cs.overflowX === 'auto' || cs.overflowX === 'scroll') && parent.scrollWidth > parent.clientWidth;
            if (canY || canX) { parent.scrollBy(sx, sy); scrolled = true; break; }
            parent = parent.parentElement;
          }
          if (!scrolled) (document.scrollingElement ?? document.documentElement).scrollBy(sx, sy);
        }

        // ── RT → pass turn (simulate Space to go through PassTurnDisplay logic) ──
        if (rt && !prev.rt) {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
        }

        // ── LT held: free mouse cursor ──
        if (lt) {
          dot.style.display = 'block';
          if (!prev.lt) { freeCursor.current = { x: innerWidth / 2, y: innerHeight / 2 }; }
          const lx = gp.axes[0] ?? 0, ly = gp.axes[1] ?? 0;
          if (Math.abs(lx) > FREE_CURSOR_DZ || Math.abs(ly) > FREE_CURSOR_DZ) {
            freeCursor.current.x = Math.max(0, Math.min(innerWidth - 1, freeCursor.current.x + lx * FREE_CURSOR_SPEED));
            freeCursor.current.y = Math.max(0, Math.min(innerHeight - 1, freeCursor.current.y + ly * FREE_CURSOR_SPEED));
          }
          dot.style.left = `${freeCursor.current.x}px`;
          dot.style.top = `${freeCursor.current.y}px`;
          const under = document.elementFromPoint(freeCursor.current.x, freeCursor.current.y);
          if (under !== lastHover.current) {
            lastHover.current?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
            under?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: freeCursor.current.x, clientY: freeCursor.current.y }));
            lastHover.current = under;
          }
          if (a && !prev.a && under) (under as HTMLElement).click();
          if (b && !prev.b) dispatchClose();
        } else {
          if (prev.lt) { dot.style.display = 'none'; clearHover(); }

          // Start → focus menu area (top-right buttons: undo, settings, etc.)
          if (start && !prev.start) {
            const { els } = getTargets();
            const menuBtns = els.filter(el => {
              const r = el.getBoundingClientRect();
              return r.top < innerHeight * 0.12 && r.left > innerWidth * 0.4;
            });
            if (menuBtns.length) select(menuBtns[0]);
          }

          // R3 → show arena toggle
          if (r3 && !prev.r3) dispatch(toggleShowModals());

          // X → quick chat (simulate Q key)
          if (x && !prev.x) {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', code: 'KeyQ', bubbles: true, cancelable: true }));
            requestAnimationFrame(() => {
              const chat = document.querySelector<HTMLElement>(`[${SCOPE}="1000"]`);
              const first = chat?.querySelector<HTMLElement>(INTERACTIVE);
              if (first) select(first);
            });
          }

          // Y → card preview toggle
          if (y && !prev.y) {
            if (previewCard.current) {
              dispatch(clearPopUp()); previewCard.current = null;
            } else if (selRef.current) {
              const cardEl = (selRef.current.closest('[data-card-number]') ?? selRef.current.querySelector('[data-card-number]')) as HTMLElement | null;
              const num = cardEl?.dataset.cardNumber ?? selRef.current.dataset.cardNumber;
              if (num) {
                const rc = selRef.current.getBoundingClientRect();
                dispatch(setPopUp({
                  cardNumber: num,
                  xCoord: rc.left < innerWidth / 2 ? rc.right : rc.left,
                  yCoord: rc.top < innerHeight / 2 ? rc.bottom : rc.top,
                  isOpponent: (cardEl?.dataset.isOpponent ?? selRef.current.dataset.isOpponent) === 'true'
                }));
                previewCard.current = num;
              }
            }
          }

          // ── LB / RB → swap hand cards or trigger order ──
          if ((lb && !prev.lb) || (rb && !prev.rb)) {
            const dir = rb ? 1 : -1;
            // Check if we're on a hand card (inside hand row)
            const handRow = selRef.current?.closest('[data-gamepad-hand-row]');
            if (handRow && selRef.current) {
              window.dispatchEvent(new CustomEvent('gamepad-hand-swap', { detail: { element: selRef.current, direction: dir } }));
            } else {
              // Check if we're inside a trigger reorder area
              const reorderArea = selRef.current?.closest('[data-gamepad-triggers]');
              if (reorderArea && selRef.current) {
                window.dispatchEvent(new CustomEvent('gamepad-trigger-swap', { detail: { element: selRef.current, direction: dir } }));
              } else {
                // Recently-played carousel: cycle with LB/RB
                const rpContainer = selRef.current?.closest('[data-gamepad-recently-played]') as HTMLElement | null;
                if (rpContainer) {
                  const curIdx = parseInt(rpContainer.dataset.rpIndex ?? '0', 10);
                  const count = parseInt(rpContainer.dataset.rpCount ?? '0', 10);
                  const nextIdx = curIdx + dir;
                  if (nextIdx >= 0 && nextIdx < count) {
                    // Click the correct arrow button
                    const arrowBtn = rpContainer.querySelectorAll<HTMLButtonElement>('button');
                    const target = dir < 0 ? arrowBtn[0] : arrowBtn[1];
                    if (target && !target.disabled) {
                      dispatch(clearPopUp());
                      target.click();
                      // After React re-renders, show preview for the new card
                      requestAnimationFrame(() => {
                        const slide = rpContainer.querySelector<HTMLElement>(`[data-rp-slide="${nextIdx}"]`);
                        const cardEl = slide?.querySelector<HTMLElement>('[data-card-number]');
                        const num = cardEl?.dataset.cardNumber;
                        if (num) {
                          const rc = rpContainer.getBoundingClientRect();
                          dispatch(setPopUp({
                            cardNumber: num,
                            xCoord: rc.left,
                            yCoord: rc.top < innerHeight / 2 ? rc.bottom : rc.top,
                            isOpponent: cardEl?.dataset.isOpponent === 'true'
                          }));
                          previewCard.current = num;
                        }
                      });
                    }
                  }
                }
              }
            }
          }

          // ── Select (BACK) → focus recently played section and show preview ──
          if (back && !prev.back) {
            const rpContainer = document.querySelector<HTMLElement>('[data-gamepad-recently-played]');
            if (rpContainer) {
              select(rpContainer);
              const curIdx = rpContainer.dataset.rpIndex ?? '0';
              const slide = rpContainer.querySelector<HTMLElement>(`[data-rp-slide="${curIdx}"]`);
              const cardEl = slide?.querySelector<HTMLElement>('[data-card-number]');
              const num = cardEl?.dataset.cardNumber;
              if (num) {
                const rc = rpContainer.getBoundingClientRect();
                dispatch(setPopUp({
                  cardNumber: num,
                  xCoord: rc.left,
                  yCoord: rc.top < innerHeight / 2 ? rc.bottom : rc.top,
                  isOpponent: cardEl?.dataset.isOpponent === 'true'
                }));
                previewCard.current = num;
              }
            }
          }

          // ── Left stick + D-pad navigation ──
          const lx = gp.axes[0] ?? 0, ly = gp.axes[1] ?? 0;
          let dx = 0, dy = 0;
          if (btn(GAMEPAD_BUTTONS.DPAD_LEFT)) dx = -1;
          else if (btn(GAMEPAD_BUTTONS.DPAD_RIGHT)) dx = 1;
          else if (btn(GAMEPAD_BUTTONS.DPAD_UP)) dy = -1;
          else if (btn(GAMEPAD_BUTTONS.DPAD_DOWN)) dy = 1;
          else if (Math.abs(lx) > DEADZONE || Math.abs(ly) > DEADZONE) {
            if (Math.abs(lx) > Math.abs(ly)) dx = lx > 0 ? 1 : -1;
            else dy = ly > 0 ? 1 : -1;
          }

          // When a <select> is in edit mode, route d-pad/A/B to option cycling
          if (selectOpen.current && selRef.current instanceof HTMLSelectElement) {
            const sel = selRef.current;
            if (dy) {
              const now = performance.now();
              if (now - navTimeRef.current > NAV_REPEAT_MS) {
                navTimeRef.current = now;
                const next = sel.selectedIndex + (dy > 0 ? 1 : -1);
                if (next >= 0 && next < sel.options.length) {
                  sel.selectedIndex = next;
                  sel.dispatchEvent(new Event('change', { bubbles: true }));
                }
              }
            }
            // A → confirm selection
            if (a && !prev.a) { selectOpen.current = false; }
            // B → revert to original value and exit
            if (b && !prev.b) {
              sel.selectedIndex = selectOrigIdx.current;
              sel.dispatchEvent(new Event('change', { bubbles: true }));
              selectOpen.current = false;
            }
          } else {
            // ── Normal spatial navigation ──
            if (dx || dy) {
              const now = performance.now();
              if (now - navTimeRef.current > NAV_REPEAT_MS) {
                navTimeRef.current = now;
                const { els, isGame } = getTargets();
                if (els.length) {
                  if (!selRef.current || !els.includes(selRef.current)) {
                    select(els.reduce((a, b) => {
                      const ay = a.getBoundingClientRect().top, by = b.getBoundingClientRect().top;
                      return isGame ? (by > ay ? b : a) : (by < ay ? b : a);
                    }));
                  } else {
                    const n = nearest(selRef.current, els, dx, dy);
                    if (n) select(n);
                  }
                }
              }
            }

            // A → context-aware activation
            if (a && !prev.a && selRef.current) {
              const el = selRef.current;
              if (el instanceof HTMLSelectElement) {
                // Enter inline select-edit mode (no native dropdown)
                selectOpen.current = true;
                selectOrigIdx.current = el.selectedIndex;
                el.focus();
              } else if (el instanceof HTMLInputElement) {
                const t = el.type.toLowerCase();
                if (t === 'checkbox' || t === 'radio') {
                  el.click();
                } else {
                  // Text-like inputs: focus to activate typing / virtual keyboard
                  el.focus();
                }
              } else if (el instanceof HTMLTextAreaElement) {
                el.focus();
              } else {
                el.click();
              }
            }

            // B → close overlay
            if (b && !prev.b) { dispatchClose(); select(null); }
          }
        }

        // Save button states
        prevBtn.current = { a, b, x, y, start, back, r3, rt, lt, lb, rb };
        break; // first connected pad only
      }
      raf = requestAnimationFrame(poll);
    };

    raf = requestAnimationFrame(poll);
    return () => {
      cancelAnimationFrame(raf);
      select(null); clearHover();
      if (document.body.contains(dot)) document.body.removeChild(dot);
    };
  }, [dispatch, dispatchClose]);
};

export default useGamepadCursor;
