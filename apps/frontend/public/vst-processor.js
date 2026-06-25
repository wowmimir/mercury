class VoiceStreamProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // Simple accumulator window for our custom 16kHz downsampling logic
    this.sourceSampleRate = sampleRate; // Automatically matches the browser's hardware rate (e.g. 48000)
    this.targetSampleRate = 16000;
    this.sampleRateRatio = this.sourceSampleRate / this.targetSampleRate;
    
    this.inputOffset = 0;
    this.resultOffset = 0;
  }

  process(inputs, outputs, parameters) {
    // inputs[0][0] is the 128-sample array of Float32 audio data coming from the microphone
    const inputChannel = inputs[0][0];
    if (!inputChannel || inputChannel.length === 0) return true;

    // 1. Compute the real-time Root-Mean-Square (RMS) volume level
    let sum = 0;
    for (let i = 0; i < inputChannel.length; i++) {
      sum += inputChannel[i] * inputChannel[i];
    }
    const rms = Math.sqrt(sum / inputChannel.length);
    const volume = Math.min(1, rms * 3.2);

    // 2. Downsample this discrete 128-sample chunk on-the-fly to 16kHz
    const resultLength = Math.round(inputChannel.length / this.sampleRateRatio);
    const downsampledBuffer = new Float32Array(resultLength);
    
    let resultOffset = 0;
    let inputOffset = 0;
    
    while (resultOffset < resultLength) {
      const nextInputOffset = Math.round((resultOffset + 1) * this.sampleRateRatio);
      let accum = 0;
      let count = 0;
      for (let i = inputOffset; i < nextInputOffset && i < inputChannel.length; i++) {
        accum += inputChannel[i];
        count++;
      }
      downsampledBuffer[resultOffset] = count > 0 ? accum / count : 0;
      resultOffset++;
      inputOffset = nextInputOffset;
    }

    // 3. Post the processed metrics and raw 16kHz buffer back to the main thread
    this.port.postMessage({
      volume: volume,
      audioBuffer: downsampledBuffer.buffer
    }, [downsampledBuffer.buffer]); // Transfer buffer ownership instantly to save memory

    return true; // Keep the background processor alive
  }
}

registerProcessor('vst-processor', VoiceStreamProcessor);