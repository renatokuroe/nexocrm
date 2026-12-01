// Pipeline Repository - Stages and Deals

import { Prisma } from "@prisma/client";
import { prisma } from "../../prisma/client";

// Pipeline category filter value for deals whose client has no category (or no client)
export const NO_CATEGORY = "__none__";

function categoryWhere(category?: string): Prisma.DealWhereInput {
    if (!category) return {};
    if (category === NO_CATEGORY) {
        return { OR: [{ clientId: null }, { client: { category: null } }, { client: { category: "" } }] };
    }
    return { client: { category } };
}

const DEAL_INCLUDE = {
    client: { select: { id: true, name: true, company: true, phone: true, category: true } },
    stage: { select: { id: true, name: true, color: true } },
    labels: {
        include: {
            label: {
                select: {
                    id: true,
                    name: true,
                    color: true,
                },
            },
        },
        orderBy: { createdAt: "asc" as const },
    },
};

export class PipelineRepository {
    // ── Stages ────────────────────────────────────────────────────────────

    async findAllStages(tenantId: string) {
        return prisma.stage.findMany({
            where: { tenantId },
            orderBy: { order: "asc" },
            include: {
                _count: { select: { deals: true } },
            },
        });
    }

    async createStage(tenantId: string, data: { name: string; order: number; color?: string }) {
        return prisma.stage.create({ data: { ...data, tenantId } });
    }

    async findStageById(id: string, tenantId: string) {
        return prisma.stage.findFirst({ where: { id, tenantId } });
    }

    async updateStage(id: string, data: Partial<{ name: string; order: number; color: string }>) {
        return prisma.stage.update({ where: { id }, data });
    }

    async deleteStage(id: string) {
        return prisma.stage.delete({ where: { id } });
    }

    async findAllLabels(tenantId: string) {
        return prisma.label.findMany({
            where: { tenantId },
            orderBy: { name: "asc" },
        });
    }

    async findLabelById(id: string, tenantId: string) {
        return prisma.label.findFirst({ where: { id, tenantId } });
    }

    async createLabel(tenantId: string, data: { name: string; color: string }) {
        return prisma.label.create({
            data: { ...data, tenantId },
        });
    }

    async updateLabel(id: string, data: { name?: string; color?: string }) {
        return prisma.label.update({
            where: { id },
            data,
        });
    }

    async deleteLabel(id: string) {
        return prisma.label.delete({ where: { id } });
    }

    // ── Deals ─────────────────────────────────────────────────────────────

    /**
     * Board: every stage with its deal count and total value, plus only the first page of deals
     * (most recently changed first). Loading every deal does not scale with thousands of leads.
     */
    async findBoard(tenantId: string, pageSize: number, category?: string) {
        const stages = await prisma.stage.findMany({ where: { tenantId }, orderBy: { order: "asc" } });
        const stageIds = stages.map((stage) => stage.id);

        const [totals, pages] = await Promise.all([
            prisma.deal.groupBy({
                by: ["stageId"],
                where: { stageId: { in: stageIds }, user: { tenantId }, ...categoryWhere(category) },
                _count: { _all: true },
                _sum: { value: true },
            }),
            Promise.all(stageIds.map((stageId) => this.findStageDeals(tenantId, stageId, 0, pageSize, category))),
        ]);

        return stages.map((stage, index) => {
            const total = totals.find((item) => item.stageId === stage.id);
            return {
                ...stage,
                dealCount: total?._count._all ?? 0,
                totalValue: total?._sum.value ?? 0,
                deals: pages[index],
            };
        });
    }

    /** One page of a stage's deals, most recently changed first (moved cards land on top). */
    async findStageDeals(tenantId: string, stageId: string, skip: number, take: number, category?: string) {
        return prisma.deal.findMany({
            where: { stageId, user: { tenantId }, ...categoryWhere(category) },
            include: DEAL_INCLUDE,
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            skip,
            take,
        });
    }

    /** Client categories of the tenant's deals with how many deals each has, most common first. */
    async findDealCategories(tenantId: string) {
        const rows = await prisma.$queryRaw<{ category: string | null; total: bigint }[]>(Prisma.sql`
            SELECT NULLIF(c.category, '') AS category, COUNT(*) AS total
            FROM deals d
            JOIN users u ON u.id = d.userId
            LEFT JOIN clients c ON c.id = d.clientId
            WHERE u.tenantId = ${tenantId}
            GROUP BY NULLIF(c.category, '')
            ORDER BY total DESC
        `);
        return rows.map((row) => ({ category: row.category, total: Number(row.total) }));
    }

    async findDealById(id: string, tenantId: string) {
        return prisma.deal.findFirst({
            where: { id, user: { tenantId } },
            include: DEAL_INCLUDE,
        });
    }

    async createDeal(
        userId: string,
        data: {
            title: string;
            value?: number;
            closeDate?: Date;
            description?: string;
            stageId: string;
            clientId?: string;
        }
    ) {
        return prisma.deal.create({
            data: { ...data, userId },
            include: DEAL_INCLUDE,
        });
    }

    async updateDeal(
        id: string,
        tenantId: string,
        data: Partial<{
            title: string;
            value: number;
            closeDate: Date;
            description: string;
            stageId: string;
            clientId: string | null;
        }>
    ) {
        const deal = await prisma.deal.findFirst({ where: { id, user: { tenantId } } });
        return deal ? prisma.deal.update({
            where: { id },
            data,
            include: DEAL_INCLUDE,
        }) : null;
    }

    async deleteDeal(id: string, tenantId: string) {
        const deal = await prisma.deal.findFirst({ where: { id, user: { tenantId } } });
        return deal ? prisma.deal.delete({ where: { id } }) : null;
    }

    async syncDealLabels(
        dealId: string,
        labels: { labelId: string }[]
    ) {
        return prisma.$transaction(async (tx) => {
            const labelIds = labels.map((item) => item.labelId);

            if (labelIds.length > 0) {
                await tx.dealLabel.deleteMany({
                    where: {
                        dealId,
                        labelId: { notIn: labelIds },
                    },
                });
            } else {
                await tx.dealLabel.deleteMany({ where: { dealId } });
            }

            for (const item of labels) {
                await tx.dealLabel.upsert({
                    where: {
                        dealId_labelId: {
                            dealId,
                            labelId: item.labelId,
                        },
                    },
                    create: {
                        dealId,
                        labelId: item.labelId,
                    },
                    update: {},
                });
            }

            return tx.deal.findUnique({
                where: { id: dealId },
                include: DEAL_INCLUDE,
            });
        });
    }
}
