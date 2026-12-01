// Which pipeline stage a 3C Plus qualification moves the client's deal to.
// Agreed with the user on 2026-12-01, based on the "Padrão" qualification list used by the campaigns.
// Deals only move forward (to a stage with a higher order), never back.
// Matching is by name: renaming a qualification in 3C Plus or a stage in the CRM requires updating this file.

export const qualificationStageRules: Record<string, string> = {
    "Sem contato / Ligação caiu": "Tentativa de conexão",
    "Em negociação whatsApp": "Conexão estabelecida",
    "Agendamento / Retorno": "Reunião agendada",
    "Venda feita por telefone": "Reunião realizada",
    // "Sem interesse", "Telefone incorreto / Engano" and "Falecido" are only recorded on the call
};

function normalize(name: string) {
    return name.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

const normalizedRules = new Map(Object.entries(qualificationStageRules).map(([qualification, stage]) => [normalize(qualification), stage]));

export function stageForQualification(qualification: string | null | undefined): string | null {
    if (!qualification) return null;
    return normalizedRules.get(normalize(qualification)) ?? null;
}
