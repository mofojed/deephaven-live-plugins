import React from 'react';
import { sparklinePoints } from './format';

export interface SparklineProps {
  values: number[];
  width?: number;
  height?: number;
  className?: string;
}

export function Sparkline({
  values,
  width = 260,
  height = 40,
  className = 'qg-sparkline',
}: SparklineProps): JSX.Element | null {
  const points = sparklinePoints(values, width, height);
  if (points.length === 0) {
    return null;
  }
  const line = points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`);
  const area = `M0,${height} L${line.join(' L')} L${width},${height} Z`;
  return (
    <svg
      className={className}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="Usage history"
    >
      <path className="qg-sparkline-area" d={area} />
      <polyline className="qg-sparkline-line" points={line.join(' ')} />
    </svg>
  );
}

export default Sparkline;
