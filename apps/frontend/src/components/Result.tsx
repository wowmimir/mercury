import { BACKEND_URL } from "@/lib/config";
import axios from "axios";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Bot, ChevronLeft, Loader2, Award, FileText, User } from "lucide-react";
import { Button } from "./ui/button";
import { cn } from "@/lib/utils";

interface ResultData {
    transcript: { type: "Assistant" | "User"; content: string; createdAt: string }[];
    score: number;
    feedback: string;
    status: "Done" | "InProgress" | "Pre";
}

export function Result() {
    const { interviewId } = useParams();
    const navigate = useNavigate();
    const [result, setResult] = useState<ResultData>({
        score: 0,
        feedback: "",
        transcript: [],
        status: "Pre",
    });

    useEffect(() => {
        const fetchResult = () =>
            axios.get(`${BACKEND_URL}/api/v1/result/${interviewId}`).then((response) => {
                setResult(response.data);
                return response.data.status as ResultData["status"];
            });

        fetchResult();
        const intervalId = setInterval(async () => {
            const s = await fetchResult();
            if (s === "Done") clearInterval(intervalId);
        }, 4000); // Polling frequency balanced nicely

        return () => clearInterval(intervalId);
    }, [interviewId]);

    const ready = result.status === "Done";

    // Dynamic color coding calculation depending on performance output tier
    const getScoreColor = (score: number) => {
        if (score >= 8) return "text-emerald-500 stroke-emerald-500 bg-emerald-500/10 border-emerald-500/20";
        if (score >= 5) return "text-amber-500 stroke-amber-500 bg-amber-500/10 border-amber-500/20";
        return "text-rose-500 stroke-rose-500 bg-rose-500/10 border-rose-500/20";
    };

    return (
        <main className="mx-auto min-h-screen w-full max-w-4xl px-4 py-10 sm:px-6 md:py-16 select-none animate-fadeIn">
            {/* Header section with back navigation controls */}
            <header className="mb-10 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b border-border/40 pb-6">
                <div>
                    <Button 
                        variant="ghost" 
                        size="sm" 
                        onClick={() => navigate("/")}
                        className="-ml-2 gap-1.5 text-muted-foreground hover:text-foreground mb-2"
                    >
                        <ChevronLeft className="size-4" />
                        Back to Dashboard
                    </Button>
                    <h1 className="text-3xl font-bold tracking-tight">Technical Diagnostics</h1>
                    <p className="mt-1.5 text-sm text-muted-foreground">
                        Performance analytics, candidate score breakdowns, and recorded speech conversation transcript.
                    </p>
                </div>
                <Button 
                    onClick={() => navigate("/")}
                    className="rounded-full bg-violet-600 hover:bg-violet-500 text-white font-medium px-5 shadow-md self-start sm:self-center"
                >
                    Start New Interview Session
                </Button>
            </header>

            {!ready ? (
                /* Polling / Analytics compilation loading state block */
                <div className="flex flex-col items-center justify-center gap-5 rounded-2xl border border-border bg-card/40 backdrop-blur-sm py-32 text-center shadow-sm">
                    <div className="relative flex items-center justify-center size-14">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-violet-400/20 opacity-75" />
                        <Loader2 className="size-8 animate-spin text-violet-500 relative" />
                    </div>
                    <div className="space-y-1.5">
                        <p className="text-base font-semibold text-foreground">Processing Evaluation Profiles...</p>
                        <p className="text-sm text-muted-foreground max-w-sm px-4">
                            Ministral is reading your chat context records to calculate score assignments and performance feedback.
                        </p>
                    </div>
                </div>
            ) : (
                /* Main Diagnostic Display Container Stage */
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
                    
                    {/* Left Column: Summary Metrics Card Block (Spans 5 Columns) */}
                    <div className="lg:col-span-5 flex flex-col gap-6 sticky top-6">
                        <section className={cn("rounded-2xl border p-6 backdrop-blur shadow-sm transition-all duration-300", getScoreColor(result.score).split(" ")[3])}>
                            <div className="flex flex-col items-center text-center py-4">
                                <div className="relative size-32 flex items-center justify-center">
                                    {/* High-accuracy SVG Circular Progress Track Indicator */}
                                    <svg className="absolute transform -rotate-90 size-full" viewBox="0 0 100 100">
                                        <circle cx="50" cy="50" r="42" stroke="currentColor" strokeWidth="6" fill="transparent" className="opacity-10 text-muted-foreground" />
                                        <circle 
                                            cx="50" 
                                            cy="50" 
                                            r="42" 
                                            stroke="currentColor" 
                                            strokeWidth="6" 
                                            fill="transparent" 
                                            strokeDasharray={263.8}
                                            strokeDashoffset={263.8 - (263.8 * result.score) / 10}
                                            className={cn("transition-all duration-1000 ease-out", getScoreColor(result.score).split(" ")[1])}
                                        />
                                    </svg>
                                    <div className="flex flex-baseline items-baseline justify-center gap-0.5">
                                        <span className="text-4xl font-extrabold tracking-tight text-foreground">{result.score}</span>
                                        <span className="text-sm font-medium text-muted-foreground">/10</span>
                                    </div>
                                </div>
                                <div className="mt-4 flex items-center gap-1.5 text-sm font-semibold tracking-wide uppercase">
                                    <Award className={cn("size-4", getScoreColor(result.score).split(" ")[0])} />
                                    Evaluation Matrix Rating
                                </div>
                            </div>
                        </section>

                        <section className="rounded-2xl border border-border bg-card p-6 shadow-sm">
                            <h2 className="flex items-center gap-2 text-sm font-bold text-foreground uppercase tracking-wider mb-4 border-b pb-2">
                                <FileText className="size-4 text-violet-500" />
                                Comprehensive Breakdown
                            </h2>
                            <p className="text-sm leading-relaxed text-muted-foreground whitespace-pre-wrap">
                                {result.feedback}
                            </p>
                        </section>
                    </div>

                    {/* Right Column: Historical Audio Transcript Stream Block (Spans 7 Columns) */}
                    <section className="lg:col-span-7">
                        <h2 className="mb-4 text-xs font-bold uppercase tracking-wider text-muted-foreground px-1">
                            Recorded Dialog Log ({result.transcript.length} exchanges)
                        </h2>
                        <div className="flex flex-col gap-4 max-h-[70vh] overflow-y-auto pr-2 custom-scrollbar">
                            {result.transcript.length === 0 ? (
                                <p className="text-sm text-muted-foreground italic py-6 text-center border border-dashed rounded-xl">
                                    No recorded speech logs identified for evaluation tracking.
                                </p>
                            ) : (
                                result.transcript.map((m, i) => {
                                    const isAi = m.type === "Assistant";
                                    return (
                                        <div
                                            key={i}
                                            className={cn(
                                                "flex gap-3 items-start",
                                                isAi ? "justify-start" : "flex-row-reverse",
                                            )}
                                        >
                                            <div
                                                className={cn(
                                                    "grid size-8 shrink-0 place-items-center rounded-full text-white shadow-sm",
                                                    isAi
                                                        ? "bg-gradient-to-br from-violet-500 to-indigo-600"
                                                        : "bg-gradient-to-br from-emerald-400 to-teal-600",
                                                )}
                                            >
                                                {isAi ? <Bot className="size-4" /> : <User className="size-4" />}
                                            </div>
                                            <div
                                                className={cn(
                                                    "max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed shadow-sm transition-all",
                                                    isAi
                                                        ? "rounded-tl-none bg-card text-foreground border border-border/60"
                                                        : "rounded-tr-none bg-violet-600 text-white font-medium",
                                                )}
                                            >
                                                <p>{m.content}</p>
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </section>
                </div>
            )}
        </main>
    );
}