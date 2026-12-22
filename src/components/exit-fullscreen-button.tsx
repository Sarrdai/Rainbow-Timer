"use client";

import { useEffect, useRef, useState } from 'react';
import { Minimize } from 'lucide-react';
import { cn } from '@/lib/utils';

const HOLD_MS = 800;
const HINT_MS = 2000;

/** The only control left in fullscreen. It has to be held, so that children don't leave by accident. */
export function ExitFullscreenButton({ onExit, className }: { onExit: () => void; className?: string }) {
  const [isHolding, setIsHolding] = useState(false);
  // Shown on entering, and again after a tap that was too short
  const [showHint, setShowHint] = useState(true);
  const holdTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(holdTimer.current), []);

  useEffect(() => {
    if (!showHint || isHolding) return;
    const t = setTimeout(() => setShowHint(false), HINT_MS);
    return () => clearTimeout(t);
  }, [showHint, isHolding]);

  const startHold = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    clearTimeout(holdTimer.current);
    setIsHolding(true);
    setShowHint(true);
    holdTimer.current = setTimeout(onExit, HOLD_MS);
  };

  const cancelHold = () => {
    clearTimeout(holdTimer.current);
    setIsHolding(false);
  };

  return (
    <div className={cn("flex items-center gap-2", className)}>
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none select-none whitespace-nowrap rounded-full px-3 py-1.5 text-[13px] font-bold transition-opacity duration-300",
          !showHint && "opacity-0",
        )}
        style={{ background: 'var(--control-bg)', color: 'var(--control-icon)' }}
      >
        hold to exit
      </span>
      <button
        type="button"
        // Keyboard and screen reader activation has no pointer to hold (detail is 0)
        onClick={(e) => { if (e.detail === 0) onExit(); }}
        onPointerDown={startHold}
        onPointerUp={cancelHold}
        onPointerLeave={cancelHold}
        onPointerCancel={cancelHold}
        onContextMenu={(e) => e.preventDefault()}
        aria-label="Exit fullscreen (hold)"
        className={cn(
          "relative flex h-11 w-11 select-none touch-none items-center justify-center overflow-hidden rounded-full transition-opacity duration-300 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none]",
          !showHint && "opacity-50",
        )}
        style={{ background: 'var(--control-bg)', color: 'var(--control-icon)' }}
      >
        <span
          aria-hidden="true"
          className="absolute inset-0 rounded-full bg-current opacity-25"
          style={{
            transform: `scale(${isHolding ? 1 : 0})`,
            transition: `transform ${isHolding ? `${HOLD_MS}ms linear` : '150ms ease-out'}`,
          }}
        />
        <Minimize className="relative h-[20px] w-[20px]" />
      </button>
    </div>
  );
}
