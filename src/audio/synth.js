// Small DSP toolbox used to synthesise every sound effect in the game into Float32Arrays.
export const TAU = Math.PI * 2;

export function randomSource(seed) {
  let state = seed % 2147483647 || 1;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

// A mono clip under construction. Every method returns `this` so recipes read top to bottom.
export class Clip {
  constructor(seconds, sampleRate, seed = 1) {
    this.sr = sampleRate;
    this.length = Math.floor(seconds * sampleRate);
    this.data = new Float32Array(this.length);
    this.random = randomSource(seed * 7919 + 101);
  }

  blank() {
    const c = new Clip(0, this.sr, 1);
    c.length = this.length;
    c.data = new Float32Array(this.length);
    c.random = this.random;
    return c;
  }

  // add fn(t, i) to the clip, starting at `at` seconds
  add(fn, at = 0) {
    const start = Math.floor(at * this.sr);
    for (let i = start; i < this.length; i++) this.data[i] += fn((i - start) / this.sr, i);
    return this;
  }

  // decaying white noise burst
  noise(amp, decay, at = 0, attack = 0.0005) {
    const r = this.random;
    return this.add((t) => (r() * 2 - 1) * amp * Math.min(1, t / attack) * Math.exp(-t * decay), at);
  }

  // decaying sine, optionally sweeping from f0 to f1
  tone(amp, f0, f1, decay, at = 0, sweep = 25) {
    let phase = 0;
    return this.add((t) => {
      phase += (f1 + (f0 - f1) * Math.exp(-t * sweep)) / this.sr;
      return Math.sin(phase * TAU) * amp * Math.exp(-t * decay);
    }, at);
  }

  // a few inharmonic partials: the ring of a struck metal part
  metal(amp, base, decay, at = 0) {
    const ratios = [1, 1.51, 2.27, 3.13, 4.38];
    ratios.forEach((k, i) => this.tone(amp / (i + 1.4), base * k, base * k, decay * (1 + i * 0.45), at));
    return this;
  }

  lowpass(fc) {
    const a = Math.exp(-TAU * fc / this.sr);
    let y = 0;
    for (let i = 0; i < this.length; i++) { y = (1 - a) * this.data[i] + a * y; this.data[i] = y; }
    return this;
  }

  highpass(fc) {
    const a = Math.exp(-TAU * fc / this.sr);
    let y = 0, prev = 0;
    for (let i = 0; i < this.length; i++) {
      const x = this.data[i];
      y = a * (y + x - prev);
      prev = x;
      this.data[i] = y;
    }
    return this;
  }

  // low-pass whose cutoff glides exponentially: distant air absorption on tails
  closing(f0, f1, rate) {
    let y = 0;
    for (let i = 0; i < this.length; i++) {
      const fc = f1 + (f0 - f1) * Math.exp(-(i / this.sr) * rate);
      const a = Math.exp(-TAU * fc / this.sr);
      y = (1 - a) * this.data[i] + a * y;
      this.data[i] = y;
    }
    return this;
  }

  drive(k) {
    for (let i = 0; i < this.length; i++) this.data[i] = Math.tanh(this.data[i] * k);
    return this;
  }

  gain(g) {
    for (let i = 0; i < this.length; i++) this.data[i] *= g;
    return this;
  }

  mix(other, g = 1, at = 0) {
    const start = Math.floor(at * this.sr);
    const n = Math.min(other.length, this.length - start);
    for (let i = 0; i < n; i++) this.data[start + i] += other.data[i] * g;
    return this;
  }

  // multiply by an envelope function of time
  shape(fn) {
    for (let i = 0; i < this.length; i++) this.data[i] *= fn(i / this.sr);
    return this;
  }

  // peak-normalise and fade the last few milliseconds so nothing clicks
  finish(peak = 1) {
    let max = 0;
    for (let i = 0; i < this.length; i++) max = Math.max(max, Math.abs(this.data[i]));
    const g = max > 0 ? peak / max : 0;
    const fade = Math.min(this.length, Math.floor(0.012 * this.sr));
    for (let i = 0; i < this.length; i++) {
      const left = this.length - 1 - i;
      this.data[i] *= g * (left < fade ? left / fade : 1);
    }
    return this;
  }
}
