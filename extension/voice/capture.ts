/* AudioWorklet. Chrome performs anti-aliased input resampling in the AudioContext. */
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: typeof AudioWorkletProcessor): void;

class VoiceCapture extends AudioWorkletProcessor {
  private packet = new Float32Array(512);
  private head = 0;
  private recording = true;

  constructor() {
    super();
    if (sampleRate !== 16000) throw new Error('Unexpected context sample rate');
    this.port.onmessage = (event) => {
      if (event.data === 'stop') {
        this.recording = false;
        if (this.head) this.flush();
        this.port.postMessage('ended');
      }
    };
  }

  private flush() {
    const packet = this.packet;
    this.port.postMessage(packet, [packet.buffer]);
    this.packet = new Float32Array(512);
    this.head = 0;
  }

  process(inputs: Float32Array[][]) {
    if (!this.recording) return false;
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      this.packet[this.head++] = channel[i];
      if (this.head === this.packet.length) this.flush();
    }
    // No microphone samples are ever written to an output channel.
    return true;
  }
}
registerProcessor('tablilt-input', VoiceCapture);
