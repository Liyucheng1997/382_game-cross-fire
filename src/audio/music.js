// Original lobby theme: slow minor-key pad, a pulsing bass and sparse percussion, scheduled live with oscillators.
const CHORDS = [
  [146.8, 220.0, 293.7, 349.2],
  [116.5, 174.6, 233.1, 349.2],
  [174.6, 220.0, 261.6, 349.2],
  [130.8, 196.0, 261.6, 329.6],
];
const STEP = 0.24;

export class LobbyMusic {
  constructor(ctx, bus) {
    this.ctx = ctx;
    this.bus = bus;
    this.timer = null;
  }

  start() {
    if (this.timer) return;
    const { ctx } = this;
    this.out = ctx.createGain();
    this.out.gain.setValueAtTime(0, ctx.currentTime);
    this.out.gain.linearRampToValueAtTime(0.55, ctx.currentTime + 3);
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = 950;
    this.filter.connect(this.out);
    this.out.connect(this.bus);
    this.step = 0;
    this.next = ctx.currentTime + 0.05;
    this.timer = setInterval(() => {
      while (this.next < ctx.currentTime + 0.5) {
        this.schedule(this.step++, this.next);
        this.next += STEP;
      }
    }, 120);
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    const out = this.out;
    out.gain.linearRampToValueAtTime(0, this.ctx.currentTime + 0.8);
    setTimeout(() => out.disconnect(), 900);
  }

  note(type, freq, at, length, level, target) {
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(level, at + Math.min(0.6, length * 0.3));
    env.gain.linearRampToValueAtTime(0, at + length);
    osc.connect(env);
    env.connect(target);
    osc.start(at);
    osc.stop(at + length + 0.05);
    return osc;
  }

  schedule(step, at) {
    const bar = Math.floor(step / 16);
    const chord = CHORDS[bar % CHORDS.length];
    const beat = step % 16;
    if (beat === 0) {
      for (const f of chord) {
        this.note('sawtooth', f, at, STEP * 17, 0.045, this.filter).detune.value = -6;
        this.note('sawtooth', f, at, STEP * 17, 0.045, this.filter).detune.value = 7;
      }
    }
    if (beat % 2 === 0) this.note('triangle', chord[0] / 2, at, STEP * 1.5, beat % 8 === 0 ? 0.24 : 0.12, this.out);
    if (beat === 6 || beat === 10 || beat === 13) this.note('sine', chord[(bar + beat) % 4] * 2, at, STEP * 3, 0.07, this.out);
    if (beat === 0 || beat === 10) {
      const drum = this.note('sine', 90, at, 0.28, 0.45, this.out);
      drum.frequency.setValueAtTime(110, at);
      drum.frequency.exponentialRampToValueAtTime(38, at + 0.2);
    }
  }
}
