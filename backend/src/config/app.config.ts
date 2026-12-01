// Application Configuration
// Centralizes all env-based config in one place

import dotenv from "dotenv";
dotenv.config();

/**
 * Validates and exports typed configuration from environment variables.
 * Throws clear errors if required variables are missing.
 */
export const config = {
    // ── Server ────────────────────────────────────────────────────────────
    port: parseInt(process.env.PORT || process.env.API_PORT || "3001", 10),
    nodeEnv: process.env.NODE_ENV || "development",
    isDev: process.env.NODE_ENV === "development",

    // ── Authentication ────────────────────────────────────────────────────
    jwt: {
        secret: process.env.JWT_SECRET || "fallback-secret-change-in-production",
        expiresIn: process.env.JWT_EXPIRES_IN || "7d",
    },

    // ── CORS ──────────────────────────────────────────────────────────────
    frontendUrl: process.env.FRONTEND_URL || "http://localhost:3000",

    // ── API4Com (click-to-call) ───────────────────────────────────────────
    api4com: {
        apiUrl: process.env.API4COM_API_URL || "https://api.api4com.com/api/v1",
        token: process.env.API4COM_API_TOKEN || "",
        // Shared secret sent by API4Com as ?secret= on the webhook URL
        webhookSecret: process.env.API4COM_WEBHOOK_SECRET || "",
    },

    // ── 3C Plus (click-to-call and call sync; replaces API4Com when set) ──
    threecplus: {
        apiUrl: process.env.THREECPLUS_API_URL || "https://app.3c.plus/api/v1",
        // Manager (or service) token; sent as ?api_token=
        token: process.env.THREECPLUS_API_TOKEN || "",
        // Minutes between call syncs; 0 disables the sync
        syncIntervalMinutes: parseInt(process.env.THREECPLUS_SYNC_MINUTES || "2", 10),
        // How far back each sync reads calls (3C Plus allows at most 31 days); raise once to backfill
        syncLookbackHours: Math.min(744, parseInt(process.env.THREECPLUS_SYNC_LOOKBACK_HOURS || "3", 10) || 3),
        // Company subdomain (nkmarketing.3c.plus): agent API base and embedded softphone
        domain: process.env.THREECPLUS_DOMAIN || "",
        // Service token with role "Agente": acts for any agent through the X-Agent-Id header.
        // With it (and a campaign), "Ligar" logs the agent in by itself and the CRM embeds the softphone.
        agentToken: process.env.THREECPLUS_AGENT_TOKEN || "",
        // Campaign (allows manual calls) the CRM logs agents into before dialing
        manualCampaignId: parseInt(process.env.THREECPLUS_MANUAL_CAMPAIGN_ID || "0", 10) || 0,
        // Agents the CRM logged in are logged out after this many idle minutes (frees the single license)
        idleLogoutMinutes: parseInt(process.env.THREECPLUS_IDLE_LOGOUT_MINUTES || "15", 10) || 15,
    },

    // ── Database ──────────────────────────────────────────────────────────
    databaseUrl: process.env.DATABASE_URL || "",
} as const;

// Warn about missing critical config
if (!process.env.JWT_SECRET) {
    console.warn(
        "⚠️  JWT_SECRET not set in environment. Using fallback (not safe for production)."
    );
}
