import { useEffect, useRef } from 'react';

/** Xbox controller button indices (standard gamepad mapping). */
export const GAMEPAD_BUTTONS = {
  A: 0, B: 1, X: 2, Y: 3,
  LB: 4, RB: 5, LT: 6, RT: 7,
  BACK: 8, START: 9, L_STICK: 10, R_STICK: 11,
  DPAD_UP: 12, DPAD_DOWN: 13, DPAD_LEFT: 14, DPAD_RIGHT: 15
} as const;

/** Fires `callback` once per press of the given gamepad button. */
const useGamepad = (buttonIndex: number, callback: () => void) => {
  const cbRef = useRef(callback);
  cbRef.current = callback;
  const wasPressed = useRef(false);

  useEffect(() => {
    let raf: number;
    const poll = () => {
      const gps = navigator.getGamepads?.();
      if (gps) {
        for (const gp of gps) {
          if (!gp) continue;
          const pressed = gp.buttons[buttonIndex]?.pressed ?? false;
          if (pressed && !wasPressed.current) cbRef.current();
          wasPressed.current = pressed;
          break;
        }
      }
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(raf);
  }, [buttonIndex]);
};

export default useGamepad;
