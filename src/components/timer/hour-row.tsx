"use client";

import React, { memo } from 'react';
import {
    CENTER, DIAL_RADIUS, HUB_RADIUS, HOUR_SLOTS_MAX, KNOB_RADIUS, KNOB_ACTIVE_RADIUS, TICK_END_RADIUS,
    hourRowLayout, labelColor, polarToCartesian,
} from './geometry';
import { RainbowArcs, type HubContent } from './dial';

const MOVE_CLASS = 'transition-[transform,opacity] duration-400 ease-in-out motion-reduce:transition-none';

/** Moves artwork drawn at dial size around the dial center to a circle of the row */
const placeCircle = ({ x, y, r }: { x: number; y: number; r: number }): React.CSSProperties => {
    const scale = r / DIAL_RADIUS;
    return { transform: `translate(${x - CENTER * scale}px, ${y - CENTER * scale}px) scale(${scale})` };
};

const HourFace = memo(function HourFace({ hour }: { hour: number }) {
    return (
        <>
            <circle cx={CENTER} cy={CENTER} r={DIAL_RADIUS} style={{ fill: 'var(--dial-face)', stroke: 'var(--dial-ink)' }} strokeWidth="2" strokeOpacity="0.4" />
            {Array.from({ length: 12 }, (_, i) => {
                const start = polarToCartesian(TICK_END_RADIUS - (i % 3 === 0 ? 14 : 8), i * 30);
                const end = polarToCartesian(TICK_END_RADIUS, i * 30);
                return <line key={i} x1={start.x} y1={start.y} x2={end.x} y2={end.y} stroke="var(--dial-ink)" strokeWidth="3" />;
            })}
            <circle cx={CENTER} cy={CENTER} r={HUB_RADIUS} style={{ fill: 'var(--hub)' }} />
            <text x={CENTER} y={CENTER + 3} textAnchor="middle" dominantBaseline="middle" fontSize="46" fontWeight="bold" style={{ fill: labelColor(hour - 1) }}>{hour}</text>
        </>
    );
});

const HourCircle = memo(function HourCircle({ index, count, angle }: { index: number; count: number; angle: number }) {
    const visible = index < count;
    return (
        <g data-hour={visible ? index + 1 : undefined} className={MOVE_CLASS}
            style={{ ...placeCircle(hourRowLayout(count).circles[Math.min(index, count - 1)]), opacity: visible ? 1 : 0 }}>
            <HourFace hour={index + 1} />
            <RainbowArcs angle={angle} elapsed={false} />
        </g>
    );
});

interface HourRowProps {
    /** Time shown, in hours */
    hours: number;
    /** Number of circles */
    count: number;
    hideRainbow: boolean;
    isDragging: boolean;
    hub: HubContent;
    interactive: boolean;
    onActivate: () => void;
}

/** Hour mode: one circle per hour, so a full rainbow always means one hour. The last circle empties first. */
export function HourRow({ hours, count, hideRainbow, isDragging, hub, interactive, onActivate }: HourRowProps) {
    const layout = hourRowLayout(count);
    const active = Math.min(count, Math.max(1, Math.ceil(hours - 1e-6))) - 1;
    const activeCircle = layout.circles[active];
    const knob = polarToCartesian(DIAL_RADIUS, (hours - active) * 360);
    // The handle shrinks less than the circle, so that it stays easy to grab
    const knobScale = 0.8 * DIAL_RADIUS / activeCircle.r;

    return (
        <>
            {Array.from({ length: HOUR_SLOTS_MAX }, (_, i) => (
                <HourCircle key={i} index={i} count={count} angle={hideRainbow ? 0 : Math.min(1, Math.max(0, hours - i)) * 360} />
            ))}
            {!hideRainbow && hours > 0 && (
                <g key={active} data-dial-handle="true" className={MOVE_CLASS} style={placeCircle(activeCircle)}>
                    <circle cx={knob.x} cy={knob.y} r={KNOB_ACTIVE_RADIUS * knobScale} fill="transparent" />
                    <circle cx={knob.x} cy={knob.y} r={(isDragging ? KNOB_ACTIVE_RADIUS : KNOB_RADIUS) * knobScale}
                        style={{ fill: 'var(--knob-fill)', stroke: 'var(--knob-stroke)' }} strokeWidth={2.5 * knobScale} />
                </g>
            )}
            {(hub.kind === 'clock' || hub.kind === 'set') && (
                <g className={MOVE_CLASS}
                    {...(interactive ? { 'data-dial-container-child': true, onClick: onActivate } : {})}
                    style={{ transform: `translate(${CENTER}px, ${layout.clockY}px)`, cursor: interactive ? 'pointer' : undefined, pointerEvents: interactive ? undefined : 'none' }}>
                    <rect x="-62" y="-18" width="124" height="36" rx="18" style={{ fill: 'var(--hub)' }} />
                    <text x={interactive ? -9 : 0} y="1.5" textAnchor="middle" dominantBaseline="middle" fontSize="21" fontWeight="bold"
                        style={{ fill: 'var(--hub-text)', fontVariantNumeric: 'tabular-nums' }}>
                        {hub.value}{hub.kind === 'set' && ` ${hub.unit}`}
                    </text>
                    {interactive && hub.kind === 'clock' && (
                        <path style={{ fill: 'var(--hub-subtle)' }} d={hub.paused ? 'M39 -7 L51 0 L39 7 Z' : 'M39 -6 h4 v12 h-4 Z M46 -6 h4 v12 h-4 Z'} />
                    )}
                </g>
            )}
        </>
    );
}
