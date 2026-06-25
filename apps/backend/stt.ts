import { pipeline, env } from "@huggingface/transformers";

// Configure transformers to use local caching safely inside your project directory
env.cacheDir = "./.cache";

class STTService {
  private transcriber: any = null;
  // whisper-tiny.en is exceptionally fast on modern multi-core CPUs via WASM
  private modelId = "onnx-community/whisper-tiny.en";

  async init() {
    if (!this.transcriber) {
      console.log("Initializing Native Whisper STT Engine (WASM)...");
      this.transcriber = await pipeline("automatic-speech-recognition", this.modelId, {
        dtype: "fp32", // Safe, accurate execution standard for browser audio arrays
        device: "cpu", // Forces pure WebAssembly execution natively inside Bun
      });
      console.log("Native Whisper STT Ready!");
    }
  }

  /**
   * Transcribes a raw PCM audio array into text
   * @param float32Audio Float32Array containing 16kHz mono audio samples
   */
  async transcribe(float32Audio: Float32Array): Promise<string> {
    await this.init();

    const output = await this.transcriber(float32Audio, {
      chunk_length_s: 30,
      stride_length_s: 5,
      is_multilingual: false
    });

    return output.text || "";
  }
}

export const sttService = new STTService();