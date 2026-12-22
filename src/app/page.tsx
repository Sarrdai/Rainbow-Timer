"use client";

import { RainbowTitle } from '@/components/rainbow-title';
import { PartyDecoration } from '@/components/party-decoration';
import { Footer } from '@/components/footer';
import { RainbowTimer } from '@/components/rainbow-timer';
import { ThemeToggle } from '@/components/theme-toggle';
import { InfoButton } from '@/components/info-button';
import { ExitFullscreenButton } from '@/components/exit-fullscreen-button';
import { useEffect, useState, useRef, useCallback } from 'react';
import { cn } from '@/lib/utils';
import { ConfettiLayer, confetti } from '@/components/confetti';
import { sounds } from '@/lib/sounds';
import { enterFullscreen, exitFullscreen, onFullscreenExit } from '@/services/fullscreen';

export default function Home() {
  // Real fullscreen chosen by the user: only the dial and the party remain, all controls are hidden
  const [manualFullscreen, setManualFullscreen] = useState(false);
  // Compact layout for low windows, with controls
  const [isForcedFullscreen, setIsForcedFullscreen] = useState(false);
  const [isPartyMode, setIsPartyMode] = useState(false);
  
  const titleRef = useRef<HTMLDivElement>(null);

  const [isTitleAndFooterVisible, setIsTitleAndFooterVisible] = useState(true);
  const [isTimerInFullscreen, setIsTimerInFullscreen] = useState(false);
  const desiredFullscreen = manualFullscreen || isForcedFullscreen;

  useEffect(() => {
    // This effect orchestrates the two-step animation for entering and exiting
    // fullscreen mode. It is triggered only by a change in `desiredFullscreen`.
    if (desiredFullscreen) {
      // --- Enter Fullscreen Sequence ---
      if (!isTimerInFullscreen) {
        // 1. Fade out title and footer.
        setIsTitleAndFooterVisible(false);
        
        // 2. After a short delay, expand the timer.
        const timer = setTimeout(() => {
            setIsTimerInFullscreen(true);
        }, 200);
        return () => clearTimeout(timer);
      }
    } else {
      // --- Exit Fullscreen Sequence ---
      if (isTimerInFullscreen) {
        // 1. Shrink the timer.
        setIsTimerInFullscreen(false);

        // 2. After the shrink animation finishes, fade in the title and footer.
        const timer = setTimeout(() => {
            setIsTitleAndFooterVisible(true);
        }, 400);
        return () => clearTimeout(timer);
      }
      // Left again before the timer had expanded
      setIsTitleAndFooterVisible(true);
    }
    // `isTimerInFullscreen` is intentionally omitted from the dependency array
    // to prevent the effect from cancelling its own timeout mid-sequence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desiredFullscreen]);


  useEffect(() => {
    const THRESHOLD = 650; // Height in pixels
    const handleResize = () => {
      setIsForcedFullscreen(window.innerHeight < THRESHOLD);
    };

    window.addEventListener('resize', handleResize);
    handleResize(); // Check on initial load

    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const handleEnterFullscreen = useCallback(() => {
    setManualFullscreen(true);
    void enterFullscreen();
  }, []);

  const handleExitFullscreen = useCallback(() => {
    setManualFullscreen(false);
    void exitFullscreen();
  }, []);

  useEffect(() => onFullscreenExit(handleExitFullscreen), [handleExitFullscreen]);

  const handleTitleBurst = (x: number, y: number) => {
    const enteringParty = !isPartyMode;
    if (enteringParty) {
      const rect = titleRef.current?.getBoundingClientRect() ?? new DOMRect(x, y, 0, 0);
      confetti.partyStart(rect);
    } else {
      confetti.partyEnd();
    }
    setIsPartyMode(enteringParty);
    // Squash-and-stretch release of the title button
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      titleRef.current?.animate(
        [{ transform: 'scale(1.08, 0.88)' }, { transform: 'none' }],
        { duration: 500, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' },
      );
    }
  };

  const handleBalloonPop = useCallback((x: number, y: number, color: string) => {
    confetti.balloonPop(x, y, color);
    sounds.pop();
  }, []);

  const handleTitleClick = (e: React.MouseEvent<HTMLDivElement>) => handleTitleBurst(e.clientX, e.clientY);

  return (
    <main className={cn("relative h-dvh w-full overflow-hidden", manualFullscreen && "touch-none select-none")}>
      <ConfettiLayer />
      <PartyDecoration active={isPartyMode} visible={manualFullscreen || !isForcedFullscreen} immersive={manualFullscreen} avoidRef={titleRef} onBalloonPop={handleBalloonPop} />

      {/* Title: fixed above the viewport-centered dial.
          Dial half-sizes per breakpoint: 160 / 175 / 195 / 215 / 230 px
          Gap between title and dial: 24 / 32 / 32 / 40 / 40 px
          +1 RainbowTitle line-height: text-4xl=40px (default/sm), text-5xl=48px (md+) */}
      <div className={cn(
        "fixed left-0 right-0 z-[45] flex justify-center text-center transition-opacity duration-200",
        "bottom-[calc(50%+224px)] sm:bottom-[calc(50%+247px)] md:bottom-[calc(50%+275px)] lg:bottom-[calc(50%+303px)] xl:bottom-[calc(50%+318px)]",
        !isTitleAndFooterVisible && "pointer-events-none opacity-0"
      )}>
        <div
          ref={titleRef}
          role="button"
          tabIndex={0}
          aria-label={isPartyMode ? 'Rainbow Party – switch to timer mode' : 'Rainbow Timer – switch to party mode'}
          aria-pressed={isPartyMode}
          className="relative flex cursor-pointer select-none items-center justify-center rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-transform duration-[450ms] ease-[cubic-bezier(0.34,1.56,0.64,1)] active:scale-x-[1.06] active:scale-y-[0.9] active:duration-[90ms] motion-reduce:transition-none [-webkit-tap-highlight-color:transparent]"
          onClick={handleTitleClick}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              const rect = e.currentTarget.getBoundingClientRect();
              handleTitleBurst(rect.left + rect.width / 2, rect.top + rect.height / 2);
            }
          }}
        >
          <h1 className="text-4xl font-bold tracking-tight text-foreground md:text-5xl font-headline flex flex-col items-center justify-center">
            <RainbowTitle isPartyMode={isPartyMode} />
          </h1>
        </div>
      </div>

      <RainbowTimer
        isFullscreen={isTimerInFullscreen}
        isImmersive={manualFullscreen}
        onEnterFullscreen={handleEnterFullscreen}
        isPartyMode={isPartyMode}
        isForcedFullscreen={isForcedFullscreen}
        titleRef={titleRef}
      />

      <InfoButton className={cn("fixed left-4 top-[max(1rem,env(safe-area-inset-top))] z-[55]", manualFullscreen && "invisible")} />
      <ThemeToggle className={cn("fixed right-4 top-[max(1rem,env(safe-area-inset-top))] z-[55]", manualFullscreen && "invisible")} />
      {manualFullscreen && (
        <ExitFullscreenButton onExit={handleExitFullscreen} className="fixed right-4 top-[max(1rem,env(safe-area-inset-top))] z-[55]" />
      )}

      <div className={cn("fixed bottom-4 left-1/2 -translate-x-1/2 w-full transition-opacity duration-200", !isTitleAndFooterVisible && "pointer-events-none opacity-0")}>
        <Footer />
      </div>
    </main>
  );
}
