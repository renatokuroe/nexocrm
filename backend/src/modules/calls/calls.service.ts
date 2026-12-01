import { AppError, BadRequestError, NotFoundError } from "../../utils/errors";
import { startApi4comCall } from "./api4com.client";
import { fetchThreecplusRecording, isThreecplusEnabled, startThreecplusCall } from "./threecplus.client";
import { CallsRepository, type CallStatus } from "./calls.repository";
import { toE164BrazilPhone } from "./phone";

export { toE164BrazilPhone };
import { callStartStageRule } from "./call-qualification-rules";
import {
    agentHangup,
    agentIdForExtension,
    agentLogout,
    agentPhase,
    agentQualifyManualCall,
    campaignQualifications,
    ensureAgentReady,
    isAgentAutomationEnabled,
    onlineAgent,
    softphoneUrl,
} from "./threecplus.agent";
import { applyQualification } from "./threecplus.sync";

// Subset of the API4Com "channel-hangup" webhook we rely on
export interface Api4comHangupEvent {
    eventType?: string;
    id?: string;
    answeredAt?: string | null;
    duration?: number | string | null;
    hangupCause?: string | null;
    recordUrl?: string | null;
    metadata?: { callId?: string } | null;
}

const statusRank: Record<CallStatus, number> = { DIALING: 0, FAILED: 1, NOT_ANSWERED: 2, BUSY: 2, ANSWERED: 3 };


function statusFromHangup(event: Api4comHangupEvent, duration: number): CallStatus {
    const cause = (event.hangupCause || "").toUpperCase();
    if (cause === "USER_BUSY") return "BUSY";
    if (event.answeredAt && duration > 0) return "ANSWERED";
    if (["NO_ANSWER", "NO_USER_RESPONSE", "ORIGINATOR_CANCEL", "NORMAL_CLEARING"].includes(cause)) return "NOT_ANSWERED";
    return "FAILED";
}

export class CallsService {
    private repository = new CallsRepository();

    async start(userId: string, tenantId: string, body: { clientId?: string; dealId?: string | null }) {
        if (!body.clientId) throw new BadRequestError("Cliente não informado.");

        const useThreecplus = isThreecplusEnabled();
        const extension = await this.repository.findUserExtension(userId);
        if (!extension) {
            throw new BadRequestError(`Seu usuário não tem ramal da ${useThreecplus ? "3C Plus" : "API4Com"}. Peça ao administrador para cadastrar em Admin > Usuários.`);
        }

        const client = await this.repository.findClient(body.clientId, tenantId);
        if (!client) throw new NotFoundError("Cliente não encontrado.");

        const phone = toE164BrazilPhone(client.phone);
        if (!phone) throw new BadRequestError("O cliente não tem um telefone válido (DDD + número).");

        const dealId = body.dealId && (await this.repository.findDeal(body.dealId, tenantId)) ? body.dealId : null;
        const call = await this.repository.create({ userId, clientId: client.id, dealId, phone, provider: useThreecplus ? "THREECPLUS" : "API4COM" });

        try {
            if (useThreecplus) {
                // With agent automation the CRM logs the agent into the campaign first (embedded softphone required)
                let agentChecked = false;
                if (isAgentAutomationEnabled()) {
                    const agentId = await agentIdForExtension(extension);
                    if (!agentId) throw new BadRequestError(`O ramal ${extension} não existe na 3C Plus. Confira o ramal em Admin > Usuários.`);
                    await ensureAgentReady(agentId, extension);
                    agentChecked = true;
                }
                // Status, duration, recording and qualification arrive later through threecplus.sync.ts
                const threecplusCallId = await startThreecplusCall({ extension, phone, agentChecked });
                if (threecplusCallId) await this.repository.update(call.id, { threecplusCallId });
            } else {
                const api4comId = await startApi4comCall({
                    extension,
                    called: phone,
                    metadata: { callId: call.id, clientId: client.id, userId },
                });
                await this.repository.update(call.id, { api4comId });
            }
        } catch (error) {
            await this.repository.update(call.id, {
                status: "FAILED",
                hangupCause: error instanceof Error ? error.message.slice(0, 190) : "Erro desconhecido",
                endedAt: new Date(),
            });
            throw error;
        }

        // The provider accepted the call: a failure here must not look like a failed call
        try {
            return await this.advanceDealOnCallStart(call.id, tenantId, client.id, dealId);
        } catch (error) {
            console.error("Failed to move deal after starting a call:", error);
            return call;
        }
    }

    /** Moves the call's deal from "Prospecção" to "Tentativa de conexão" (see callStartStageRule). */
    private async advanceDealOnCallStart(callId: string, tenantId: string, clientId: string, dealId: string | null) {
        const deal = await this.repository.findDealWithStage(tenantId, clientId, dealId);
        if (deal && deal.stage.name === callStartStageRule.from) {
            const target = await this.repository.findStageByName(tenantId, callStartStageRule.to);
            if (target) await this.repository.moveDeal(deal.id, target.id);
        }
        const linkedDealId = deal?.id ?? dealId;
        return this.repository.update(callId, linkedDealId ? { deal: { connect: { id: linkedDealId } } } : {});
    }

    // ── Embedded softphone and agent state (3C Plus agent automation) ──────

    private async agentForUser(userId: string) {
        if (!isAgentAutomationEnabled()) return null;
        const extension = await this.repository.findUserExtension(userId);
        if (!extension) return null;
        const agentId = await agentIdForExtension(extension);
        return agentId ? { agentId, extension } : null;
    }

    /** Softphone URL for the current user, or why there is none. */
    async getSoftphone(userId: string) {
        if (!isAgentAutomationEnabled()) return { enabled: false as const, reason: "not_configured" };
        const extension = await this.repository.findUserExtension(userId);
        if (!extension) return { enabled: false as const, reason: "no_extension" };
        const agentId = await agentIdForExtension(extension);
        if (!agentId) return { enabled: false as const, reason: "unknown_extension", extension };
        return { enabled: true as const, extension, url: softphoneUrl(agentId) };
    }

    /** What the softphone panel shows: agent phase in 3C Plus and the call waiting for a qualification. */
    async getAgentState(userId: string) {
        const agent = await this.agentForUser(userId);
        if (!agent) return { enabled: false };
        const online = await onlineAgent(agent.agentId);
        const pending = await this.repository.findPendingThreecplusCall(userId, new Date(Date.now() - 2 * 3600 * 1000));
        return {
            enabled: true,
            extension: agent.extension,
            phase: agentPhase(online?.status),
            status: online?.status ?? 0,
            campaignId: online?.logged_campaign ?? null,
            pendingCall: pending
                ? { id: pending.id, clientName: pending.client.name, phone: pending.phone, createdAt: pending.createdAt }
                : null,
        };
    }

    async hangup(userId: string) {
        const agent = await this.agentForUser(userId);
        if (!agent) throw new BadRequestError("Telefone da 3C Plus não configurado para o seu usuário.");
        const pending = await this.repository.findPendingThreecplusCall(userId, new Date(Date.now() - 2 * 3600 * 1000));
        if (!pending?.threecplusCallId) throw new BadRequestError("Nenhuma ligação em andamento.");
        try {
            await agentHangup(agent.agentId, pending.threecplusCallId);
        } catch (error) {
            // 3C Plus answers 404 once the call is over (and possibly when the click-to-call id is not the one it expects)
            if (error instanceof AppError && error.statusCode === 404) throw new BadRequestError("A ligação já foi encerrada.");
            throw error;
        }
        return { ok: true };
    }

    async getQualifications() {
        if (!isAgentAutomationEnabled()) return [];
        return campaignQualifications();
    }

    /** Qualifies the call in 3C Plus (ends the after-call state) and applies the stage rule right away. */
    async qualify(userId: string, tenantId: string, body: { callId?: string; qualificationId?: number; note?: string }) {
        const agent = await this.agentForUser(userId);
        if (!agent) throw new BadRequestError("Telefone da 3C Plus não configurado para o seu usuário.");
        if (!body.callId || !body.qualificationId) throw new BadRequestError("Escolha uma qualificação.");

        const call = await this.repository.findUserThreecplusCall(body.callId, userId);
        if (!call?.threecplusCallId) throw new NotFoundError("Ligação não encontrada.");

        const qualification = (await campaignQualifications()).find((item) => item.id === Number(body.qualificationId));
        if (!qualification) throw new BadRequestError("Qualificação inválida.");

        try {
            await agentQualifyManualCall(agent.agentId, call.threecplusCallId, qualification.id, (body.note || "").slice(0, 500));
        } catch (error) {
            // Not confirmed yet that the click-to-call id is the one /qualify expects. If 3C Plus refuses it, keep the
            // qualification in the CRM and log the agent out to clear the after-call state; "Ligar" logs them back in.
            if (!(error instanceof AppError) || ![400, 404].includes(error.statusCode)) throw error;
            console.warn(`3C Plus refused qualifying call ${call.threecplusCallId}; logging agent ${agent.agentId} out instead:`, error.message);
            await agentLogout(agent.agentId).catch(() => undefined);
        }
        const saved = await this.repository.update(call.id, { qualification: qualification.name });
        await applyQualification(saved, tenantId, qualification.name);
        return saved;
    }

    /** Recording of a 3C Plus call, downloaded with the server token (never exposed to the browser). */
    async getRecording(callId: string, tenantId: string) {
        const call = await this.repository.findByIdInTenant(callId, tenantId);
        if (!call || call.provider !== "THREECPLUS" || !call.recordUrl) throw new NotFoundError("Gravação não encontrada.");
        return fetchThreecplusRecording(call.recordUrl);
    }

    async listByClient(clientId: string | undefined, tenantId: string) {
        if (!clientId) throw new BadRequestError("clientId is required");
        return this.repository.listByClient(clientId, tenantId);
    }

    /**
     * Applies a "channel-hangup" event. Click-to-call has two legs (user extension and lead),
     * so the same call may be reported more than once: keep the best status, the longest
     * duration and any recording.
     */
    async handleWebhook(event: Api4comHangupEvent) {
        const callId = event.metadata?.callId;
        if (event.eventType !== "channel-hangup" || !callId) return;

        const call = await this.repository.findById(callId);
        if (!call) return;

        const duration = Math.max(0, Math.round(Number(event.duration) || 0));
        const status = statusFromHangup(event, duration);
        const endedAt = new Date();
        const keepStatus = statusRank[call.status] > statusRank[status];

        await this.repository.update(call.id, {
            status: keepStatus ? call.status : status,
            hangupCause: keepStatus ? call.hangupCause : event.hangupCause || null,
            duration: Math.max(call.duration ?? 0, duration),
            recordUrl: event.recordUrl || call.recordUrl,
            // API4Com sends local timestamps without a timezone, so derive them from arrival time
            answeredAt: call.answeredAt ?? (status === "ANSWERED" ? new Date(endedAt.getTime() - duration * 1000) : null),
            endedAt,
        });
    }
}
