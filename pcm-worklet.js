class DictationPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(640);
    this.length = 0;
    this.port.onmessage = ({ data }) => {
      if (data !== "flush") return;
      this.send();
      this.port.postMessage({ type: "flushed" });
    };
  }

  send() {
    if (this.length === 0) return;
    const samples = this.samples.slice(0, this.length);
    this.port.postMessage({ type: "pcm", samples }, [samples.buffer]);
    this.length = 0;
  }

  process(inputs) {
    const mono = inputs[0][0];
    if (!mono) return true;
    for (const sample of mono) {
      this.samples[this.length++] = sample;
      if (this.length === this.samples.length) this.send();
    }
    return true;
  }
}

registerProcessor("dictation-pcm", DictationPcm);
