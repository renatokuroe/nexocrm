import type { CallProvider, CallStatus, Prisma } from "@prisma/client";
import { prisma } from "../../prisma/client";

export class CallsRepository {
    async findUserExtension(userId: string) {
        const user = await prisma.user.findUnique({ where: { id: userId }, select: { phoneExtension: true } });
        return user?.phoneExtension?.trim() || null;
    }

    async findClient(clientId: string, tenantId: string) {
        return prisma.client.findFirst({
            where: { id: clientId, user: { tenantId } },
            select: { id: true, name: true, phone: true },
        });
    }

    async findDeal(dealId: string, tenantId: string) {
        return prisma.deal.findFirst({ where: { id: dealId, user: { tenantId } }, select: { id: true } });
    }

    /** The deal a call is about: the given one, or else the client's most recently updated deal. */
    async findDealWithStage(tenantId: string, clientId: string, dealId: string | null) {
        return dealId
            ? prisma.deal.findFirst({ where: { id: dealId, user: { tenantId } }, include: { stage: true } })
            : prisma.deal.findFirst({ where: { clientId, user: { tenantId } }, orderBy: { updatedAt: "desc" }, include: { stage: true } });
    }

    async findStageByName(tenantId: string, name: string) {
        return prisma.stage.findFirst({ where: { tenantId, name } });
    }

    async moveDeal(dealId: string, stageId: string) {
        return prisma.deal.update({ where: { id: dealId }, data: { stageId } });
    }

    async findById(id: string) {
        return prisma.call.findUnique({ where: { id } });
    }

    /** Latest click-to-call of the user still without a qualification (the one the softphone panel acts on). */
    async findPendingThreecplusCall(userId: string, since: Date) {
        return prisma.call.findFirst({
            where: { userId, provider: "THREECPLUS", threecplusCallId: { not: null }, qualification: null, createdAt: { gte: since } },
            orderBy: { createdAt: "desc" },
            include: { client: { select: { name: true } } },
        });
    }

    async findUserThreecplusCall(id: string, userId: string) {
        return prisma.call.findFirst({ where: { id, userId, provider: "THREECPLUS" } });
    }

    async findByIdInTenant(id: string, tenantId: string) {
        return prisma.call.findFirst({ where: { id, client: { user: { tenantId } } } });
    }

    async create(data: { userId: string; clientId: string; dealId?: string | null; phone: string; provider: CallProvider }) {
        return prisma.call.create({ data });
    }

    async update(id: string, data: Prisma.CallUpdateInput) {
        return prisma.call.update({ where: { id }, data });
    }

    async listByClient(clientId: string, tenantId: string) {
        return prisma.call.findMany({
            where: { clientId, client: { user: { tenantId } } },
            orderBy: { createdAt: "desc" },
            take: 50,
            include: { user: { select: { id: true, name: true } } },
        });
    }
}

export type { CallStatus };
