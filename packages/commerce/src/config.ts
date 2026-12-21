import { DEFAULT_CONFIG } from "@twiggy/shared";

export interface CommerceConfig {
  jwtSecret: string;
  authTokenTtlSeconds: number;
  evalTokenEnabled: boolean;
  evalTokenAdminKey: string | null;
  confirmationTtlSeconds: number;
  highValueThresholdPaise: number;
  deliveryFeePaise: number;
  platformFeePaise: number;
  taxRateBps: number;
  simulatorEnabled: boolean;
  simulatorPollIntervalMs: number;
  simulatorStepDelayMs: number;
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function loadCommerceConfig(): CommerceConfig {
  const isProd = process.env.NODE_ENV === "production";
  const secret = process.env.JWT_SECRET?.trim();
  if (isProd && (!secret || secret.length < 24 || secret.includes("replace-with"))) {
    throw new Error("JWT_SECRET must be set to a strong 24+ character secret in production.");
  }

  return {
    jwtSecret: secret && secret.length > 0 ? secret : "twiggy-dev-secret-change-me-in-production-2026",
    authTokenTtlSeconds: intEnv("AUTH_TOKEN_TTL_SECONDS", DEFAULT_CONFIG.AUTH_TOKEN_TTL_SECONDS),
    evalTokenEnabled:
      process.env.EVAL_TOKEN_ENABLED !== undefined
        ? process.env.EVAL_TOKEN_ENABLED.toLowerCase() === "true"
        : !isProd,
    evalTokenAdminKey: process.env.EVAL_TOKEN_ADMIN_KEY?.trim() || null,
    confirmationTtlSeconds: intEnv("CONFIRMATION_TTL_SECONDS", DEFAULT_CONFIG.CONFIRMATION_TTL_SECONDS),
    highValueThresholdPaise: intEnv(
      "HIGH_VALUE_THRESHOLD_PAISE",
      DEFAULT_CONFIG.HIGH_VALUE_THRESHOLD_PAISE
    ),
    deliveryFeePaise: intEnv("DELIVERY_FEE_PAISE", DEFAULT_CONFIG.DELIVERY_FEE_PAISE),
    platformFeePaise: intEnv("PLATFORM_FEE_PAISE", DEFAULT_CONFIG.PLATFORM_FEE_PAISE),
    taxRateBps: intEnv("TAX_RATE_BPS", DEFAULT_CONFIG.TAX_RATE_BPS),
    simulatorEnabled:
      process.env.SIMULATOR_ENABLED !== undefined
        ? process.env.SIMULATOR_ENABLED.toLowerCase() === "true"
        : true,
    simulatorPollIntervalMs: intEnv("SIMULATOR_POLL_INTERVAL_MS", 2000),
    simulatorStepDelayMs: intEnv("SIMULATOR_STEP_DELAY_MS", 10000),
  };
}
