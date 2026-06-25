import { PreInterviewBody } from "./types";
import { scrapeGithub } from "./scrapers/github";
import { prisma } from "./db";
import { handleInterviewSocket } from "./sideband";
import OpenAI from "openai";

const PORT = 3001;
const activeSessions = new Map<string, ReturnType<typeof handleInterviewSocket>>();

interface WebSocketData {
    interviewId: string;
}

const ollama = new OpenAI({
    baseURL: "http://localhost:11434/v1/",
    apiKey: "ollama",
});

const server = Bun.serve<WebSocketData>({
    port: PORT,

    async fetch(req, server) {
        const url = new URL(req.url);
        const corsHeaders = {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
        };

        if (req.method === "OPTIONS") {
            return new Response(null, { headers: corsHeaders });
        }

        if (url.pathname.startsWith("/api/v1/result/") && req.method === "GET") {
            try {
                const interviewId = url.pathname.split("/").pop();
                if (!interviewId) {
                    return new Response("Missing Interview Session Token", { status: 400, headers: corsHeaders });
                }

                // Fetch current interview status
                const interview = await prisma.interview.findUnique({
                    where: { id: interviewId },
                    include: { conversations: { orderBy: { id: "asc" } } }
                });

                if (!interview) {
                    return new Response("Interview Session Not Found", { status: 404, headers: corsHeaders });
                }

                // Map transcript payload structure precisely to what the frontend expects
                const formattedTranscript = interview.conversations.map(m => ({
                    type: m.type as "Assistant" | "User",
                    content: m.message,
                    createdAt: m.createdAt ? m.createdAt.toISOString() : Date.now()
                }));

                // SCENARIO 1: If it's already analyzed, return it immediately
                if (interview.status === "Done") {
                    return new Response(JSON.stringify({
                        transcript: formattedTranscript,
                        score: interview.score ?? 0,
                        feedback: interview.feedback ?? "No feedback provided.",
                        status: "Done"
                    }), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
                }

                // SCENARIO 2: If evaluation hasn't been triggered yet, spin it off asynchronously
                if (interview.status !== "InProgress") {
                    // Update to InProgress instantly to prevent overlapping evaluation processes
                    await prisma.interview.update({
                        where: { id: interviewId },
                        data: { status: "InProgress" }
                    });

                    // Asynchronously process evaluation in background thread without blocking standard response loop
                    (async () => {
                        try {
                            console.log(`🤖 Starting evaluation analytics for interview session: ${interviewId}...`);

                            if (interview.conversations.length === 0) {
                                await prisma.interview.update({
                                    where: { id: interviewId },
                                    data: { status: "Done", score: 0, feedback: "No conversational messages were exchanged during this session." }
                                });
                                return;
                            }

                            const transcriptString = interview.conversations
                                .map(m => `${m.type}: ${m.message}`)
                                .join("\n");

                            // Trigger structural json analysis prompt from Mistral
                            const evaluationResponse = await ollama.chat.completions.create({
                                model: "ministral-3:3b-cloud",
                                messages: [
                                    {
                                        role: "system",
                                        content: `You are an advanced technical talent analytics evaluator. Evaluate the following interview transcript.
                                Your output must follow this strict format precisely:
                                SCORE: [Integer number from 0 to 10]
                                FEEDBACK: [A comprehensive, bulleted technical analysis detailing strengths, architectural gaps, and specific suggestions regarding their projects like FPGA, hardware constraints, or technical topics discussed].
                                DO NOT output any markdown structural asterisks or code block syntax. Plaintext formatting only.`
                                    },
                                    {
                                        role: "user",
                                        content: `Here is the interview conversation transcript:\n\n${transcriptString}`
                                    }
                                ]
                            });

                            const responseText = evaluationResponse.choices[0]?.message?.content || "";

                            // Parse Score and Feedback structural markers out from plaintext payload
                            const scoreMatch = responseText.match(/SCORE:\s*(\d+)/i);
                            const feedbackMatch = responseText.match(/FEEDBACK:\s*([\s\S]*)/i);

                            const extractedScore = scoreMatch ? parseInt(scoreMatch[1]!, 10) : 7;
                            let extractedFeedback = feedbackMatch ? feedbackMatch[1]!.trim() : responseText;

                            // Final cleanup to strip out leaky asterisks or stray characters from LLM response
                            extractedFeedback = extractedFeedback.replace(/[*#_`~]/g, "").trim();

                            // Update Postgres database
                            await prisma.interview.update({
                                where: { id: interviewId },
                                data: {
                                    status: "Done",
                                    score: extractedScore,
                                    feedback: extractedFeedback
                                }
                            });
                            console.log(`✅ Analytics complete for session ${interviewId}. Committed to Database.`);
                        } catch (evalErr) {
                            console.error("Critical error during async analytics completion evaluation loop:", evalErr);
                            await prisma.interview.update({
                                where: { id: interviewId },
                                data: { status: "Done", score: 0, feedback: "A system calculation breakdown occurred during evaluation processing." }
                            });
                        }
                    })();
                }

                // Return current processing state to user client view
                return new Response(JSON.stringify({
                    transcript: formattedTranscript,
                    score: 0,
                    feedback: "",
                    status: "InProgress"
                }), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });

            } catch (err) {
                console.error("Failed to query results endpoint:", err);
                return new Response("Internal Server Error", { status: 500, headers: corsHeaders });
            }
        }

        if (url.pathname === "/api/v1/pre-interview" && req.method === "POST") {
            try {
                const body = await req.json();
                const parsed = PreInterviewBody.safeParse(body);

                if (!parsed.success) {
                    return new Response(JSON.stringify({ message: "Incorrect body parameters" }), {
                        status: 411,
                        headers: { ...corsHeaders, "Content-Type": "application/json" },
                    });
                }

                const { data } = parsed;
                const githubUrl = data.github.endsWith("/") ? data.github.slice(0, -1) : data.github;
                const githubUsername = githubUrl.split("/").pop();

                console.log(`Scraping profile details for: ${githubUsername}...`);
                const filteredUserRepos = await scrapeGithub(githubUsername as string);

                const interview = await prisma.interview.create({
                    data: {
                        githubMetadata: JSON.stringify(filteredUserRepos),
                        status: "Pre",
                    },
                });

                return new Response(JSON.stringify({ id: interview.id }), {
                    status: 200,
                    headers: { ...corsHeaders, "Content-Type": "application/json" },
                });
            } catch (error) {
                console.error("Pre-interview registration failed:", error);
                return new Response("Internal Server Error", { status: 500, headers: corsHeaders });
            }
        }

        if (url.pathname.startsWith("/api/v1/interview/")) {
            const interviewId = url.pathname.split("/").pop();

            if (!interviewId) {
                return new Response("Missing Interview Session Token", { status: 400 });
            }

            const upgraded = server.upgrade(req, {
                data: { interviewId },
            });

            if (upgraded) return undefined;
            return new Response("WebSocket handshake failed", { status: 500 });
        }

        return new Response("Resource Not Found", { status: 404, headers: corsHeaders });
    },

    websocket: {
        async open(ws) {
            try {
                const { interviewId } = ws.data;
                console.log(`📡 Socket gateway established for connection: ${interviewId}`);

                const session = handleInterviewSocket(interviewId);
                activeSessions.set(interviewId, session);

                await session.onOpen(ws);
            } catch (err) {
                console.error("❌ CRITICAL ERROR DURING SOCKET OPEN ACTION:", err);
            }
        },

        async message(ws, message) {
            try {
                const { interviewId } = ws.data;
                const session = activeSessions.get(interviewId);

                if (session) {
                    await session.onMessage(ws, message);
                }
            } catch (err) {
                console.error("❌ CRITICAL ERROR DURING SOCKET MESSAGE RECEIVE:", err);
            }
        },

        async close(ws) {
            const { interviewId } = ws.data;
            const session = activeSessions.get(interviewId);

            if (session) {
                await session.onClose(ws);
                activeSessions.delete(interviewId);
            }
            console.log(`🔌 Socket gateway disconnected for session: ${interviewId}`);
        },
    },
});

console.log(`🚀 Unified Bun Server operating on HTTP/WS port: ${PORT}`);