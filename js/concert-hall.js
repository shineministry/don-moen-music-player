/* Concert Hall: quiet stereo reflections over a dry vocal. */
window.ConcertHall = (() => {
  const KEY = "dmp:concert-hall";
  const AudioContext = window.AudioContext || window.webkitAudioContext;

  function enabled() {
    try { return localStorage.getItem(KEY) === "on"; } catch { return false; }
  }

  function remember(value) {
    try { localStorage.setItem(KEY, value ? "on" : "off"); } catch { /* Optional preference. */ }
  }

  function create(context) {
    const input = context.createGain();
    const dry = context.createGain();
    const wet = context.createGain();
    const highpass = context.createBiquadFilter();
    const lowpass = context.createBiquadFilter();
    const room = context.createConvolver();
    highpass.type = "highpass";
    highpass.frequency.value = 170;
    lowpass.type = "lowpass";
    lowpass.frequency.value = 4500;
    dry.gain.value = 1;
    wet.gain.value = 0;
    input.connect(dry).connect(context.destination);
    input.connect(highpass).connect(lowpass).connect(room).connect(wet).connect(context.destination);

    const rate = context.sampleRate;
    const length = Math.ceil(rate * 0.62);
    const impulse = context.createBuffer(2, length, rate);
    const reflections = [
      [[0.021, 0.8], [0.037, 0.54], [0.058, -0.37], [0.089, 0.23]],
      [[0.026, 0.79], [0.044, 0.50], [0.067, -0.33], [0.099, 0.20]]
    ];
    // Seeded noise supplies a short diffuse decay without adding audience sound.
    let seed = 907;
    for (let channel = 0; channel < 2; channel++) {
      const samples = impulse.getChannelData(channel);
      for (let i = Math.floor(rate * 0.04); i < length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const t = i / rate - 0.04;
        samples[i] = (seed / 0x100000000 * 2 - 1) * 0.055 * Math.exp(-10 * t);
      }
      for (const [time, level] of reflections[channel]) samples[Math.round(time * rate)] += level;
    }
    room.buffer = impulse;

    return {
      input,
      setEnabled(value) {
        const now = context.currentTime;
        for (const [param, target] of [[dry.gain, value ? 0.94 : 1], [wet.gain, value ? 0.11 : 0]]) {
          param.cancelScheduledValues(now);
          param.setTargetAtTime(target, now, 0.035);
        }
      }
    };
  }

  return { AudioContext, create, enabled, remember };
})();
