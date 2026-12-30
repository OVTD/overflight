import { genChunk, cargo } from './gen.js';
onmessage = ({ data: [id, biome, lod, cx, cz] }) => { const c = genChunk(biome, lod, cx, cz); postMessage([id, c], cargo(c)); };
