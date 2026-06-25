import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Bot, Loader2, PhoneOff, User } from "lucide-react";
import { Button } from "./ui/button";
import { VoiceOrb } from "./VoiceOrb";

type InteractionState = "connecting" | "listening" | "thinking" | "ai-speaking" | "ending";

export function Interview() {
    const { interviewId } = useParams();
    const navigate = useNavigate();

    const [pipelineState, setPipelineState] = useState<InteractionState>("connecting");
    const [aiLevel, setAiLevel] = useState(0);
    const [userLevel, setUserLevel] = useState(0);

    const socketRef = useRef<WebSocket | null>(null);
    const audioCtxRef = useRef<AudioContext | null>(null);
    const userStreamRef = useRef<MediaStream | null>(null);
    const workletNodeRef = useRef<AudioWorkletNode | null>(null);
    const rafRef = useRef<number | null>(null);

    // Dynamic timeline scheduling point for gapless audio playback
    const nextPlayTimeRef = useRef<number>(0);
    
    const stateRef = useRef<InteractionState>("connecting");
    useEffect(() => { stateRef.current = pipelineState; }, [pipelineState]);

    const SILENCE_THRESHOLD = 0.015; 
    const SILENCE_DURATION_MS = 1800; 
    const silenceStartRef = useRef<number | null>(null);
    const hasUserStartedSpeakingThisTurn = useRef<boolean>(false);

    useEffect(() => {
        let cancelled = false;

        (async () => {
            // Keep state as "connecting" initially to preserve absolute mic mute
            const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
            audioCtxRef.current = audioCtx;

            try {
                const workletCode = `
                    class VoiceStreamProcessor extends AudioWorkletProcessor {
                        constructor() {
                            super();
                            this.sourceSampleRate = sampleRate; 
                            this.targetSampleRate = 16000;
                            this.sampleRateRatio = this.sourceSampleRate / this.targetSampleRate;
                        }
                        process(inputs, outputs, parameters) {
                            const inputChannel = inputs[0][0];
                            if (!inputChannel || inputChannel.length === 0) return true;

                            let sum = 0;
                            for (let i = 0; i < inputChannel.length; i++) {
                                sum += inputChannel[i] * inputChannel[i];
                            }
                            const rms = Math.sqrt(sum / inputChannel.length);
                            const volume = Math.min(1, rms * 3.2);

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

                            this.port.postMessage({ volume, audioBuffer: downsampledBuffer.buffer }, [downsampledBuffer.buffer]);
                            return true;
                        }
                    }
                    registerProcessor('vst-processor', VoiceStreamProcessor);
                `;

                const blob = new Blob([workletCode], { type: "application/javascript" });
                const workletUrl = URL.createObjectURL(blob);
                await audioCtx.audioWorklet.addModule(workletUrl);
                URL.revokeObjectURL(workletUrl);
            } catch (err) {
                console.error("Failed to load AudioWorklet module:", err);
                return;
            }

            if (cancelled) return;

            const wsUrl = `ws://localhost:3001/api/v1/interview/${interviewId}`;
            const socket = new WebSocket(wsUrl);
            socketRef.current = socket;
            socket.binaryType = "arraybuffer";

            const stream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            });
            
            if (cancelled) {
                stream.getTracks().forEach((t) => t.stop());
                return;
            }
            userStreamRef.current = stream;

            const source = audioCtx.createMediaStreamSource(stream);
            const workletNode = new AudioWorkletNode(audioCtx, "vst-processor");
            workletNodeRef.current = workletNode;

            source.connect(workletNode);
            workletNode.connect(audioCtx.destination);

            workletNode.port.onmessage = (event) => {
                const { volume, audioBuffer } = event.data;
                setUserLevel(volume);

                // If AI is speaking, connecting, or thinking, block all speech data collection
                if (stateRef.current !== "listening") {
                    silenceStartRef.current = null;
                    hasUserStartedSpeakingThisTurn.current = false;
                    return;
                }

                if (volume > SILENCE_THRESHOLD) {
                    silenceStartRef.current = null;
                    if (!hasUserStartedSpeakingThisTurn.current) {
                        hasUserStartedSpeakingThisTurn.current = true;
                    }
                } else if (hasUserStartedSpeakingThisTurn.current) {
                    if (silenceStartRef.current === null) {
                        silenceStartRef.current = Date.now();
                    } else if (Date.now() - silenceStartRef.current > SILENCE_DURATION_MS) {
                        hasUserStartedSpeakingThisTurn.current = false;
                        silenceStartRef.current = null;
                        
                        setPipelineState("thinking"); 
                        socket.send(JSON.stringify({ type: "user_finished_speaking" }));
                    }
                }

                if (hasUserStartedSpeakingThisTurn.current && audioBuffer) {
                    socket.send(audioBuffer);
                }
            };

            // --- FIXED HIGH-ACCURACY PLAYBACK ENGINE ---
            socket.onmessage = async (msgEvent) => {
                if (typeof msgEvent.data === "string") {
                    try {
                        const signal = JSON.parse(msgEvent.data);
                        if (signal.type === "ai_thinking") {
                            setPipelineState("thinking");
                        }
                        return;
                    } catch { return; }
                }

                if (!(msgEvent.data instanceof ArrayBuffer)) return;

                // Move UI to AI speaking state immediately (mutes mic)
                setPipelineState("ai-speaking");

                const rawFloats = new Float32Array(msgEvent.data);
                if (rawFloats.length === 0) return;

                // CRITICAL TIMING FIX: Create audio buffer explicitly mapped to Kokoro's native 24kHz rate
                const KOKORO_SAMPLE_RATE = 24000;
                const audioBuffer = audioCtx.createBuffer(1, rawFloats.length, KOKORO_SAMPLE_RATE);
                audioBuffer.getChannelData(0).set(rawFloats);

                const bufferSource = audioCtx.createBufferSource();
                bufferSource.buffer = audioBuffer;

                const analyser = audioCtx.createAnalyser();
                analyser.fftSize = 256;
                bufferSource.connect(analyser);
                analyser.connect(audioCtx.destination);

                // Synchronize timelines instantly to eliminate drift cutoffs
                const currentTime = audioCtx.currentTime;
                const startTime = Math.max(currentTime, nextPlayTimeRef.current);
                
                bufferSource.start(startTime);
                nextPlayTimeRef.current = startTime + audioBuffer.duration;

                bufferSource.onended = () => {
                    // Check if all queued audio blocks have finished playing
                    if (audioCtx.currentTime >= nextPlayTimeRef.current - 0.02) {
                        console.log("AI finished speaking entirely. Opening microphone...");
                        setPipelineState("listening");
                        setAiLevel(0);
                    }
                };

                const updateAiMeter = () => {
                    const pcmData = new Uint8Array(analyser.fftSize);
                    analyser.getByteTimeDomainData(pcmData);
                    let sum = 0;
                    for (let i = 0; i < pcmData.length; i++) {
                        const v = (pcmData[i]! - 128) / 128;
                        sum += v * v;
                    }
                    const rms = Math.sqrt(sum / pcmData.length);
                    
                    if (audioCtx.currentTime < nextPlayTimeRef.current) {
                        setAiLevel(Math.min(1, rms * 3.2));
                        rafRef.current = requestAnimationFrame(updateAiMeter);
                    } else {
                        setAiLevel(0);
                    }
                };
                rafRef.current = requestAnimationFrame(updateAiMeter);
            };

            socket.onopen = () => {
                console.log("WebSocket open. Awaiting initial greeting before activation...");
                // Note: We deliberately do NOT call setPipelineState("listening") here anymore.
                // It stays in "connecting" until the server greeting payload sets it to "ai-speaking"
                // and opens the mic when it ends.
            };
        })();

        return () => {
            cancelled = true;
            cleanup();
        };
    }, [interviewId]);

    function cleanup() {
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        socketRef.current?.close();
        if (workletNodeRef.current) {
            workletNodeRef.current.disconnect();
            workletNodeRef.current.port.onmessage = null;
        }
        userStreamRef.current?.getTracks().forEach((t) => t.stop());
        audioCtxRef.current?.close().catch(() => {});
    }

    function endInterview() {
        setPipelineState("ending");
        cleanup();
        navigate(`/result/${interviewId}`);
    }

    return (
        <main className="flex h-screen w-screen flex-col overflow-hidden bg-background select-none">
            {/* Header Status Bar */}
            <header className="flex items-center justify-between px-6 py-5 border-b border-border/40">
                <div className="flex items-center gap-2 text-sm font-medium">
                    <span className="relative flex size-2">
                        <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${
                            pipelineState === "listening" ? "bg-emerald-400" : pipelineState === "thinking" ? "bg-amber-400" : "bg-violet-400"
                        }`} />
                        <span className={`relative inline-flex size-2 rounded-full ${
                            pipelineState === "listening" ? "bg-emerald-400" : pipelineState === "thinking" ? "bg-amber-400" : "bg-violet-400"
                        }`} />
                    </span>
                    <span className="capitalize">
                        {pipelineState === "connecting" && "Setting up interview parameters..."}
                        {pipelineState === "listening" && "Interview Live — Listening"}
                        {pipelineState === "thinking" && "Interviewer is thinking…"}
                        {pipelineState === "ai-speaking" && "Interviewer Speaking"}
                        {pipelineState === "ending" && "Wrapping up…"}
                    </span>
                </div>
                <span className="text-xs text-muted-foreground font-mono">Local-First Architecture</span>
            </header>

            {/* Core Interview Layout Stage */}
            <div className="flex flex-1 items-center justify-center px-6 relative">
                {pipelineState === "connecting" ? (
                    <div className="flex flex-col items-center gap-3 text-muted-foreground">
                        <Loader2 className="size-7 animate-spin text-primary" />
                        <p className="text-sm">Inference connection stable. Preparing introductory turn...</p>
                    </div>
                ) : (
                    <div className="flex w-full max-w-3xl items-center justify-center gap-12 sm:gap-24 relative">
                        {pipelineState === "thinking" && (
                            <div className="absolute inset-0 z-50 flex items-center justify-center backdrop-blur-sm bg-background/10 transition-all">
                                <div className="flex items-center gap-3 bg-card px-5 py-3 rounded-full border shadow-lg">
                                    <Loader2 className="size-4 animate-spin text-violet-500" />
                                    <span className="text-sm font-medium text-muted-foreground">Processing Response...</span>
                                </div>
                            </div>
                        )}
                        
                        <VoiceOrb
                            level={aiLevel}
                            speaking={pipelineState === "ai-speaking"}
                            label="Interviewer"
                            sublabel="Awaiting response"
                            icon={Bot}
                            accent="violet"
                        />
                        <VoiceOrb
                            level={userLevel}
                            speaking={pipelineState === "listening" && hasUserStartedSpeakingThisTurn.current}
                            label="You"
                            sublabel={pipelineState === "listening" ? "Microphone active" : "Muted"}
                            icon={User}
                            accent="emerald"
                        />
                    </div>
                )}
            </div>

            {/* Action Bar Footer */}
            <footer className="flex justify-center px-6 py-8 border-t border-border/40">
                <Button
                    variant="destructive"
                    size="lg"
                    onClick={endInterview}
                    disabled={pipelineState === "ending"}
                    className="gap-2 rounded-full px-6 shadow-sm hover:scale-102 active:scale-98 transition-transform"
                >
                    {pipelineState === "ending" ? (
                        <Loader2 className="size-4 animate-spin" />
                    ) : (
                        <PhoneOff className="size-4" />
                    )}
                    End Session
                </Button>
            </footer>
        </main>
    );
}