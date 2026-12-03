export const ARC_CENTER = 7;
const radius = 5;

function point(degrees) {
  const angle = (degrees - 90) * Math.PI / 180;
  return `${(ARC_CENTER + radius * Math.cos(angle)).toFixed(2)},${(ARC_CENTER + radius * Math.sin(angle)).toFixed(2)}`;
}

// The first 270 degrees of the running indicator.
export const ARC_PATH = `M${point(0)} A${radius},${radius} 0 1 1 ${point(270)}`;

export const STILL_PATHS = {
  done: 'M2.8 7.6 5.2 10 11.2 4',
  fail: 'M3.5 3.5 10.5 10.5M10.5 3.5 3.5 10.5',
  stop: 'M4 7h6',
};
