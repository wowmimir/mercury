import { prisma } from "./db";
import { ttsService } from "./tts";
import { sttService } from "./stt";
import OpenAI from "openai";

// Points to your local Ollama instance running Ministral
const ollama = new OpenAI({
    baseURL: "http://localhost:11434/v1/",
    apiKey: "ollama",
});

export function handleInterviewSocket(interviewId: string) {
    let audioChunks: Float32Array[] = [];

    const getContext = async () => {
        return await prisma.interview.findFirst({ where: { id: interviewId } });
    };

    return {
        onOpen: async (ws: any) => {
            console.log(`Interview ${interviewId} live with Ministral!`);
            const interview = await getContext();

            const initialPrompt = `Hello! Welcome to your interview. I see from your background that you have experience matching your GitHub repository metadata. Let's start: can you introduce yourself and tell me about a project you are proud of?`;

            const { audioData } = await ttsService.generateSpeech(initialPrompt);
            ws.send(audioData.buffer);

            await prisma.message.create({
                data: { interviewId, type: "Assistant", message: initialPrompt }
            });
        },

        onMessage: async (ws: any, message: string | Buffer) => {
            // SCENARIO A: Receiving incoming live microphone data from client
            if (message instanceof Buffer || message instanceof ArrayBuffer) {
                let floatArray: Float32Array;

                if (message instanceof Buffer) {
                    floatArray = new Float32Array(
                        message.buffer as ArrayBuffer,
                        message.byteOffset,
                        message.byteLength / Float32Array.BYTES_PER_ELEMENT
                    );
                } else {
                    floatArray = new Float32Array(message);
                }

                audioChunks.push(floatArray);
                return;
            }

            // SCENARIO B: System events (JSON strings) sent by client tracking speech activity
            const event = JSON.parse(message.toString());

            if (event.type === "user_finished_speaking") {
                console.log("User stopped speaking. Combining audio tracks...");

                // Immediately inform the frontend UI to display "Thinking..." and mute mic
                ws.send(JSON.stringify({ type: "ai_thinking" }));

                let totalLength = audioChunks.reduce((acc, chunk) => acc + chunk.length, 0);
                let mergedAudio = new Float32Array(totalLength);
                let offset = 0;
                for (const chunk of audioChunks) {
                    mergedAudio.set(chunk, offset);
                    offset += chunk.length;
                }
                audioChunks = []; // Clear token arrays for next turn

                if (totalLength === 0) return;

                console.log("Transcribing user response via optimized engine...");
                const userTranscript = await sttService.transcribe(mergedAudio);
                console.log(`User Said: "${userTranscript}"`);

                if (!userTranscript.trim() || userTranscript.trim().toLowerCase() === "you") {
                    console.log("Empty or noise-induced artifact response detected. Bypassing turn.");
                    return;
                }

                // 1. SAVE THE USER MESSAGE FIRST SO IT ACCURATELY REFLECTS IN HISTORICAL RECORD
                await prisma.message.create({
                    data: { interviewId, type: "User", message: userTranscript }
                });

                // 2. FETCH HISTORY NOW THAT THE NEWEST TURN IS GUARANTEED TO BE COMMITTED
                const rawHistory = await prisma.message.findMany({
                    where: { interviewId },
                    orderBy: { id: "asc" }
                });

                const interviewData = await getContext();

                // 3. MAP THE HISTORY CLEANLY FOR MISTRAL'S VALIDATOR
                const conversationHistory = rawHistory
                    .filter(m => m.message && m.message.trim().length > 0)
                    .map(m => ({
                        role: m.type === "Assistant" ? ("assistant" as const) : ("user" as const),
                        content: m.message
                    }));

                // 4. BUILD THE COMPLETE PAYLOAD WITH THE SYSTEM PROMPT


                // 5. SAFETY CHECKS: Force the last turn to be the 'user' turn if things desynced


                let fullAiReply = "";

                const finalMessagesPayload = [
                    {
                        role: "system" as const,
                        content: `You are an expert technical AI interviewer. Review this user background data: ${interviewData?.githubMetadata}. 
        
        CRITICAL OUTPUT RULES:
        1. Keep your responses warm, brief, conversational, and limited to 1-2 clarifying questions.
        2. DO NOT use any markdown formatting whatsoever. Never use asterisks (**), dashes, bullet points, or numbered lists.
        3. Write out lists or numbers as words (e.g., say "First... Second..." instead of "1... 2...").
        4. Output pure plaintext sentences that can be read naturally by a human.`
                    },
                    ...conversationHistory
                ];

                if (finalMessagesPayload[finalMessagesPayload.length - 1].role !== "user") {
                    finalMessagesPayload.push({
                        role: "user" as const,
                        content: userTranscript
                    });
                }

                console.log("Consulting Ministral...");
                const lmStream = await ollama.chat.completions.create({
                    model: "ministral-3:3b-cloud",
                    stream: true,
                    messages: finalMessagesPayload
                });
                for await (const chunk of lmStream) {
                    const text = chunk.choices[0]?.delta?.content || "";
                    fullAiReply += text;
                }

                // Global sanity sanitizer to strip any accidental leak of special characters
                let cleanSpeechText = fullAiReply
                    .replace(/[*#_`~>\-\[\]()]/g, "") // Nuclear option: strips all markdown notation characters completely
                    .replace(/\s+/g, " ")             // Normalize spaces and strip breaks
                    .trim();

                if (cleanSpeechText.length > 0) {
                    console.log("Synthesizing COMPLETE structural response block:", cleanSpeechText);
                    const { audioData } = await ttsService.generateSpeech(cleanSpeechText);
                    ws.send(audioData.buffer);
                }

                await prisma.message.create({
                    data: { interviewId, type: "Assistant", message: fullAiReply }
                });
            }
        },

        onClose: (ws: any) => {
            console.log(`Live websocket drop for conversation: ${interviewId}`);
        }
    };
}