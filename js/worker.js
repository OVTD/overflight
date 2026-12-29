import { genChunk } from './gen.js';
onmessage = ({ data: [id, biome, lod, cx, cz] }) => { const c = genChunk(biome, lod, cx, cz); postMessage([id, c], c.map((a) => a.buffer)); };
