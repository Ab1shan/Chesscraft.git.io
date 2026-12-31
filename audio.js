/* Synthesized chess sound effects (no external files needed) */
(function (global) {
  'use strict';
  let ctx = null;
  let enabled = true;

  function ac() {
    if (!enabled) return null;
    if (!ctx) {
      const C = global.AudioContext || global.webkitAudioContext;
      if (!C) return null;
      ctx = new C();
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  function noiseBurst(c, dur, freq, gainVal, delay = 0) {
    const n = Math.floor(c.sampleRate * dur);
    const buf = c.createBuffer(1, n, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (n * 0.3));
    const src = c.createBufferSource();
    src.buffer = buf;
    const filter = c.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = 1.2;
    const gain = c.createGain();
    const t = c.currentTime + delay;
    gain.gain.setValueAtTime(gainVal, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter).connect(gain).connect(c.destination);
    src.start(t);
  }

  function tone(c, f1, f2, dur, gainVal, type = 'sine', delay = 0) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    const t = c.currentTime + delay;
    osc.type = type;
    osc.frequency.setValueAtTime(f1, t);
    if (f2) osc.frequency.exponentialRampToValueAtTime(f2, t + dur);
    gain.gain.setValueAtTime(gainVal, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain).connect(c.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  const Sounds = {
    setEnabled(v) { enabled = !!v; },
    isEnabled() { return enabled; },
    move() {
      const c = ac(); if (!c) return;
      noiseBurst(c, 0.055, 950, 0.32);
      tone(c, 220, 90, 0.06, 0.14, 'triangle');
    },
    capture() {
      const c = ac(); if (!c) return;
      noiseBurst(c, 0.08, 1300, 0.45);
      tone(c, 300, 80, 0.09, 0.2, 'triangle');
      noiseBurst(c, 0.04, 600, 0.2, 0.045);
    },
    castle() {
      const c = ac(); if (!c) return;
      noiseBurst(c, 0.05, 900, 0.3);
      noiseBurst(c, 0.05, 1050, 0.3, 0.09);
      tone(c, 200, 90, 0.07, 0.12, 'triangle');
    },
    check() {
      const c = ac(); if (!c) return;
      tone(c, 660, 660, 0.1, 0.14, 'sine');
      tone(c, 880, 880, 0.14, 0.14, 'sine', 0.09);
    },
    gameEnd(win) {
      const c = ac(); if (!c) return;
      if (win) {
        [523, 659, 784, 1046].forEach((f, i) => tone(c, f, f, 0.26, 0.13, 'triangle', i * 0.11));
      } else {
        [440, 392, 330].forEach((f, i) => tone(c, f, f, 0.3, 0.11, 'sine', i * 0.13));
      }
    },
    tick() {
      const c = ac(); if (!c) return;
      tone(c, 1000, 900, 0.035, 0.07, 'square');
    },
    select() {
      const c = ac(); if (!c) return;
      tone(c, 520, 620, 0.04, 0.05, 'sine');
    },
    illegal() {
      const c = ac(); if (!c) return;
      tone(c, 140, 100, 0.09, 0.12, 'sawtooth');
    }
  };

  global.ChessSound = Sounds;
})(window);
