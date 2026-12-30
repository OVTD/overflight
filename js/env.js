// Light and air for each place. Colours are linear radiance.
//   gnd: average colour of the ground, for bounced light
//   fog: ground mist density, its height, distance haze, sun shafts     cloud: 1 is clear, lower is more     disc: radius of the sun or moon in radians
const n3 = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
export const ENV = [
  { name: 'City', sun: n3([-0.42, 0.62, 0.55]), sunC: [0.095, 0.125, 0.185], sunR: 0.03, disc: 0.030, glare: 9, skyZ: [0.005, 0.011, 0.028], skyH: [0.050, 0.056, 0.080], fog: [0.0028, 26, 0.0019, 0.0],
    abs: [0.30, 0.20, 0.17], scat: [0.008, 0.018, 0.024], cloud: 1, stars: 0.35, exp: 2.9, sat: 1.10, tint: [1.0, 1.0, 1.0], fill: 0.16, caus: 0, gnd: [0.10, 0.075, 0.06], bloom: 0.06 },
  { name: 'Valley', sun: n3([0.62, 0.42, 0.62]), sunC: [5.7, 4.3, 2.9], sunR: 0.03, disc: 0.022, glare: 7, skyZ: [0.26, 0.68, 1.55], skyH: [2.7, 2.65, 2.55], fog: [0.0009, 12, 0.00135, 0.026],
    abs: [0.32, 0.12, 0.11], scat: [0.03, 0.095, 0.090], cloud: 0.68, stars: 0, exp: 0.66, sat: 1.10, tint: [1.0, 1.0, 1.0], fill: 0.18, caus: 0.3, gnd: [0.20, 0.24, 0.10], bloom: 0.035 },
  { name: 'Lake', sun: n3([0.55, 0.72, 0.42]), sunC: [5.6, 5.2, 4.6], sunR: 0.02, disc: 0.020, glare: 7, skyZ: [0.10, 0.42, 1.40], skyH: [1.9, 2.6, 3.3], fog: [0.0003, 14, 0.00125, 0.01],
    abs: [0.30, 0.050, 0.038], scat: [0.008, 0.105, 0.125], cloud: 0.65, stars: 0, exp: 0.62, sat: 1.12, tint: [1.0, 1.0, 1.0], fill: 0.20, caus: 0.6, gnd: [0.20, 0.30, 0.28], bloom: 0.03 },
  { name: 'Canyon', sun: n3([-0.62, 0.36, 0.68]), sunC: [6.3, 4.1, 2.45], sunR: 0.03, disc: 0.026, glare: 6, skyZ: [0.14, 0.50, 1.15], skyH: [3.5, 2.75, 2.2], fog: [0.0005, 24, 0.00125, 0.018],
    abs: [0.30, 0.20, 0.24], scat: [0.05, 0.085, 0.07], cloud: 0.76, stars: 0, exp: 0.64, sat: 1.06, tint: [1.0, 1.0, 1.0], fill: 0.18, caus: 0.2, gnd: [0.52, 0.27, 0.15], bloom: 0.035 },
  { name: 'Sea ice', sun: n3([0.55, 0.30, 0.74]), sunC: [2.9, 2.35, 2.15], sunR: 0.03, disc: 0.034, glare: 4, skyZ: [0.055, 0.160, 0.46], skyH: [2.0, 1.45, 1.36], fog: [0.0007, 14, 0.0014, 0.013],
    abs: [0.40, 0.13, 0.085], scat: [0.005, 0.034, 0.050], cloud: 1, stars: 0, exp: 1.02, sat: 1.08, tint: [1.0, 1.0, 1.0], fill: 0.2, caus: 0, gnd: [0.55, 0.62, 0.72], bloom: 0.04 },
];
// What reaches a surface from above, from the horizon, and off the ground
export const ambient = (e) => { const k = 0.40, U = [0, 1, 2].map((i) => (e.skyZ[i] * 0.72 + e.skyH[i] * 0.28) * k + e.sunC[i] * 0.03), H = [0, 1, 2].map((i) => (e.skyZ[i] * 0.3 + e.skyH[i] * 0.7) * k + e.sunC[i] * 0.03); return { U, H, B: [0, 1, 2].map((i) => e.gnd[i] * (e.sunC[i] * Math.max(0.3, e.sun[1]) * 0.62 + U[i] * 0.8)) }; };
export const veil = (e) => [0, 1, 2].map((i) => e.skyH[i] * 0.75 + e.skyZ[i] * 0.25 + e.sunC[i] * 0.05);
