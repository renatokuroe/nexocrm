"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { api } from "@/lib/api";

type CallStatus = "DIALING" | "ANSWERED" | "NOT_ANSWERED" | "BUSY" | "FAILED";

interface CallRecord {
    id: string;
    provider: "API4COM" | "THREECPLUS";
    phone: string;
    status: CallStatus;
    duration: number | null;
    recordUrl: string | null;
    agentName: string | null;
    campaign: string | null;
    mode: string | null;
    qualification: string | null;
    createdAt: string;
    user: { id: string; name: string };
}

const statusMeta: Record<CallStatus, { label: string; className: string }> = {
    DIALING: { label: "Em andamento", className: "bg-sky-100 text-sky-700" },
    ANSWERED: { label: "Atendida", className: "bg-emerald-100 text-emerald-700" },
    NOT_ANSWERED: { label: "Não atendida", className: "bg-amber-100 text-amber-700" },
    BUSY: { label: "Ocupado", className: "bg-amber-100 text-amber-700" },
    FAILED: { label: "Falhou", className: "bg-rose-100 text-rose-700" },
};

function formatDuration(seconds: number | null) {
    if (!seconds) return "0:00";
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

// 3C Plus recordings need the server token, so they are downloaded through the API on demand.
function ThreecplusRecording({ callId }: { callId: string }) {
    const [src, setSrc] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(false);

    useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);

    if (src) return <audio className="mt-2 w-full" controls autoPlay src={src} />;

    return (
        <button
            type="button"
            className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
            disabled={loading}
            onClick={async () => {
                setLoading(true);
                setError(false);
                try {
                    const response = await api.get(`/calls/${callId}/recording`, { responseType: "blob" });
                    setSrc(URL.createObjectURL(response.data));
                } catch {
                    setError(true);
                } finally {
                    setLoading(false);
                }
            }}
        >
            <Play className="h-3.5 w-3.5" />
            {loading ? "Carregando gravação..." : error ? "Falhou, tentar de novo" : "Ouvir gravação"}
        </button>
    );
}

// Calls with a client (click-to-call and 3C Plus dialer campaigns), newest first, with the recording when available.
export function CallHistory({ clientId }: { clientId: string }) {
    const callsQuery = useQuery({
        queryKey: ["calls", clientId],
        queryFn: async () => {
            const response = await api.get("/calls", { params: { clientId } });
            return (response.data?.data ?? []) as CallRecord[];
        },
        // Keep polling while a call is still waiting for its result (3C Plus sync runs every few minutes)
        refetchInterval: (query) =>
            (query.state.data ?? []).some((call) => call.status === "DIALING") ? 15000 : false,
    });

    const calls = callsQuery.data ?? [];

    return (
        <div>
            <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-400">Ligações</p>
            {callsQuery.isLoading ? (
                <p className="text-sm text-slate-500">Carregando...</p>
            ) : calls.length === 0 ? (
                <p className="text-sm text-slate-500">Nenhuma ligação registrada.</p>
            ) : (
                <div className="space-y-2">
                    {calls.map((call) => {
                        const meta = statusMeta[call.status] ?? statusMeta.FAILED;
                        const details = [call.mode === "dialer" ? "Discador" : null, call.campaign].filter(Boolean).join(" · ");
                        return (
                            <div key={call.id} className="rounded-xl border border-slate-200 p-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <p className="font-semibold text-slate-800">
                                        {new Date(call.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}
                                        <span className="font-normal text-slate-500"> · {call.agentName || call.user.name}</span>
                                    </p>
                                    <div className="flex items-center gap-2">
                                        <span className="text-xs font-semibold text-slate-500">{formatDuration(call.duration)}</span>
                                        <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${meta.className}`}>{meta.label}</span>
                                    </div>
                                </div>
                                {details || call.qualification ? (
                                    <p className="mt-1 text-xs text-slate-500">
                                        {details}
                                        {call.qualification ? (
                                            <span className="ml-1 rounded-full bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">{call.qualification}</span>
                                        ) : null}
                                    </p>
                                ) : null}
                                {call.recordUrl ? (
                                    call.provider === "THREECPLUS" ? (
                                        <ThreecplusRecording callId={call.id} />
                                    ) : (
                                        <audio className="mt-2 w-full" controls preload="none" src={call.recordUrl} />
                                    )
                                ) : null}
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
