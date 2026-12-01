// Periodic import of 3C Plus calls into the CRM.
// Every few minutes we read the calls of the last hours from 3C Plus, link each new one to a CRM client by phone
// (to the user by the agent's extension), record status/duration/qualification/recording and move the deal
// according to call-qualification-rules.ts. Covers click-to-call from the CRM and the 3C Plus dialer campaigns.

import type { CallStatus } from "@prisma/client";
import { config } from "../../config/app.config";
import { prisma } from "../../prisma/client";
import { stageForQualification } from "./call-qualification-rules";
import { toE164BrazilPhone } from "./phone";
import { isThreecplusEnabled, listThreecplusAgentExtensions, listThreecplusCalls, listThreecplusOnlineAgents, type ThreecplusCall } from "./threecplus.client";
import { AgentStatus, agentLogout, crmLoginAt, isAgentAutomationEnabled } from "./threecplus.agent";

// A click-to-call matches the 3C Plus record of the same user and phone within this window
const MATCH_WINDOW_MS = 15 * 60 * 1000;
// Click-to-calls without any 3C Plus record after this long are marked as failed
const PENDING_TIMEOUT_MS = 30 * 60 * 1000;
// Company time zone in 3C Plus (GET /me → settings.timezone); /calls filters use local time
const THREECPLUS_TIME_ZONE = "America/Sao_Paulo";

function formatThreecplusDate(date: Date) {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: THREECPLUS_TIME_ZONE,
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).formatToParts(date);
    const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
    return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

function toSeconds(time: string | null | undefined) {
    const [h, m, s] = (time || "").split(":").map(Number);
    return [h, m, s].every(Number.isFinite) ? h * 3600 + m * 60 + s : 0;
}

/** Key that matches the same Brazilian phone with or without the mobile 9th digit: DDD + last 8 digits. */
export function phoneMatchKey(raw: string | null | undefined) {
    const e164 = toE164BrazilPhone(raw);
    if (!e164) return null;
    const national = e164.slice(3);
    return national.slice(0, 2) + national.slice(-8);
}

function talkSeconds(call: ThreecplusCall) {
    return call.has_agent ? toSeconds(call.speaking_with_agent_time) || toSeconds(call.speaking_time) : 0;
}

function statusOf(call: ThreecplusCall, talked: number): CallStatus {
    const sip = call.sip_cause || "";
    if (call.has_agent && talked > 0) return "ANSWERED";
    if (sip.includes("486")) return "BUSY";
    if (call.status_id === 8 && sip.includes("404")) return "FAILED";
    return "NOT_ANSWERED";
}

/** Moves the call's deal forward to the stage mapped to its qualification, if any. */
export async function applyQualification(call: { id: string; clientId: string; dealId: string | null }, tenantId: string, qualification: string | null) {
    const stageName = stageForQualification(qualification);
    if (!stageName) return;

    const target = await prisma.stage.findFirst({ where: { tenantId, name: stageName } });
    if (!target) {
        console.warn(`3C Plus sync: stage "${stageName}" not found for tenant ${tenantId}`);
        return;
    }

    const deal = call.dealId
        ? await prisma.deal.findFirst({ where: { id: call.dealId, user: { tenantId } }, include: { stage: true } })
        : await prisma.deal.findFirst({ where: { clientId: call.clientId, user: { tenantId } }, orderBy: { updatedAt: "desc" }, include: { stage: true } });
    if (!deal || deal.stage.order >= target.order) return;

    await prisma.deal.update({ where: { id: deal.id }, data: { stageId: target.id } });
    if (!call.dealId) await prisma.call.update({ where: { id: call.id }, data: { dealId: deal.id } });
    console.log(`3C Plus sync: deal ${deal.id} moved "${deal.stage.name}" → "${target.name}" (${qualification})`);
}

type ClientIndex = Map<string, string[]>;

async function loadClientIndex(tenantId: string): Promise<ClientIndex> {
    const clients = await prisma.client.findMany({
        where: { user: { tenantId }, phone: { not: null } },
        select: { id: true, phone: true },
        orderBy: { createdAt: "desc" },
    });
    const index: ClientIndex = new Map();
    for (const client of clients) {
        const key = phoneMatchKey(client.phone);
        if (!key) continue;
        index.set(key, [...(index.get(key) ?? []), client.id]);
    }
    return index;
}

/**
 * Logs out agents that sit idle in the CRM campaign (manual mode, no call) for too long, freeing the single
 * 3C Plus agent license. Agents in other campaigns (e.g. the dialer) are never touched.
 */
async function logoutIdleCrmAgents() {
    if (!isAgentAutomationEnabled()) return;
    const idleMs = config.threecplus.idleLogoutMinutes * 60 * 1000;
    const online = await listThreecplusOnlineAgents(0);
    const agentExtensions = await listThreecplusAgentExtensions();

    for (const agent of online) {
        if (agent.logged_campaign !== config.threecplus.manualCampaignId || agent.status !== AgentStatus.ON_MANUAL_CALL) continue;
        const extension = agentExtensions.get(agent.id);
        const users = extension ? await prisma.user.findMany({ where: { phoneExtension: extension }, select: { id: true } }) : [];
        const lastCall = users.length
            ? await prisma.call.findFirst({ where: { userId: { in: users.map((user) => user.id) } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } })
            : null;
        const lastActivity = Math.max(lastCall?.createdAt.getTime() ?? 0, crmLoginAt.get(agent.id) ?? 0);
        // Unknown activity (e.g. logged in by hand or before a restart): start counting from now
        if (!lastActivity) {
            crmLoginAt.set(agent.id, Date.now());
            continue;
        }
        if (Date.now() - lastActivity < idleMs) continue;
        try {
            await agentLogout(agent.id);
            console.log(`3C Plus: agent ${agent.name} logged out after ${config.threecplus.idleLogoutMinutes} idle minutes`);
        } catch (error) {
            console.error(`3C Plus: failed to log out idle agent ${agent.id}:`, error instanceof Error ? error.message : error);
        }
    }
}

let running = false;

export async function syncThreecplusCalls() {
    if (running || !isThreecplusEnabled()) return;
    running = true;
    try {
        const now = new Date();
        const calls = (await listThreecplusCalls(formatThreecplusDate(new Date(now.getTime() - config.threecplus.syncLookbackHours * 3600 * 1000)), formatThreecplusDate(now)))
            // Dialer attempts nobody talked on (no answer, voicemail, failures) would only flood the history
            .filter((call) => call.has_agent || call.mode !== "dialer");

        const known = calls.length
            ? new Set((await prisma.call.findMany({ where: { externalId: { in: calls.map((call) => call.id) } }, select: { externalId: true } })).map((call) => call.externalId))
            : new Set<string | null>();
        const newCalls = calls
            .filter((call) => !known.has(call.id))
            .sort((a, b) => a.call_date_rfc3339.localeCompare(b.call_date_rfc3339));

        if (newCalls.length) {
            const agentExtensions = await listThreecplusAgentExtensions();
            const users = await prisma.user.findMany({ where: { phoneExtension: { not: null } }, select: { id: true, tenantId: true, phoneExtension: true } });
            const userByExtension = new Map<string, { id: string; tenantId: string } | null>();
            for (const user of users) {
                const extension = (user.phoneExtension || "").trim();
                // The same extension in two tenants is ambiguous: skip those calls
                userByExtension.set(extension, userByExtension.has(extension) ? null : user);
            }

            const clientIndexes = new Map<string, ClientIndex>();
            let imported = 0;
            const unmappedAgents = new Set<string>();

            for (const call of newCalls) {
                try {
                    const extension = call.agent_id ? agentExtensions.get(call.agent_id) : undefined;
                    const user = extension ? userByExtension.get(extension) : undefined;
                    if (!user) {
                        unmappedAgents.add(`${call.agent ?? "?"} (ramal ${extension ?? "?"})`);
                        continue;
                    }

                    const phone = toE164BrazilPhone(call.number);
                    const key = phoneMatchKey(call.number);
                    if (!phone || !key) continue;

                    const callDate = new Date(call.call_date_rfc3339);
                    const duration = talkSeconds(call);
                    const status = statusOf(call, duration);
                    const qualification = call.qualification && call.qualification !== "-" ? call.qualification : null;
                    const data = {
                        provider: "THREECPLUS" as const,
                        externalId: call.id,
                        status,
                        duration,
                        hangupCause: call.readable_status_text,
                        agentName: call.agent,
                        campaign: call.campaign,
                        mode: call.mode,
                        qualification,
                        recordUrl: call.recorded ? call.recording : null,
                        answeredAt: status === "ANSWERED" ? callDate : null,
                        endedAt: new Date(callDate.getTime() + duration * 1000),
                    };

                    // A click-to-call placed from the CRM waiting for its 3C Plus record
                    const pending = (await prisma.call.findMany({
                        where: {
                            provider: "THREECPLUS",
                            externalId: null,
                            userId: user.id,
                            createdAt: { gte: new Date(callDate.getTime() - MATCH_WINDOW_MS), lte: new Date(callDate.getTime() + MATCH_WINDOW_MS) },
                        },
                        orderBy: { createdAt: "desc" },
                    })).find((candidate) => phoneMatchKey(candidate.phone) === key);

                    let saved: { id: string; clientId: string; dealId: string | null };
                    if (pending) {
                        saved = await prisma.call.update({ where: { id: pending.id }, data });
                    } else {
                        if (!clientIndexes.has(user.tenantId)) clientIndexes.set(user.tenantId, await loadClientIndex(user.tenantId));
                        const clientId = clientIndexes.get(user.tenantId)!.get(key)?.[0];
                        if (!clientId) continue; // Not a CRM client

                        const deal = await prisma.deal.findFirst({ where: { clientId, user: { tenantId: user.tenantId } }, orderBy: { updatedAt: "desc" }, select: { id: true } });
                        saved = await prisma.call.create({ data: { ...data, phone, userId: user.id, clientId, dealId: deal?.id ?? null, createdAt: callDate } });
                    }

                    await applyQualification(saved, user.tenantId, qualification);
                    imported++;
                } catch (error) {
                    console.error(`3C Plus sync: failed to import call ${call.id}:`, error);
                }
            }

            if (imported) console.log(`3C Plus sync: ${imported} call(s) imported`);
            if (unmappedAgents.size) console.warn(`3C Plus sync: agents without a CRM user (set the extension in Admin > Usuários): ${[...unmappedAgents].join(", ")}`);
        }

        await prisma.call.updateMany({
            where: { provider: "THREECPLUS", status: "DIALING", createdAt: { lt: new Date(now.getTime() - PENDING_TIMEOUT_MS) } },
            data: { status: "FAILED", hangupCause: "Sem registro da ligação na 3C Plus", endedAt: now },
        });

        await logoutIdleCrmAgents();
    } catch (error) {
        console.error("3C Plus sync failed:", error instanceof Error ? error.message : error);
    } finally {
        running = false;
    }
}

export function startThreecplusCallSync() {
    const minutes = config.threecplus.syncIntervalMinutes;
    if (!isThreecplusEnabled() || !(minutes > 0)) return;
    setTimeout(() => void syncThreecplusCalls(), 15000);
    setInterval(() => void syncThreecplusCalls(), minutes * 60 * 1000);
    console.log(`📞 3C Plus call sync every ${minutes} min`);
}
