import { KokoroTTS } from "kokoro-js";

class TTSService {
  private synthesizer: any = null;
  // Official, production-optimized ONNX build of Kokoro 82M
  private modelId = "onnx-community/Kokoro-82M-v1.0-ONNX";

  async init() {
    if (!this.synthesizer) {
      console.log("Initializing Native Kokoro TTS Engine...");
      
      // Load the model using the dedicated Kokoro wrapper
      this.synthesizer = await KokoroTTS.from_pretrained(this.modelId, {
        dtype: "q8",    // 8-bit quantization for fast CPU execution
        device: "cpu", // Pure WASM execution, fully safe for Bun
      });
      
      console.log("Native Kokoro TTS Ready!");
    }
  }

  /**
   * Generates raw audio data from text natively
   * @param text The sentence string to speak
   * @param voice The voice profile (e.g., 'af_bella', 'am_adam', 'af_nicole')
   */
  async generateSpeech(text: string, voice: string = "af_bella") {
    await this.init();

    // Use the dedicated generate function
    const output = await this.synthesizer.generate(text, { 
      voice: voice 
    });
    
    // kokoro-js returns an object containing the raw data and saving methods
    return {
      audioData: output.audio,
      samplingRate: 24000, // Kokoro models natively output at 24000Hz
      rawOutput : output
    };
  }
}

export const ttsService = new TTSService();
