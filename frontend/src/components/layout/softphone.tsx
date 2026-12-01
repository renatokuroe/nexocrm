"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, PhoneOff, Phone } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

type AgentPhase = "offline" | "ready" | "in_call" | "acw" | "break" | "other";

interface SoftphoneInfo {
    enabled: boolean;
    url?: string;
    extension?: string;
    reason?: string;
}

interface AgentState {
    enabled: boolean;
    extension?: string;
    phase?: AgentPhase;
    pendingCall?: { id: string; clientName: string; phone: string } | null;
}

interface Qualification {
    id: number;
    name: string;
    color: string | null;
}

const phaseMeta: Record<AgentPhase, { label: string; className: string }> = {
    offline: { label: "Fora da campanha (entra ao ligar)", className: "bg-slate-100 text-slate-600" },
    ready: { label: "Pronto para ligar", className: "bg-emerald-100 text-emerald-700" },
    in_call: { label: "Em ligação", className: "bg-sky-100 text-sky-700" },
    acw: { label: "Qualifique a ligação", className: "bg-amber-100 text-amber-700" },
    break: { label: "Em pausa", className: "bg-slate-100 text-slate-600" },
    other: { label: "Ocupado", className: "bg-slate-100 text-slate-600" },
};

export const AGENT_STATE_KEY = ["agent-state"];

/**
 * 3C Plus browser softphone embedded in every page (the voice of "Ligar" goes through it), plus the agent state:
 * hang up during a call and qualify it afterwards. The iframe must stay mounted to keep the extension registered,
 * so collapsing only shrinks it.
 */
export function Softphone() {
    const queryClient = useQueryClient();
    const [expanded, setExpanded] = useState(true);
    const [qualificationId, setQualificationId] = useState<number | null>(null);
    const [note, setNote] = useState("");

    const softphoneQuery = useQuery({
        queryKey: ["softphone"],
        queryFn: async () => (await api.get("/calls/softphone")).data.data as SoftphoneInfo,
        staleTime: Infinity,
        retry: false,
    });
    const enabled = Boolean(softphoneQuery.data?.enabled && softphoneQuery.data.url);

    const stateQuery = useQuery({
        queryKey: AGENT_STATE_KEY,
        queryFn: async () => (await api.get("/calls/agent-state")).data.data as AgentState,
        enabled,
        refetchInterval: 3000,
        refetchIntervalInBackground: true,
    });
    const phase: AgentPhase = stateQuery.data?.phase ?? "offline";
    const pendingCall = stateQuery.data?.pendingCall ?? null;
    const needsQualification = phase === "acw" && Boolean(pendingCall);

    const qualificationsQuery = useQuery({
        queryKey: ["call-qualifications"],
        queryFn: async () => (await api.get("/calls/qualifications")).data.data as Qualification[],
        enabled: needsQualification,
        staleTime: 10 * 60 * 1000,
    });

    // Open the panel when a call needs attention
    useEffect(() => {
        if (needsQualification || phase === "in_call") setExpanded(true);
    }, [needsQualification, phase]);

    useEffect(() => {
        setQualificationId(null);
        setNote("");
    }, [pendingCall?.id]);

    const hangup = useMutation({
        mutationFn: async () => api.post("/calls/hangup"),
        onSettled: () => queryClient.invalidateQueries({ queryKey: AGENT_STATE_KEY }),
        onError: (error: any) => window.alert(error?.response?.data?.message || "Não foi possível desligar."),
    });

    const qualify = useMutation({
        mutationFn: async () => api.post("/calls/qualify", { callId: pendingCall?.id, qualificationId, note }),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: AGENT_STATE_KEY });
            queryClient.invalidateQueries({ queryKey: ["calls"] });
            queryClient.invalidateQueries({ queryKey: ["pipeline-board"] });
        },
        onError: (error: any) => window.alert(error?.response?.data?.message || "Não foi possível qualificar a ligação."),
    });

    if (!enabled) return null;
    const meta = phaseMeta[phase];

    return (
        <div className="fixed bottom-4 right-4 z-40 w-[320px] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
            <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2.5 text-left"
                onClick={() => setExpanded((prev) => !prev)}
                aria-expanded={expanded}
            >
                <Phone className="h-4 w-4 text-sky-600" />
                <span className="text-sm font-bold text-slate-800">Telefone {softphoneQuery.data?.extension}</span>
                <span className={cn("ml-auto rounded-full px-2 py-0.5 text-xs font-bold", meta.className)}>{meta.label}</span>
                {expanded ? <ChevronDown className="h-4 w-4 text-slate-400" /> : <ChevronUp className="h-4 w-4 text-slate-400" />}
            </button>

            {phase === "in_call" ? (
                <div className="flex items-center gap-2 border-t border-slate-100 px-3 py-2">
                    <p className="flex-1 truncate text-sm text-slate-600">{pendingCall ? pendingCall.clientName : "Ligação em andamento"}</p>
                    <button
                        type="button"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-rose-700 disabled:opacity-50"
                        disabled={hangup.isPending || !pendingCall}
                        onClick={() => hangup.mutate()}
                    >
                        <PhoneOff className="h-3.5 w-3.5" />
                        Desligar
                    </button>
                </div>
            ) : null}

            {needsQualification && pendingCall ? (
                <div className="space-y-2 border-t border-slate-100 px-3 py-3">
                    <p className="text-sm font-semibold text-slate-700">Como foi a ligação com {pendingCall.clientName}?</p>
                    {qualificationsQuery.isLoading ? <p className="text-xs text-slate-500">Carregando qualificações...</p> : null}
                    <div className="flex max-h-[180px] flex-col gap-1 overflow-auto">
                        {(qualificationsQuery.data ?? []).map((item) => (
                            <button
                                key={item.id}
                                type="button"
                                className={cn(
                                    "flex items-center gap-2 rounded-lg border px-2 py-1.5 text-left text-sm transition hover:bg-slate-50",
                                    qualificationId === item.id ? "border-sky-400 bg-sky-50" : "border-slate-200"
                                )}
                                onClick={() => setQualificationId(item.id)}
                            >
                                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: item.color || "#94a3b8" }} />
                                {item.name}
                            </button>
                        ))}
                    </div>
                    <textarea
                        className="w-full rounded-lg border border-slate-200 p-2 text-sm outline-none focus:border-sky-400"
                        rows={2}
                        placeholder="Observação (opcional)"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                    />
                    <button
                        type="button"
                        className="w-full rounded-lg bg-sky-600 py-2 text-sm font-bold text-white transition hover:bg-sky-700 disabled:opacity-50"
                        disabled={!qualificationId || qualify.isPending}
                        onClick={() => qualify.mutate()}
                    >
                        {qualify.isPending ? "Enviando..." : "Qualificar"}
                    </button>
                </div>
            ) : null}

            {/* Kept mounted while collapsed: unmounting would unregister the extension */}
            <iframe
                title="Telefone 3C Plus"
                src={softphoneQuery.data?.url}
                allow="microphone; autoplay"
                className={cn("w-full border-t border-slate-100 transition-[height]", expanded ? "h-[300px]" : "h-0")}
            />
        </div>
    );
}
