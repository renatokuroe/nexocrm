// Thin HTTP client for the 3C Plus dialer API (https://app.3c.plus/api/v1)

import { config } from "../../config/app.config";
import { AppError, BadRequestError } from "../../utils/errors";

// Subset of a 3C Plus call record (GET /calls), checked against real responses on 2026-12-01
export interface ThreecplusCall {
    id: string;
    number: string; // e.g. "5562986015622"
    agent: string | null;
    agent_id: number | null;
    campaign: string | null;
    mode: string; // "dialer", "manual"...
    has_agent: boolean;
    status_id: number; // 7 Finalizada, 8 Falha, 6 Abandonada, 9/15 Caixa postal
    readable_status_text: string | null;
    sip_cause: string | null;
    speaking_time: string | null; // "HH:MM:SS"
    speaking_with_agent_time: string | null;
    qualification: string | null; // "-" when not qualified
    qualification_id: number | null;
    recorded: boolean;
    recording: string | null; // download needs the token as a Bearer header
    call_date_rfc3339: string;
}

export function isThreecplusEnabled() {
    return Boolean(config.threecplus.token);
}

function buildUrl(path: string, params: Record<string, string | number> = {}) {
    const url = new URL(`${config.threecplus.apiUrl}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    url.searchParams.set("api_token", config.threecplus.token);
    return url;
}

function errorDetail(text: string) {
    try {
        const body = JSON.parse(text);
        const firstError = body?.errors ? Object.values(body.errors).flat()[0] : null;
        return String(firstError || body?.detail || body?.message || "").slice(0, 200);
    } catch {
        return "";
    }
}

async function request<T>(method: string, path: string, options: { params?: Record<string, string | number>; body?: unknown } = {}): Promise<T> {
    if (!isThreecplusEnabled()) {
        throw new AppError("Integração com a 3C Plus não configurada no servidor.", 503);
    }

    let response: Response;
    try {
        response = await fetch(buildUrl(path, options.params), {
            method,
            headers: { Accept: "application/json", "Content-Type": "application/json" },
            body: options.body === undefined ? undefined : JSON.stringify(options.body),
            signal: AbortSignal.timeout(20000),
        });
    } catch {
        throw new AppError("Não foi possível falar com a 3C Plus. Tente novamente.", 502);
    }

    const text = await response.text();
    if (!response.ok) {
        console.error(`3C Plus ${method} ${path} failed (${response.status}):`, text.slice(0, 500));
        const detail = errorDetail(text);
        // 422 means the request was understood but refused (e.g. the agent is not idle)
        if (response.status === 422) throw new BadRequestError(`A 3C Plus recusou a ligação: ${detail || "verifique o ramal e o telefone"}.`);
        // Never forward 3C Plus's 401: the frontend logs the user out on any 401
        throw new AppError(`A 3C Plus respondeu com erro ${response.status}${detail ? `: ${detail}` : ""}.`, 502);
    }

    return (text ? JSON.parse(text) : {}) as T;
}

/** GET with the manager token (used by threecplus.agent.ts for campaign data). */
export function threecplusManagerGet<T>(path: string, params?: Record<string, string | number>) {
    return request<T>("GET", path, { params });
}

/**
 * Click-to-call: 3C Plus dials the phone for the agent with this extension.
 * The agent must be logged in to a campaign in 3C Plus and idle, otherwise 3C Plus answers 422.
 * Returns the 3C Plus call id (the one hangup and qualify use). With `agentChecked`, the caller already
 * made sure the agent is ready (threecplus.agent.ts ensureAgentReady).
 */
export async function startThreecplusCall(params: { extension: string; phone: string; agentChecked?: boolean }): Promise<string | null> {
    const extension = Number(params.extension.replace(/\D/g, ""));
    const phone = Number(params.phone.replace(/\D/g, ""));
    if (!extension) throw new BadRequestError("O ramal cadastrado no seu usuário não é um número válido.");

    // 3C Plus only answers "A ligação falhou. Verifique se o agente está logado corretamente",
    // so check the agent first to tell the user what is actually wrong.
    const online = params.agentChecked ? null : await listThreecplusOnlineAgents(0).catch(() => null);
    if (online && !online.some((agent) => agent.extension_number === extension)) {
        const others = online.map((agent) => agent.name).filter(Boolean);
        throw new BadRequestError(
            `Seu ramal ${extension} não está logado na 3C Plus. Entre numa campanha que aceite ligação manual e tente de novo.` +
            (others.length ? ` Agora está logado: ${others.join(", ")} (o plano da 3C Plus permite só 1 agente logado por vez).` : "")
        );
    }

    let result: unknown;
    try {
        result = await request<unknown>("POST", "/click2call", { body: { extension, phone } });
    } catch (error) {
        if (online && error instanceof AppError && error.statusCode === 400) {
            throw new BadRequestError(`A 3C Plus recusou a ligação: seu ramal ${extension} está logado, mas precisa estar livre (fora de ligação, pausa ou pós-atendimento) numa campanha que aceite ligação manual.`);
        }
        throw error;
    }
    // Response seen on 2026-12-01: { call: { id, number, sid }, agent: { name, telephony_id } }
    console.log("3C Plus click2call response:", JSON.stringify(result).slice(0, 500));
    const callId = (result as { call?: { id?: unknown } })?.call?.id;
    return typeof callId === "string" ? callId : null;
}

/** Calls whose date falls between start and end ("Y-m-d H:i:s", company time zone, at most 31 days apart). */
export async function listThreecplusCalls(startDate: string, endDate: string): Promise<ThreecplusCall[]> {
    const calls: ThreecplusCall[] = [];
    for (let page = 1; page <= 50; page++) {
        const result = await request<{ data?: ThreecplusCall[]; meta?: { pagination?: { total_pages?: number } } }>("GET", "/calls", {
            params: { start_date: startDate, end_date: endDate, per_page: 100, page, with_mailing: 0 },
        });
        calls.push(...(result.data ?? []));
        if (page >= (result.meta?.pagination?.total_pages ?? 1)) break;
    }
    return calls;
}

export interface ThreecplusOnlineAgent {
    id: number;
    name: string;
    extension_number: number;
    status: number;
    logged_campaign: number | null;
}

let onlineCache: { at: number; agents: ThreecplusOnlineAgent[] } | null = null;

/** Agents currently logged in to a campaign; cached for `maxAgeMs` (the softphone polls this every few seconds). */
export async function listThreecplusOnlineAgents(maxAgeMs = 2000): Promise<ThreecplusOnlineAgent[]> {
    if (onlineCache && Date.now() - onlineCache.at < maxAgeMs) return onlineCache.agents;
    const result = await request<{ data?: ThreecplusOnlineAgent[] }>("GET", "/agents/online");
    onlineCache = { at: Date.now(), agents: result.data ?? [] };
    return onlineCache.agents;
}

/** Map of 3C Plus agent id → extension number. */
export async function listThreecplusAgentExtensions(): Promise<Map<number, string>> {
    const result = await request<{ data?: { id: number; extension: number | null }[] }>("GET", "/agents/status");
    const map = new Map<number, string>();
    for (const agent of result.data ?? []) {
        if (agent.extension) map.set(agent.id, String(agent.extension));
    }
    return map;
}

/**
 * Downloads a recording; the URL comes from a call record.
 * Unlike the rest of the API, recordings reject ?api_token= (401) and need the token as a Bearer header.
 */
export async function fetchThreecplusRecording(recordingUrl: string): Promise<Response> {
    const url = new URL(recordingUrl);
    if (!config.threecplus.apiUrl.startsWith(url.origin)) throw new BadRequestError("Gravação inválida.");

    let response: Response;
    try {
        response = await fetch(url, {
            headers: { Authorization: `Bearer ${config.threecplus.token}` },
            signal: AbortSignal.timeout(60000),
        });
    } catch {
        throw new AppError("Não foi possível baixar a gravação da 3C Plus.", 502);
    }
    if (!response.ok || !response.body) {
        console.error(`3C Plus recording download failed (${response.status})`);
        throw new AppError("A 3C Plus não entregou a gravação.", 502);
    }
    return response;
}
