"use client";

import React, { useState, useEffect, useRef, useCallback, useMemo, useReducer } from 'react';
import { Maximize, Volume2, VolumeX } from 'lucide-react';
import { confetti } from './confetti';
import { RAINBOW_COLORS } from '@/lib/palette';
import { sounds } from '@/lib/sounds';
import { cn } from '@/lib/utils';
import { TimeUnitSwitch } from './time-unit-switch';
import { Dial, type DialHint, type HubContent, type Particle } from './timer/dial';
import {
    type TimeUnit, LABEL_RADIUS, MAX_TIME_MS, SNAP_UNIT_MS,
    angleToMs, msToAngle, snapAngle, isOnDialFace, polarToCartesian,
    formatClock, formatSetValue, formatSpoken,
    HOUR_MS, HOUR_SLOTS_MAX, hourSlotsFor, locateOnHourRow,
} from './timer/geometry';
import { useAnimatedProgress } from './timer/use-animated-progress';
import {
  requestNotificationPermissions,
  scheduleTimerNotification,
  cancelAllNotifications,
  setupNotificationChannels
} from '@/services/native-notifications';
import { keepAwake, allowSleep } from '@/services/wake-lock';
import { isNativePlatform, isAndroid } from '@/services/platform-utils';
import {
  startTimerForegroundService,
  stopTimerForegroundService,
  updateTimerNotification
} from '@/services/foreground-service';
import {
  shouldShowBatteryDialog,
  requestBatteryOptimizationExemption
} from '@/services/battery-optimization';

const TIMER_STORAGE_KEY = 'rainbowTimerData';
const MUTED_STORAGE_KEY = 'rainbowTimerMuted';
// Countdown angle is quantized to 1/50° (sub-pixel even in fullscreen): frames without a
// visible change don't re-render.
const ANGLE_QUANTUM = 50;
// First-run hint: ghost handle sweep and number wave play once, together. Skipped once the dial was used.
const HINT_SEEN_KEY = 'rainbowTimerHintSeen';
const HINT_PLAY_MS = 4300;
const IDLE_CAPTION = 'Drag the handle clockwise, or tap a number';
const IDLE_CAPTION_HR = 'Tap an hour, or drag around a circle';
// Hour circles are small: a finger may wobble this far and still tap
const TAP_SLOP_PX = 8;

interface StoredTimer {
    endTime?: number;
    duration?: number;
    pausedRemaining?: number;
    unit?: TimeUnit;
    /** Hour mode: number of circles, including the ones that are already empty */
    hourSlots?: number;
}

const formatTimeOfDay = (timestamp: number) =>
    new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Position of a mouse click or touch */
const tapPoint = (e: MouseEvent | TouchEvent) => {
    const p = 'touches' in e ? (e.touches[0] ?? e.changedTouches[0]) : e;
    return p ? { x: p.clientX, y: p.clientY } : null;
};

const writeStorage = (data: StoredTimer | null) => {
    try {
        if (data) localStorage.setItem(TIMER_STORAGE_KEY, JSON.stringify(data));
        else localStorage.removeItem(TIMER_STORAGE_KEY);
    } catch {}
};

const stopNativeTimer = () => {
    if (!isNativePlatform()) return;
    cancelAllNotifications();
    if (isAndroid()) stopTimerForegroundService();
};

const iconButtonClass = "flex h-11 w-11 items-center justify-center rounded-full transition-transform duration-150 active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const pillClass = "flex items-center gap-1.5 rounded-full p-1.5 shadow-[0_4px_14px_var(--control-shadow)]";

interface RainbowTimerProps {
    /** Large dial */
    isFullscreen: boolean;
    /** Real fullscreen: all controls are hidden and the time is locked */
    isImmersive: boolean;
    onEnterFullscreen: () => void;
    isPartyMode: boolean;
    isForcedFullscreen: boolean;
    titleRef: React.RefObject<HTMLDivElement | null>;
}

export function RainbowTimer({ isFullscreen, isImmersive, onEnterFullscreen, isPartyMode, isForcedFullscreen, titleRef }: RainbowTimerProps) {
    const [hasMounted, setHasMounted] = useState(false);
    const [angle, setAngle] = useState(0);
    const angleRef = useRef(angle);
    angleRef.current = angle;
    const [isDragging, setIsDragging] = useState(false);
    const isDraggingRef = useRef(isDragging);
    isDraggingRef.current = isDragging;
    const [timeData, setTimeData] = useState<{ startTime: number; duration: number } | null>(null);
    const timeDataRef = useRef(timeData);
    timeDataRef.current = timeData;
    // Remaining whole seconds for the hub clock; only changes once per second
    const [remainingSec, setRemainingSec] = useState(0);
    const [isPaused, setIsPaused] = useState(false);
    const isPausedRef = useRef(isPaused);
    isPausedRef.current = isPaused;
    const pausedRemainingRef = useRef(0);

    const containerRef = useRef<HTMLDivElement>(null);
    const svgRef = useRef<SVGSVGElement>(null);
    const countdownFrameId = useRef<number | null>(null);
    const lastDragAngle = useRef<number | null>(null);
    // Hour mode: circle being dragged, and the unclamped angle on it
    const hourDragRef = useRef<{ index: number; angle: number } | null>(null);
    /** Pressed, but not moved yet; null once the press became a drag */
    const interactionStartRef = useRef<{ time: number, x: number, y: number, onHandle: boolean } | null>(null);
    const quickSetAnimationId = useRef<number | null>(null);
    /** Angle a running set animation ends at */
    const settingTargetRef = useRef<number | null>(null);
    const snapTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const interruptTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const burstIdRef = useRef(0);

    const [hintPhase, setHintPhase] = useState<'play' | 'done'>('done');

    const [isMuted, setIsMuted] = useState(true);
    const isMutedRef = useRef(isMuted);
    isMutedRef.current = isMuted;
    const [animationState, setAnimationState] = useState<'idle' | 'bursting'>('idle');
    const [isAlarmPlaying, setIsAlarmPlaying] = useState(false);
    const [isRaining, setIsRaining] = useState(false);
    const [isCelebrating, setIsCelebrating] = useState(false);
    useEffect(() => { sounds.setMuted(isMuted); }, [isMuted]);

    const interruptedRef = useRef(false);
    // Set when the app returns to foreground and the timer already expired in background.
    // Cleared once the countdown loop picks it up.
    const timerExpiredInBgRef = useRef(false);
    // Set for the duration of a celebration that was triggered by a background expiry.
    // Suppresses the looping alarm.
    const silentCelebrationRef = useRef(false);

    const celebrationRef = useRef({ isAlarmPlaying, isCelebrating, animationState, isRaining });
    celebrationRef.current = { isAlarmPlaying, isCelebrating, animationState, isRaining };
    const isCelebrationInProgress = (includeRain = true) => {
        const c = celebrationRef.current;
        return c.isAlarmPlaying || c.isCelebrating || c.animationState !== 'idle' || (includeRain && c.isRaining);
    };

    const lastTickSecond = useRef<number | null>(null);

    const [timeUnit, setTimeUnit] = useState<TimeUnit>('min');
    const [isDetailView, setIsDetailView] = useState(false);
    const [isTransitioningToAutoSec, setIsTransitioningToAutoSec] = useState(false);
    const [isTransitioningToAutoMin, setIsTransitioningToAutoMin] = useState(false);

    // Circles of the hour row; null while no time is set: all of them
    const [hourSlots, setHourSlots] = useState<number | null>(null);
    const hourCount = timeUnit === 'hr'
        ? Math.max(hourSlots ?? HOUR_SLOTS_MAX, hourSlotsFor(angleToMs(angle, 'hr')))
        : hourSlots ?? HOUR_SLOTS_MAX;
    const hourCountRef = useRef(hourCount);
    hourCountRef.current = hourCount;

    const isLockedRef = useRef(isImmersive);
    isLockedRef.current = isImmersive;
    const isPartyModeRef = useRef(isPartyMode);
    isPartyModeRef.current = isPartyMode;
    const timeUnitRef = useRef(timeUnit);
    timeUnitRef.current = timeUnit;
    const isDetailViewRef = useRef(isDetailView);
    isDetailViewRef.current = isDetailView;

    const wasAutoSwitchedRef = useRef(false);
    const wasAutoSwitchedToMinRef = useRef(false);

    const displayUnitModeForSwitch = wasAutoSwitchedRef.current ? "auto-sec"
        : wasAutoSwitchedToMinRef.current ? "auto-min"
        : timeUnit;

    // Slider stays on the originally selected mode, not the auto-switched mode
    const sliderModeForSwitch: TimeUnit =
        wasAutoSwitchedRef.current
            ? (wasAutoSwitchedToMinRef.current ? "hr" : "min") // hr→auto-min→auto-sec stays hr; min→auto-sec stays min
            : wasAutoSwitchedToMinRef.current
            ? "hr" // hr→auto-min stays hr
            : timeUnit;

    const secModeProgress = useAnimatedProgress(timeUnit === 'sec' && !wasAutoSwitchedRef.current ? 1 : 0, 500);
    const hrModeProgress = useAnimatedProgress(timeUnit === 'hr' ? 1 : 0, 350);

    const [explosionParticles, setExplosionParticles] = useState<Particle[]>([]);
    const explosionCounterRef = useRef(0);
    const prevTimeUnitRef = useRef<TimeUnit>('min');

    // --- Celebration -------------------------------------------------------------------

    const stopCelebrationAndReset = useCallback((e?: MouseEvent | TouchEvent | React.MouseEvent | React.TouchEvent) => {
        if (!isCelebrationInProgress()) return;

        silentCelebrationRef.current = false;

        // The gust starts at the tap; without a tap position (keyboard, title click) at the center of the dial
        const isTitleClick = e && titleRef.current?.contains(e.target as Node);
        const tap = e && !isTitleClick ? tapPoint(('nativeEvent' in e ? e.nativeEvent : e) as MouseEvent | TouchEvent) : null;
        const rect = containerRef.current?.getBoundingClientRect();
        const origin = tap ?? (rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : { x: window.innerWidth / 2, y: window.innerHeight / 2 });

        interruptedRef.current = true;
        setIsCelebrating(false);
        setIsAlarmPlaying(false);
        setAnimationState('idle');
        setIsRaining(false);
        confetti.interrupt(origin.x, origin.y);
        sounds.horn(false);

        if (interruptTimeoutRef.current) clearTimeout(interruptTimeoutRef.current);
        interruptTimeoutRef.current = setTimeout(() => {
            interruptedRef.current = false;
            interruptTimeoutRef.current = null;
        }, 2000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [titleRef]);

    const celebrate = useCallback((silent: boolean) => {
        silentCelebrationRef.current = silent;
        const burstId = ++burstIdRef.current;
        const rect = containerRef.current?.getBoundingClientRect();
        setAnimationState('bursting');
        setIsCelebrating(true);
        if (rect) {
            confetti.timerEnd(rect).then(() => {
                if (burstIdRef.current === burstId) setAnimationState('idle');
            });
        } else {
            setAnimationState('idle');
        }

        if (isPartyModeRef.current) setIsRaining(true);

        if (!silent) {
            sounds.horn(true);
            setIsAlarmPlaying(true);
        }
    }, []);

    useEffect(() => {
        confetti.setRaining(isRaining);
    }, [isRaining]);

    // --- Timer control -----------------------------------------------------------------

    const cancelSettingAnimations = useCallback(() => {
        if (snapTimeoutRef.current) {
            clearTimeout(snapTimeoutRef.current);
            snapTimeoutRef.current = null;
        }
        settingTargetRef.current = null;
        if (quickSetAnimationId.current) {
            cancelAnimationFrame(quickSetAnimationId.current);
            quickSetAnimationId.current = null;
        }
    }, []);

    /** Stops the countdown without touching the dial angle */
    const pauseTimer = useCallback(() => {
        if (countdownFrameId.current) {
            cancelAnimationFrame(countdownFrameId.current);
            countdownFrameId.current = null;
        }
        setIsTransitioningToAutoSec(false);
        setIsTransitioningToAutoMin(false);
        setTimeData(null);
        lastTickSecond.current = null;
        stopNativeTimer();
    }, []);

    const cancelAllTimersAndAnimations = useCallback(() => {
        pauseTimer();
        cancelSettingAnimations();
        setIsPaused(false);
        setHourSlots(null);
        writeStorage(null);
    }, [pauseTimer, cancelSettingAnimations]);

    const startTimer = useCallback(async (duration: number, slots = hourSlotsFor(duration)) => {
        // Check battery optimization on Android on first timer start
        if (isAndroid() && shouldShowBatteryDialog()) {
          try {
            await requestBatteryOptimizationExemption();
          } catch (error) {
            console.error('Failed to request battery optimization exemption:', error);
          }
        }

        cancelAllTimersAndAnimations();
        stopCelebrationAndReset();

        if (duration < 50) {
            setAngle(0);
            return;
        }

        const now = Date.now();
        const endTime = now + duration;
        setTimeData({ startTime: now, duration });
        setHourSlots(slots);
        setRemainingSec(Math.ceil(duration / 1000));
        writeStorage({ endTime, duration, unit: timeUnitRef.current, hourSlots: slots });

        // Schedule end-of-timer alarm notification (only when not muted)
        if (isNativePlatform() && !isMutedRef.current) {
            await scheduleTimerNotification(new Date(endTime), 'party_horn.mp3');
        }
    }, [cancelAllTimersAndAnimations, stopCelebrationAndReset]);

    const pauseExplicit = useCallback(() => {
        const td = timeDataRef.current;
        if (!td) return;
        const remaining = Math.max(0, td.duration - (Date.now() - td.startTime));
        pauseTimer();
        pausedRemainingRef.current = remaining;
        setIsPaused(true);
        setRemainingSec(Math.ceil(remaining / 1000));
        setAngle(msToAngle(remaining, timeUnitRef.current));
        writeStorage({ pausedRemaining: remaining, unit: timeUnitRef.current, hourSlots: hourCountRef.current });
    }, [pauseTimer]);

    const togglePause = useCallback(() => {
        if (isCelebrationInProgress()) {
            stopCelebrationAndReset();
            return;
        }
        if (isPausedRef.current) startTimer(pausedRemainingRef.current, hourCountRef.current);
        else if (timeDataRef.current) pauseExplicit();
        else {
            // Play may be pressed while the dial still animates to the chosen time
            const unit = timeUnitRef.current;
            const duration = angleToMs(snapAngle(settingTargetRef.current ?? angleRef.current, unit), unit);
            if (duration > 0) startTimer(duration);
        }
        // Fire-and-forget: audio init must not block the start
        void sounds.warmUp();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [startTimer, pauseExplicit, stopCelebrationAndReset]);

    const animateAngle = useCallback((targetAngle: number) => {
        cancelSettingAnimations();
        settingTargetRef.current = targetAngle;
        const DURATION = 400;
        let animationStartTime: number | null = null;
        const startAngle = angleRef.current;

        const step = (currentTime: number) => {
            if (animationStartTime === null) animationStartTime = currentTime;
            const progress = Math.min((currentTime - animationStartTime) / DURATION, 1);
            const eased = 1 - Math.pow(1 - progress, 3);

            if (progress < 1) {
                setAngle(startAngle + (targetAngle - startAngle) * eased);
                quickSetAnimationId.current = requestAnimationFrame(step);
            } else {
                setAngle(targetAngle);
                quickSetAnimationId.current = null;
                settingTargetRef.current = null;
            }
        };

        quickSetAnimationId.current = requestAnimationFrame(step);
    }, [cancelSettingAnimations]);

    const resetAutoSwitchMode = useCallback(() => {
        if (wasAutoSwitchedRef.current) {
            setTimeUnit('min');
            setIsDetailView(false);
            wasAutoSwitchedRef.current = false;
        }
        if (wasAutoSwitchedToMinRef.current) {
            setTimeUnit('hr');
            wasAutoSwitchedToMinRef.current = false;
        }
    }, []);

    // --- Restore state -----------------------------------------------------------------

    useEffect(() => {
      setHasMounted(true);
      try {
        const storedMuteState = localStorage.getItem(MUTED_STORAGE_KEY);
        if (storedMuteState) setIsMuted(JSON.parse(storedMuteState));
      } catch {}

      try {
        const storedData = localStorage.getItem(TIMER_STORAGE_KEY);
        if (!storedData) return;
        const { endTime, duration, pausedRemaining, unit, hourSlots: storedSlots }: StoredTimer = JSON.parse(storedData);
        const currentUnit = unit || 'min';

        if (pausedRemaining && pausedRemaining > 0) {
            setTimeUnit(currentUnit);
            setHourSlots(storedSlots ?? hourSlotsFor(pausedRemaining));
            setIsDetailView(currentUnit === 'sec');
            pausedRemainingRef.current = pausedRemaining;
            setIsPaused(true);
            setRemainingSec(Math.ceil(pausedRemaining / 1000));
            setAngle(msToAngle(pausedRemaining, currentUnit));
            return;
        }

        const remaining = (endTime ?? 0) - Date.now();
        if (remaining > 0 && duration && duration > 0) {
            setTimeUnit(currentUnit);
            setHourSlots(storedSlots ?? hourSlotsFor(duration));
            setIsDetailView(currentUnit === 'sec');
            setTimeData({ startTime: Date.now() - (duration - remaining), duration });
        } else {
            writeStorage(null);
        }
      } catch {}
    }, []);

    // Confetti explosion on hr mode transitions
    useEffect(() => {
        const prev = prevTimeUnitRef.current;
        prevTimeUnitRef.current = timeUnit;
        if ((prev === 'hr') === (timeUnit === 'hr')) return;

        const newParticles: Particle[] = [];
        const batchId = ++explosionCounterRef.current;
        const svgNow = svgRef.current?.getCurrentTime() ?? 0;

        for (let labelIndex = 0; labelIndex < 12; labelIndex++) {
            const labelPos = polarToCartesian(LABEL_RADIUS, ((labelIndex + 1) / 12) * 360);
            const count = 8 + Math.floor(Math.random() * 5);
            for (let p = 0; p < count; p++) {
                const particleAngleRad = ((Math.random() * 360 + (Math.random() - 0.5) * 30) * Math.PI) / 180;
                const speed = 12 + Math.random() * 18;
                newParticles.push({
                    key: `exp-${batchId}-${labelIndex}-${p}`,
                    startX: labelPos.x,
                    startY: labelPos.y,
                    dx: Math.cos(particleAngleRad) * speed,
                    dy: Math.sin(particleAngleRad) * speed,
                    color: RAINBOW_COLORS[(labelIndex + p) % RAINBOW_COLORS.length],
                    r: 1.5 + Math.random() * 2.5,
                    duration: 400 + Math.random() * 300,
                    beginTimeSec: svgNow,
                });
            }
        }

        setExplosionParticles(newParticles);
        const timeout = setTimeout(() => setExplosionParticles([]), 700);
        return () => clearTimeout(timeout);
    }, [timeUnit]);

    useEffect(() => {
        if (!isNativePlatform()) return;
        // Setup channels first, then request POST_NOTIFICATIONS permission.
        // On Android 13+ this is a runtime permission — without it the foreground
        // service notification is silently suppressed.
        setupNotificationChannels().then(() => {
            requestNotificationPermissions();
        });
    }, []);

    useEffect(() => {
      const handleVisibilityChange = () => {
          if (document.visibilityState === 'visible' && timeData) keepAwake();
      };

      if (timeData) {
          keepAwake();
          document.addEventListener('visibilitychange', handleVisibilityChange);
      } else {
          allowSleep();
      }

      return () => {
          allowSleep();
          document.removeEventListener('visibilitychange', handleVisibilityChange);
      };
    }, [timeData]);

    // Start/stop foreground service based on app visibility (Android only)
    // Notification only shows when user leaves the app
    useEffect(() => {
        if (!isAndroid()) return;

        const handleForegroundVisibility = () => {
            if (document.visibilityState === 'hidden') {
                const td = timeDataRef.current;
                if (!td) return;
                const remaining = td.duration - (Date.now() - td.startTime);
                if (remaining > 0) {
                    // maxTimeMs: reference cycle matching the rainbow fill reference. In hour mode a
                    // rainbow is one hour too: the icon stays full until the last hour.
                    startTimerForegroundService(Date.now() + remaining, td.duration, MAX_TIME_MS[timeUnitRef.current === 'sec' ? 'sec' : 'min']);
                }
            } else if (document.visibilityState === 'visible') {
                stopTimerForegroundService();
                // If the timer expired while the app was hidden (background / screen locked),
                // mark it so the countdown loop can start a silent celebration (animation
                // without looping alarm) and cancel any pending notifications immediately.
                const td = timeDataRef.current;
                if (td && !silentCelebrationRef.current && td.duration - (Date.now() - td.startTime) <= 0) {
                    timerExpiredInBgRef.current = true;
                    cancelAllNotifications();
                }
            }
        };

        document.addEventListener('visibilitychange', handleForegroundVisibility);
        return () => document.removeEventListener('visibilitychange', handleForegroundVisibility);
    }, []);

    // --- User input --------------------------------------------------------------------

    const handleQuickSet = useCallback((e: React.MouseEvent | React.TouchEvent, value: number) => {
      e.preventDefault();
      e.stopPropagation();

      if (isCelebrationInProgress()) {
        stopCelebrationAndReset(e);
        return;
      }
      if (isLockedRef.current || timeDataRef.current) return;

      wasAutoSwitchedToMinRef.current = false;
      cancelAllTimersAndAnimations();
      resetAutoSwitchMode();
      animateAngle((value / 60) * 360);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [stopCelebrationAndReset, cancelAllTimersAndAnimations, animateAngle, resetAutoSwitchMode]);

    const handleUnitChange = useCallback((newUnit: TimeUnit) => {
        if (timeDataRef.current) return;
        // In an auto mode every selection is explicit (reset, confirm or jump ahead)
        const isAutoMode = wasAutoSwitchedRef.current || wasAutoSwitchedToMinRef.current;
        if (!isAutoMode && timeUnitRef.current === newUnit) return;

        cancelAllTimersAndAnimations();
        stopCelebrationAndReset();
        wasAutoSwitchedRef.current = false;
        wasAutoSwitchedToMinRef.current = false;
        setTimeUnit(newUnit);
        setIsDetailView(newUnit === 'sec');
        setAngle(0);
    }, [cancelAllTimersAndAnimations, stopCelebrationAndReset]);

    /**
     * Leaves the paused state: from now on the dial shows a new time that waits for play.
     * An auto-sec countdown becomes a plain seconds timer, so that the time doesn't jump to minutes.
     */
    const beginSetting = useCallback(() => {
        setIsPaused(false);
        writeStorage(null);
        if (wasAutoSwitchedRef.current) {
            wasAutoSwitchedRef.current = false;
            wasAutoSwitchedToMinRef.current = false;
        }
    }, []);

    const handleInteractionStart = useCallback((e: React.MouseEvent | React.TouchEvent) => {
        // Ignore duplicate start events during dragging (happens with touch on SVG elements)
        if (isDraggingRef.current) {
          e.stopPropagation();
          e.preventDefault();
          return;
        }

        if (isCelebrationInProgress()) {
          stopCelebrationAndReset(e);
          e.stopPropagation();
          e.preventDefault();
          return;
        }

        if ((e.target as Element).closest('[data-dial-container-child]')) {
          e.stopPropagation();
          return;
        }

        // A running timer can only be paused
        if (isLockedRef.current || timeDataRef.current) return;

        // Only the dial face and the handle (which overlaps its edge) start a drag. An ongoing drag may leave the face.
        const point = tapPoint(e.nativeEvent as MouseEvent | TouchEvent);
        const onHandle = !!(e.target as Element).closest('[data-dial-handle]');
        if (!point) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const isHourMode = timeUnitRef.current === 'hr';
        const isOnFace = isHourMode
            ? locateOnHourRow(point.x, point.y, rect, hourCountRef.current).nearest.distance <= 1
            : isOnDialFace(point.x, point.y, rect);
        if (!onHandle && !isOnFace) return;

        cancelSettingAnimations();
        interactionStartRef.current = { time: Date.now(), x: point.x, y: point.y, onHandle };
        // Grabbing the handle continues from the current time, anywhere else the pointer sets it
        const hours = angleToMs(angleRef.current, 'hr') / HOUR_MS;
        const index = hourSlotsFor(hours * HOUR_MS) - 1;
        hourDragRef.current = isHourMode && onHandle ? { index, angle: (hours - index) * 360 } : null;
        setIsDragging(true);
        lastDragAngle.current = null;

        // Fire-and-forget: audio init must not block drag start
        void sounds.warmUp();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cancelSettingAnimations, stopCelebrationAndReset]);

    const handleInteractionMove = useCallback((e: MouseEvent | TouchEvent) => {
      if (!isDraggingRef.current || !containerRef.current) return;

      cancelSettingAnimations();

      if (isCelebrationInProgress(false) && !interruptedRef.current) return;

      if ('touches' in e && e.cancelable) e.preventDefault();

      const point = 'touches' in e ? e.touches[0] : e;
      if (!point) return;
      const rect = containerRef.current.getBoundingClientRect();
      const isHourMode = timeUnitRef.current === 'hr';

      const start = interactionStartRef.current;
      if (isHourMode && start && Math.hypot(point.clientX - start.x, point.clientY - start.y) < TAP_SLOP_PX) return;
      if (start) {
        interactionStartRef.current = null;
        beginSetting();
      }

      // Snap to the unit step when the finger rests
      const scheduleSnap = () => {
        if (snapTimeoutRef.current) clearTimeout(snapTimeoutRef.current);
        snapTimeoutRef.current = setTimeout(() => {
          if (!isDraggingRef.current) return;
          animateAngle(snapAngle(angleRef.current, timeUnitRef.current));
        }, 800);
      };

      if (isHourMode) {
        const { nearest, at } = locateOnHourRow(point.clientX, point.clientY, rect, hourCountRef.current);
        const drag = hourDragRef.current;
        let next: { index: number; angle: number };
        if (!drag || (nearest.index !== drag.index && nearest.distance < 0.75)) {
          // Circles touch each other: only well inside another circle the drag moves over to it
          next = { index: nearest.index, angle: nearest.angle };
        } else {
          const here = at(drag.index);
          if (here.distance < 0.2) return; // angles are erratic at the center
          let delta = (here.angle - drag.angle) % 360;
          if (delta > 180) delta -= 360;
          else if (delta < -180) delta += 360;
          // Beyond 12 o'clock the circle stays full or empty instead of starting over
          next = { index: drag.index, angle: Math.min(450, Math.max(-90, drag.angle + delta)) };
        }
        hourDragRef.current = next;
        setAngle(msToAngle((next.index + Math.min(1, Math.max(0, next.angle / 360))) * HOUR_MS, 'hr'));
        scheduleSnap();
        return;
      }

      const x = point.clientX - rect.left - rect.width / 2;
      const y = point.clientY - rect.top - rect.height / 2;

      let currentAngleFromCoords = Math.atan2(y, x) * (180 / Math.PI) + 90;
      if (currentAngleFromCoords < 0) currentAngleFromCoords += 360;

      const lastAngle = lastDragAngle.current;
      lastDragAngle.current = currentAngleFromCoords;
      if (lastAngle === null) return;

      let deltaAngle = currentAngleFromCoords - lastAngle;
      if (deltaAngle > 180) deltaAngle -= 360;
      else if (deltaAngle < -180) deltaAngle += 360;

      setAngle(prevAngle => Math.min(360, Math.max(0, prevAngle + deltaAngle)));

      scheduleSnap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [animateAngle, beginSetting, cancelSettingAnimations]);

    const handleInteractionEnd = useCallback(() => {
        if (!isDraggingRef.current) return;
        setIsDragging(false);
        lastDragAngle.current = null;

        if (snapTimeoutRef.current) {
            clearTimeout(snapTimeoutRef.current);
            snapTimeoutRef.current = null;
        }

        const tap = interactionStartRef.current;
        interactionStartRef.current = null;
        if (!tap) {
            animateAngle(snapAngle(angleRef.current, timeUnitRef.current));
            setHourSlots(null);
            return;
        }

        if (timeUnitRef.current === 'hr') {
            // Tap on a circle: fill up to and including it
            const rect = containerRef.current?.getBoundingClientRect();
            if (!rect) return;
            const { nearest } = locateOnHourRow(tap.x, tap.y, rect, hourCountRef.current);
            beginSetting();
            animateAngle(msToAngle((nearest.index + 1) * HOUR_MS, 'hr'));
            setHourSlots(null);
        } else if (!tap.onHandle && Date.now() - tap.time < 200) {
            // Tap on the dial face resets; a tap on the handle or a resting finger changes nothing
            if (wasAutoSwitchedRef.current) {
                // Start over on the minute dial, which the countdown came from
                wasAutoSwitchedRef.current = false;
                setTimeUnit('min');
                setIsDetailView(false);
            }
            beginSetting();
            animateAngle(0);
        }
    }, [animateAngle, beginSetting]);

    const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
        // Locked: keys can still end a celebration, but not change the time
        if (isLockedRef.current && !isCelebrationInProgress()) return;

        const unit = timeUnitRef.current;
        const stepAngle = msToAngle(SNAP_UNIT_MS[unit], unit);
        const current = settingTargetRef.current ?? angleRef.current;
        let target: number;

        switch (e.key) {
            case 'ArrowUp': case 'ArrowRight': target = current + stepAngle; break;
            case 'ArrowDown': case 'ArrowLeft': target = current - stepAngle; break;
            case 'PageUp': target = current + 5 * stepAngle; break;
            case 'PageDown': target = current - 5 * stepAngle; break;
            case 'Home': target = 0; break;
            case 'End': target = 360; break;
            case 'Enter': case ' ':
                e.preventDefault();
                togglePause();
                return;
            default: return;
        }

        e.preventDefault();
        if (isCelebrationInProgress()) {
            stopCelebrationAndReset();
            return;
        }
        if (timeDataRef.current) return;

        cancelAllTimersAndAnimations();
        beginSetting();
        setAngle(snapAngle(Math.min(360, Math.max(0, target)), unit));
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [togglePause, beginSetting, stopCelebrationAndReset, cancelAllTimersAndAnimations]);

    const handleMuteToggle = async (e: React.MouseEvent) => {
      e.stopPropagation();
      if (isCelebrationInProgress(false)) {
        stopCelebrationAndReset();
        return;
      }

      const newMutedState = !isMuted;
      setIsMuted(newMutedState);
      try {
        localStorage.setItem(MUTED_STORAGE_KEY, JSON.stringify(newMutedState));
      } catch {}

      if (!newMutedState) {
        const audioReady = await sounds.warmUp();
        if (audioReady && isNativePlatform()) {
            await requestNotificationPermissions();
            // Re-schedule notification if timer is running
            if (timeData) {
                const remaining = timeData.duration - (Date.now() - timeData.startTime);
                await scheduleTimerNotification(new Date(Date.now() + remaining), 'party_horn.mp3');
            }
        }
      } else {
        setIsAlarmPlaying(false);
        if (isNativePlatform()) await cancelAllNotifications();
      }
    };

    useEffect(() => {
        if (!isDragging) return;
        const moveHandler = (e: MouseEvent | TouchEvent) => handleInteractionMove(e);
        const endHandler = () => handleInteractionEnd();

        window.addEventListener('mousemove', moveHandler);
        window.addEventListener('touchmove', moveHandler, { passive: false });
        window.addEventListener('mouseup', endHandler);
        window.addEventListener('touchend', endHandler);
        window.addEventListener('touchcancel', endHandler);

        return () => {
          window.removeEventListener('mousemove', moveHandler);
          window.removeEventListener('touchmove', moveHandler);
          window.removeEventListener('mouseup', endHandler);
          window.removeEventListener('touchend', endHandler);
          window.removeEventListener('touchcancel', endHandler);
        };
    }, [isDragging, handleInteractionMove, handleInteractionEnd]);

    // Any click anywhere stops a running celebration
    useEffect(() => {
        if (!hasMounted) return;

        let interactionStarted = false;

        const handler = (e: MouseEvent | TouchEvent) => {
            if (!interactionStarted) return;
            interactionStarted = false;

            // If mousedown/touchstart already interrupted the celebration, don't double-trigger
            if (interruptedRef.current) return;
            if (!isCelebrationInProgress()) return;

            if (!titleRef.current?.contains(e.target as Node)) {
                if (e.cancelable) {
                    e.preventDefault();
                    e.stopPropagation();
                }
                stopCelebrationAndReset(e);
            }
        };

        const startHandler = () => {
            if (isCelebrationInProgress()) interactionStarted = true;
        };

        document.body.addEventListener('mousedown', startHandler, { capture: true });
        document.body.addEventListener('touchstart', startHandler, { capture: true });
        document.body.addEventListener('click', handler, { capture: true });

        return () => {
            document.body.removeEventListener('mousedown', startHandler, { capture: true });
            document.body.removeEventListener('touchstart', startHandler, { capture: true });
            document.body.removeEventListener('click', handler, { capture: true });
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hasMounted, stopCelebrationAndReset, titleRef]);

    // --- Countdown ---------------------------------------------------------------------

    useEffect(() => {
        if (timeData === null || isTransitioningToAutoSec || isTransitioningToAutoMin) {
            if (countdownFrameId.current) {
                cancelAnimationFrame(countdownFrameId.current);
                countdownFrameId.current = null;
            }
            return;
        }

        let isCancelled = false;

        const animate = () => {
            const td = timeDataRef.current;
            if (isCancelled || !td) return;

            const remaining = td.duration - (Date.now() - td.startTime);
            const unit = timeUnitRef.current;

            // hr → auto-min: when remaining time fits within a min cycle
            if (unit === 'hr' && remaining <= MAX_TIME_MS.min && remaining > 0 && !isDraggingRef.current) {
                setIsTransitioningToAutoMin(true);
                return;
            }

            // min → auto-sec: last minute
            if (unit === 'min' && !isDetailViewRef.current && remaining <= MAX_TIME_MS.sec && remaining > 0 && !isDraggingRef.current) {
                setIsTransitioningToAutoSec(true);
                return;
            }

            if (remaining > 0 && remaining <= 5000 && (isDetailViewRef.current || unit === 'sec')) {
                const currentSecond = Math.ceil(remaining / 1000);
                if (lastTickSecond.current !== currentSecond) {
                    sounds.beep();
                    lastTickSecond.current = currentSecond;
                }
            }

            if (remaining <= 0) {
                setAngle(0);
                setRemainingSec(0);
                setTimeData(null);
                setHourSlots(null);
                resetAutoSwitchMode();
                writeStorage(null);

                // App is in foreground (JS is running) — cancel the scheduled
                // notification so it doesn't fire on top of the in-app celebration.
                stopNativeTimer();

                if (!interruptedRef.current) {
                    // If the timer expired in the background, show the animation but skip the
                    // looping alarm so that unlocking / opening the app is enough to stop all audio.
                    const expiredInBg = timerExpiredInBgRef.current;
                    timerExpiredInBgRef.current = false;
                    celebrate(expiredInBg);
                }
                return;
            }

            // Both setters bail out when the value is unchanged, so most frames are free
            setAngle(Math.round(msToAngle(remaining, unit) * ANGLE_QUANTUM) / ANGLE_QUANTUM);
            setRemainingSec(Math.ceil(remaining / 1000));
            countdownFrameId.current = requestAnimationFrame(animate);
        };

        countdownFrameId.current = requestAnimationFrame(animate);

        return () => {
            isCancelled = true;
            if (countdownFrameId.current) cancelAnimationFrame(countdownFrameId.current);
        };
    }, [timeData, resetAutoSwitchMode, celebrate, isTransitioningToAutoSec, isTransitioningToAutoMin]);

    // Transition into an auto mode. min → sec: sweep the rainbow to 0, then show the remaining time on the
    // finer scale. hr → min: the scale stays the same, the last hour circle just grows into the dial.
    useEffect(() => {
        const target: TimeUnit | null = isTransitioningToAutoSec ? 'sec' : isTransitioningToAutoMin ? 'min' : null;
        if (!target) return;

        if (countdownFrameId.current) {
            cancelAnimationFrame(countdownFrameId.current);
            countdownFrameId.current = null;
        }

        const DURATION = target === 'min' ? 1 : 500;
        let animationStartTime: number | null = null;
        const startAngle = angleRef.current;

        const transitionAnimate = (currentTime: number) => {
            if (animationStartTime === null) animationStartTime = currentTime;
            const progress = Math.min((currentTime - animationStartTime) / DURATION, 1);
            setAngle(startAngle * Math.pow(1 - progress, 3));

            if (progress < 1) {
                countdownFrameId.current = requestAnimationFrame(transitionAnimate);
                return;
            }

            const td = timeDataRef.current;
            if (td) {
                const remaining = td.duration - (Date.now() - td.startTime);
                if (target === 'sec') {
                    wasAutoSwitchedRef.current = true;
                    setTimeUnit('sec');
                    setIsDetailView(true);
                } else {
                    wasAutoSwitchedToMinRef.current = true;
                    setTimeUnit('min');
                    setHourSlots(1);
                    setIsDetailView(false);
                    // Update Android notification to use min-mode reference cycle
                    if (isAndroid()) updateTimerNotification(remaining, MAX_TIME_MS.min);
                }
                setAngle(Math.max(0, msToAngle(remaining, target)));
            }
            if (target === 'sec') setIsTransitioningToAutoSec(false);
            else setIsTransitioningToAutoMin(false);
        };

        countdownFrameId.current = requestAnimationFrame(transitionAnimate);

        return () => {
            if (countdownFrameId.current) {
                cancelAnimationFrame(countdownFrameId.current);
                countdownFrameId.current = null;
            }
        };
    }, [isTransitioningToAutoSec, isTransitioningToAutoMin]);

    useEffect(() => () => {
        if (interruptTimeoutRef.current) clearTimeout(interruptTimeoutRef.current);
    }, []);

    // --- Derived display ---------------------------------------------------------------

    const isRunning = timeData !== null;
    const showClock = (isRunning || isPaused) && !isDragging;
    const hideRainbow = animationState === 'bursting' || isCelebrating;
    const setMs = angleToMs(snapAngle(angle, timeUnit), timeUnit);
    const setValue = formatSetValue(setMs, timeUnit);
    // A new time is shown, being dragged or waiting for play
    const isSet = !showClock && setMs > 0;
    const isSettable = !isRunning && !isImmersive && !hideRainbow && !isAlarmPlaying;
    const canPlay = !isRunning && !isDragging && !isImmersive && (isPaused || isSet);

    // The previewed end time moves on while the set time waits for play
    const [, refreshPreview] = useReducer((n: number) => n + 1, 0);
    useEffect(() => {
        if (!isSet) return;
        const interval = setInterval(refreshPreview, 5000);
        return () => clearInterval(interval);
    }, [isSet]);

    // Nothing set, running, paused or celebrating
    const isHintIdle = !isRunning && !isPaused && !isDragging && angle === 0
        && !hideRainbow && !isAlarmPlaying && !isRaining && !isImmersive;
    const hint: DialHint = isHintIdle && timeUnit !== 'hr' && hintPhase !== 'done' ? hintPhase : 'none';

    useEffect(() => {
        if (!hasMounted) return;
        try {
            if (!localStorage.getItem(HINT_SEEN_KEY)) setHintPhase('play');
        } catch {}
    }, [hasMounted]);

    useEffect(() => {
        if (hintPhase === 'done') return;
        if (!isHintIdle) {
            // First use of the dial ends the hint for good
            setHintPhase('done');
            try { localStorage.setItem(HINT_SEEN_KEY, '1'); } catch {}
            return;
        }
        const timeout = setTimeout(() => setHintPhase('done'), HINT_PLAY_MS);
        return () => clearTimeout(timeout);
    }, [hintPhase, isHintIdle]);

    const hub: HubContent = useMemo(() => {
        if (hint !== 'none') return { kind: 'hint' };
        if (canPlay) return { kind: 'play' };
        if (showClock) return { kind: 'clock', value: formatClock(remainingSec * 1000) };
        if (isSet) return { kind: 'set', value: setValue.value, unit: setValue.unit };
        return { kind: 'empty' };
    }, [hint, canPlay, showClock, isSet, remainingSec, setValue.value, setValue.unit]);

    const endTimeLabel = useMemo(() => {
        if (!timeData) return '';
        return formatTimeOfDay(timeData.startTime + timeData.duration);
    }, [timeData]);

    // While setting, preview when the timer would end if started now
    const setEndLabel = isSet ? `ends at ${formatTimeOfDay(Date.now() + setMs)}` : '';

    const caption = hideRainbow ? ''
        : isDragging ? (setEndLabel ? `${setEndLabel} – release to set` : 'release to set')
        : isPaused ? (isImmersive ? 'paused – exit fullscreen to resume' : `${formatClock(remainingSec * 1000)} left – paused`)
        : isRunning ? `ends at ${endTimeLabel}${isImmersive ? '' : ` – tap the ${timeUnit === 'hr' ? 'time' : 'center'} to pause`}`
        : isHintIdle ? (timeUnit === 'hr' ? IDLE_CAPTION_HR : IDLE_CAPTION)
        : !isSet ? ''
        : isImmersive ? 'exit fullscreen to start'
        : `${setValue.value} ${setValue.unit} · ${setEndLabel}`;
    // While the hub shows the play button, the caption is the only place with the time
    const isCaptionProminent = hub.kind === 'play';

    const ariaMax = timeUnit === 'hr' ? 12 : 60;
    const ariaUnit = timeUnit === 'hr' ? 'hours' : timeUnit === 'min' ? 'minutes' : 'seconds';
    const ariaValueText = `${formatSpoken(showClock ? remainingSec * 1000 : setMs)}${isPaused ? ', paused' : isRunning ? ' remaining' : canPlay ? ', ready to start' : ''}`;

    const muteButton = (
        <button
            type="button"
            className={iconButtonClass}
            style={{ color: 'var(--control-icon)' }}
            onClick={handleMuteToggle}
            aria-label={isMuted ? 'Unmute' : 'Mute'}
        >
            {isMuted ? <VolumeX className="h-[22px] w-[22px]" /> : <Volume2 className="h-[22px] w-[22px]" />}
        </button>
    );

    const fullscreenButton = (
        <button
            type="button"
            className={iconButtonClass}
            style={{ color: 'var(--control-icon)' }}
            onClick={onEnterFullscreen}
            aria-label="Fullscreen"
        >
            <Maximize className="h-[22px] w-[22px]" />
        </button>
    );

    const unitSwitch = (
        <TimeUnitSwitch
            mode={displayUnitModeForSwitch}
            sliderMode={sliderModeForSwitch}
            onUnitChange={handleUnitChange}
            disabled={isRunning}
        />
    );

  return (
    <>
        {/* Dial wrapper: always fixed at viewport center so the dial center never jumps during transitions */}
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center">
                <div
                    ref={containerRef}
                    data-dial-container="true"
                    role="slider"
                    tabIndex={0}
                    aria-label={`Timer (${ariaUnit})`}
                    aria-readonly={isImmersive || isRunning}
                    aria-valuemin={0}
                    aria-valuemax={ariaMax}
                    aria-valuenow={Math.round((angle / 360) * ariaMax * 10) / 10}
                    aria-valuetext={ariaValueText}
                    className={cn(
                        "relative aspect-square touch-none select-none rounded-full transition-[width] duration-400 ease-in-out pointer-events-auto focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-ring/40",
                        isImmersive && isFullscreen
                            // Leaves room for the caption, and for the balloons beside the dial on wide screens
                            ? "w-[min(94vw,80dvh)] min-[600px]:w-[min(64vw,80dvh)]"
                            : isFullscreen ? "w-[80vmin]" : "w-[320px] sm:w-[350px] md:w-[390px] lg:w-[430px] xl:w-[460px]"
                    )}
                    onMouseDown={handleInteractionStart}
                    onTouchStart={handleInteractionStart}
                    onKeyDown={handleKeyDown}
                >
                    {hasMounted && (
                        <Dial
                            angle={angle}
                            isHourMode={timeUnit === 'hr'}
                            hours={angleToMs(angle, timeUnit === 'hr' ? 'hr' : 'min') / HOUR_MS}
                            hourCount={hourCount}
                            secModeProgress={secModeProgress}
                            hrModeProgress={hrModeProgress}
                            showElapsed={isDetailView && wasAutoSwitchedRef.current}
                            hideRainbow={hideRainbow}
                            hint={hint}
                            showHandle={isSettable}
                            isDragging={isDragging}
                            locked={isImmersive}
                            particles={explosionParticles}
                            hub={hub}
                            hubInteractive={canPlay || (isRunning && !isImmersive)}
                            onHubActivate={togglePause}
                            onQuickSet={handleQuickSet}
                            svgRef={svgRef}
                        />
                    )}
                    <p
                        aria-hidden="true"
                        className={cn("pointer-events-none absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap text-muted-foreground transition-opacity duration-200", isCaptionProminent ? "text-base font-bold" : "text-[13px]")}
                        style={{ opacity: caption ? 1 : 0 }}
                    >
                        {caption || ' '}
                    </p>
                </div>
                {/* The dial's SVG is hidden from screen readers; the keyboard uses Enter on the slider */}
                {(canPlay || (isRunning && !isImmersive)) && (
                    <button type="button" tabIndex={-1} className="sr-only pointer-events-auto" onClick={togglePause}>
                        {isRunning ? 'Pause timer' : isPaused ? 'Resume timer' : 'Start timer'}
                    </button>
                )}
        </div>

        {hasMounted && !isImmersive && (
            isForcedFullscreen ? (
                /* Forced fullscreen (low height): sound and fullscreen bottom-left, unit switch bottom-right */
                <>
                    <div className={cn(pillClass, "fixed z-50 bottom-4 left-4")} style={{ background: 'var(--control-bg)' }}>
                        {muteButton}
                        {fullscreenButton}
                    </div>
                    <div className={cn(pillClass, "fixed z-50 bottom-4 right-4")} style={{ background: 'var(--control-bg)' }}>
                        {unitSwitch}
                    </div>
                </>
            ) : (
                <div className={cn(pillClass, "fixed z-50 bottom-14 left-1/2 -translate-x-1/2")} style={{ background: 'var(--control-bg)' }}>
                    {muteButton}
                    {unitSwitch}
                    {fullscreenButton}
                </div>
            )
        )}
    </>
  );
}
