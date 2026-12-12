// Records the mic for the floating pill: 16 kHz mono, only while the talk key is held (the macOS mic indicator is
// lit only then). Echo cancellation is off: Apple's voice processing can cut off a Zoom/Meet call's mic.

export interface Recording { stop(): Float32Array; level(): number }

export async function startRecording(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  const ctx = new AudioContext({ sampleRate: 16000 });
  const source = ctx.createMediaStreamSource(stream);
  const node = ctx.createScriptProcessor(2048, 1, 1);
  const chunks: Float32Array[] = [];
  let rms = 0;
  node.onaudioprocess = (e) => {
    const data = e.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(data));
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i]! * data[i]!;
    rms = Math.sqrt(sum / data.length);
  };
  source.connect(node);
  node.connect(ctx.destination); // a ScriptProcessor only runs while connected; it outputs silence
  let stopped = false;
  return {
    level: () => Math.min(1, rms * 6),
    stop: () => {
      if (!stopped) {
        stopped = true;
        node.disconnect(); source.disconnect();
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close();
      }
      const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
      let o = 0;
      for (const c of chunks) { out.set(c, o); o += c.length; }
      return out;
    },
  };
}
