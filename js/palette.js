// Every voxel in the game stores one byte: an index into this table.
// The shaders read the table as a 256x3 texture. Colours are flat: no speckle.
//   e: light it gives off   r: roughness   m: metal   f: mirror reflectance   w: how wet the surface is
export const M = {};
const rows = [null];

function def(name, hex, o = {}) {
  M[name] = rows.length;
  rows.push({ hex, e: 0, r: 0.9, m: 0, f: 0, w: 0, ...o });
}

// Shared
def('stone', '#a3a29d');
def('stoneDark', '#74746f');
def('scorch', '#2a2624');
def('ember', '#ff6a2a', { e: 2.2 });
def('white', '#ecebe6', { r: 0.5 });
def('wood', '#6b5540');

// City: dark blue concrete, one warm light, one red
def('wallA', '#46525f', { r: 0.8 });
def('wallB', '#37424e', { r: 0.8 });
def('wallC', '#58646f', { r: 0.8 });
def('glass', '#141b24', { r: 0.08, f: 0.09 });
def('asphalt', '#20252c', { r: 0.35, f: 0.05, w: 1 });
def('lane', '#8d9296', { r: 0.4, f: 0.05, w: 0.6 });
def('pavement', '#4b545e', { r: 0.6, f: 0.04, w: 0.5 });
def('window', '#ffc489', { e: 1.9 });
def('slit', '#ffdcb4', { e: 5.5 });
def('lamp', '#ffb066', { e: 24 });
def('red', '#ff3524', { e: 8 });
def('beacon', '#ff3524', { e: 22 });
def('farWindow', '#ffc489', { e: 0.6 }); // the same lights averaged over a 4-voxel block
def('farSlit', '#ffdcb4', { e: 2.2 });
def('farRed', '#ff3524', { e: 2.6 });
def('farStreet', '#b8814e', { e: 0.42 });
def('garden', '#2c4a3c');

// Valley and lake
def('grass', '#80a04c');
def('meadow', '#97b35c');
def('soil', '#8b7355');
def('wheat', '#e2c67c');
def('pine', '#35694f');
def('leaf', '#e6a83a');
def('gravel', '#cfc8b8');
def('sand', '#f1e3be');
def('sandWet', '#dccca0');
def('bed', '#c3cda9');
def('bedDeep', '#93b3a1');
def('plaster', '#f1ece0', { r: 0.7 });
def('slate', '#3f4855');
def('snow', '#f0f3f7', { r: 0.55 });

// Canyon: three close reds and one pale band
def('strataA', '#a8613f');
def('strataB', '#bd7450');
def('strataC', '#d08e64');
def('strataD', '#ecd3b0');
def('dune', '#e2b283');
def('scrub', '#7f8f62');

// Sea ice
def('ice', '#a9cfe3', { r: 0.2, f: 0.04 });
def('iceBlue', '#6db1d4', { r: 0.18, f: 0.05 });
def('iceDeep', '#2a6f9c', { r: 0.14, f: 0.05 });
def('seabed', '#16323f');
def('module', '#d2452b', { r: 0.45 });

// Craft: yours is white, theirs is red
def('hull', '#f1f0eb', { r: 0.3, f: 0.05 });
def('graphite', '#2b2f35', { r: 0.4, f: 0.05 });
def('canopy', '#0a0f16', { r: 0.03, f: 0.14 });
def('thrust', '#cfeeff', { e: 20 });
def('lacquer', '#c0201c', { r: 0.24, f: 0.05 });
def('carbon', '#232328', { r: 0.4, f: 0.05 });
def('alloy', '#b5b0a8', { r: 0.34, m: 0.7, f: 0.2 });
def('eye', '#ffd9d2', { e: 12 });
def('burner', '#ff8a52', { e: 16 });
def('core', '#ffe3dc', { e: 14 });

// Pickups
def('pkFan', '#ffbe4d', { e: 4.5 });
def('pkLance', '#a4dcff', { e: 4.5 });
def('pkSeek', '#9dffab', { e: 4.5 });
def('pkHull', '#ffffff', { e: 4.5 });

const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
export const paletteRGB = new Float32Array(256 * 3); // linear, for debris
export const paletteE = new Float32Array(256);
export const paletteData = (() => {
  const d = new Uint8Array(256 * 3 * 4);
  rows.forEach((p, i) => {
    if (!p) return;
    const n = parseInt(p.hex.slice(1), 16), rgb = [lin(n >> 16), lin((n >> 8) & 255), lin(n & 255)];
    for (let k = 0; k < 3; k++) { paletteRGB[i * 3 + k] = rgb[k]; d[i * 4 + k] = Math.round(Math.sqrt(rgb[k]) * 255); }
    paletteE[i] = p.e; d[i * 4 + 3] = Math.round(p.r * 255);
    const r1 = (256 + i) * 4; d[r1] = Math.round(Math.sqrt(p.e / 40) * 255); d[r1 + 1] = Math.round(p.m * 255); d[r1 + 2] = Math.round(p.f * 255);
    d[(512 + i) * 4] = Math.round(p.w * 255);
  });
  return d;
})();
