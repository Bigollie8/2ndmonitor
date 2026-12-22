import React from 'react';
import { ICON_PATHS, isIconName, type IconName } from './iconPaths';

/** One line icon in the current text colour. Decorative: the button or row
 *  around it carries the accessible name. */
export function Icon({ name, size = 14, solid = false, style }: {
  name: IconName;
  size?: number | string;
  /** Filled, for the play/pause/skip shapes. */
  solid?: boolean;
  style?: React.CSSProperties;
}) {
  return (
    <svg
      viewBox="0 0 24 24" width={size} height={size} aria-hidden focusable="false"
      fill={solid ? 'currentColor' : 'none'} stroke="currentColor"
      strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"
      style={{ display: 'inline-block', verticalAlign: '-0.15em', flexShrink: 0, ...style }}
    >
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

/** A tile's or bundle's `icon` string: ours when it names one, otherwise the
 *  character itself (marketplace bundles declare their own). */
export function Glyph({ value, size }: { value: string; size?: number | string }) {
  return isIconName(value) ? <Icon name={value} size={size ?? '1.15em'} /> : <>{value}</>;
}

/** The app's own mark, simplified from the installer icon for small sizes. */
export function BrandMark({ size = 18 }: { size?: number }) {
  const bars = [['#3b82f6', 5], ['#14b8a6', 9], ['#22c55e', 14], ['#4ade80', 10], ['#a3e635', 6]] as const;
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden focusable="false" style={{ display: 'block', flexShrink: 0 }}>
      <rect x="0.5" y="0.5" width="23" height="23" rx="6" fill="#0b1020" stroke="rgba(255,255,255,0.18)" />
      {bars.map(([fill, h], i) => <rect key={fill} x={4 + i * 3.4} y={19 - h} width="2.4" height={h} rx="0.8" fill={fill} />)}
    </svg>
  );
}
