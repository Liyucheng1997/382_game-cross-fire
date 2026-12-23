// Renders sound recipes off the main thread. In: { keys, sampleRate }. Out, one message per sound: { key, data: Float32Array }.
import { RECIPES } from './sounds.js';

self.onmessage = ({ data: { keys, sampleRate } }) => {
  for (const key of keys) {
    const clip = RECIPES[key](sampleRate);
    self.postMessage({ key, data: clip.data }, [clip.data.buffer]);
  }
};
