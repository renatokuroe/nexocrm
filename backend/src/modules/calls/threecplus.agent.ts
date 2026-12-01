// 3C Plus actions on behalf of an agent (login, hangup, qualify, logout) and the agent state the CRM shows.
// Uses a service token with role "Agente" plus the X-Agent-Id header (personal tokens were discontinued on 2026-11-01).
// Agent status codes come from the 3C Plus web app (AgentStatus enum), checked on 2026-12-01.

import { config } from "../../config/app.config";
import { AppError, BadRequestError } from "../../utils/errors";
import { isThreecplusEnabled, listThreecplusAgentExtensions, listThreecplusOnlineAgents, threecplusManagerGet } from "./threecplus.client";

export const AgentStatus = {
    OFFLINE: 0,
    IDLE: 1,
    ON_CALL: 2,
    ACW: 3,
    ON_MANUAL_CALL: 4, // in manual mode, ready to dial
    ON_MANUAL_CALL_CONNECTED: 5,
    ON_WORK_BREAK: 6,
    ON_CONSULT: 7,
    ONLINE: 10,
    ON_MANUAL_CALL_ACW: 21,
    MANUAL_CALL_CONNECTED: 22,
} as const;

export type AgentPhase = "offline" | "ready" | "in_call" | "acw" | "break" | "other";

export function agentPhase(status: number | null | undefined): AgentPhase {
    switch (status) {
        case undefined:
        case null:
        case AgentStatus.OFFLINE:
            return "offline";
        case AgentStatus.IDLE:
        case AgentStatus.ON_MANUAL_CALL:
        case AgentStatus.ONLINE:
            return "ready";
        case AgentStatus.ON_CALL:
        case AgentStatus.ON_MANUAL_CALL_CONNECTED:
        case AgentStatus.MANUAL_CALL_CONNECTED:
        case AgentStatus.ON_CONSULT:
            return "in_call";
        case AgentStatus.ACW:
        case AgentStatus.ON_MANUAL_CALL_ACW:
            return "acw";
        case AgentStatus.ON_WORK_BREAK:
            return "break";
        default:
            return "other";
    }
}

/** Embedded softphone and automatic login need the agent token, the subdomain and a manual campaign. */
export function isAgentAutomationEnabled() {
    return isThreecplusEnabled() && Boolean(config.threecplus.agentToken && config.threecplus.domain && config.threecplus.manualCampaignId);
}

function agentApiBase() {
    return `https://${config.threecplus.domain}.3c.plus/api/v1`;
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

async function agentRequest<T>(agentId: number, method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
        response = await fetch(`${agentApiBase()}${path}`, {
            method,
            headers: {
                Authorization: `Bearer ${config.threecplus.agentToken}`,
                "X-Agent-Id": String(agentId),
                Accept: "application/json",
                "Content-Type": "application/json",
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(20000),
        });
    } catch {
        throw new AppError("Não foi possível falar com a 3C Plus. Tente novamente.", 502);
    }
    const text = await response.text();
    if (!response.ok) {
        console.error(`3C Plus agent ${agentId} ${method} ${path} failed (${response.status}):`, text.slice(0, 500));
        const detail = errorDetail(text);
        if (response.status === 422 || response.status === 400) throw new BadRequestError(detail || "A 3C Plus recusou o pedido.");
        if (response.status === 404) throw new AppError(detail || "Não encontrado na 3C Plus.", 404);
        // Never forward 3C Plus's 401: the frontend logs the user out on any 401
        throw new AppError(`A 3C Plus respondeu com erro ${response.status}${detail ? `: ${detail}` : ""}.`, 502);
    }
    return (text ? JSON.parse(text) : {}) as T;
}

// ── Agent lookup ─────────────────────────────────────────────────────────

let extensionCache: { at: number; byExtension: Map<string, number> } | null = null;

/** 3C Plus agent id of an extension (cached for 5 minutes). */
export async function agentIdForExtension(extension: string): Promise<number | null> {
    if (!extensionCache || Date.now() - extensionCache.at > 5 * 60 * 1000) {
        const byAgent = await listThreecplusAgentExtensions();
        extensionCache = { at: Date.now(), byExtension: new Map([...byAgent].map(([agentId, ext]) => [ext, agentId])) };
    }
    return extensionCache.byExtension.get(extension.replace(/\D/g, "")) ?? null;
}

export async function onlineAgent(agentId: number, maxAgeMs = 2000) {
    return (await listThreecplusOnlineAgents(maxAgeMs)).find((agent) => agent.id === agentId) ?? null;
}

/** URL of the 3C Plus browser softphone for this agent (it reads api_token and X-Agent-Id from the query). */
export function softphoneUrl(agentId: number) {
    const query = new URLSearchParams({ api_token: config.threecplus.agentToken, "X-Agent-Id": String(agentId) });
    return `https://${config.threecplus.domain}.3c.plus/extension?${query}`;
}

// ── Login, logout, hangup, qualify ───────────────────────────────────────

// When the CRM logged each agent in; used to log idle agents out (in-memory: lost on restart, which only delays it)
export const crmLoginAt = new Map<number, number>();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Makes sure the agent can take a manual call: logs them into the CRM campaign in manual mode when offline
 * (needs the embedded softphone registered, otherwise 3C Plus silently drops the login) and refuses when busy.
 */
export async function ensureAgentReady(agentId: number, extension: string) {
    let agent = await onlineAgent(agentId, 0);

    if (!agent) {
        try {
            await agentRequest(agentId, "POST", "/agent/login", { campaign: config.threecplus.manualCampaignId, mode: "manual" });
        } catch (error) {
            if (error instanceof BadRequestError && /limite/i.test(error.message)) {
                const others = (await listThreecplusOnlineAgents(0)).map((item) => item.name).filter(Boolean);
                throw new BadRequestError(
                    `A 3C Plus só permite 1 agente logado por vez${others.length ? ` e agora está logado: ${others.join(", ")}` : ""}. Peça para sair da campanha e tente de novo.`
                );
            }
            throw error;
        }
        crmLoginAt.set(agentId, Date.now());
        // Login is asynchronous: 3C Plus first calls the softphone, then the agent shows up as online
        for (let attempt = 0; attempt < 12 && !agent; attempt++) {
            await sleep(1000);
            agent = await onlineAgent(agentId, 0);
        }
        if (!agent) {
            throw new BadRequestError(
                `Não consegui conectar seu ramal ${extension} na 3C Plus. Confira se o telefone do CRM (canto inferior direito) mostra "Ramal registrado" e se o microfone está liberado no navegador.`
            );
        }
    }

    switch (agentPhase(agent.status)) {
        case "ready":
            return agent;
        case "in_call":
            throw new BadRequestError("Você já está em uma ligação. Desligue no telefone do CRM antes de ligar de novo.");
        case "acw":
            throw new BadRequestError("Qualifique a ligação anterior no telefone do CRM antes de ligar de novo.");
        case "break":
            throw new BadRequestError("Seu ramal está em pausa na 3C Plus. Saia da pausa e tente de novo.");
        default:
            throw new BadRequestError("Seu ramal não está livre na 3C Plus agora. Tente de novo em alguns segundos.");
    }
}

export async function agentLogout(agentId: number) {
    await agentRequest(agentId, "POST", "/agent/logout");
    crmLoginAt.delete(agentId);
}

export async function agentHangup(agentId: number, callId: string) {
    await agentRequest(agentId, "POST", `/agent/call/${encodeURIComponent(callId)}/hangup`);
}

export async function agentQualifyManualCall(agentId: number, callId: string, qualificationId: number, note: string) {
    await agentRequest(agentId, "POST", `/agent/manual_call/${encodeURIComponent(callId)}/qualify`, {
        qualification_id: qualificationId,
        qualification_note: note,
    });
}

// ── Qualifications of the CRM campaign ───────────────────────────────────

export interface ThreecplusQualification {
    id: number;
    name: string;
    color: string | null;
}

let qualificationCache: { at: number; list: ThreecplusQualification[] } | null = null;

/** Qualifications of the campaign the CRM uses (its dialer qualification list), cached for 10 minutes. */
export async function campaignQualifications(): Promise<ThreecplusQualification[]> {
    if (qualificationCache && Date.now() - qualificationCache.at < 10 * 60 * 1000) return qualificationCache.list;
    const campaign = await threecplusManagerGet<{ data?: { dialer_settings?: { qualification_list_id?: number } } }>(
        `/campaigns/${config.threecplus.manualCampaignId}`
    );
    const listId = campaign.data?.dialer_settings?.qualification_list_id;
    if (!listId) return [];
    const result = await threecplusManagerGet<{ data?: { id: number; name: string; color?: string | null }[] }>(
        `/qualification_lists/${listId}/qualifications`
    );
    const list = (result.data ?? []).map((item) => ({ id: item.id, name: item.name, color: item.color ?? null }));
    qualificationCache = { at: Date.now(), list };
    return list;
}
