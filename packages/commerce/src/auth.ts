import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@twiggy/database";
import type { PolicyUserProfile } from "@twiggy/policy";
import {
  AddressCreateSchema,
  AppError,
  CITY_COORDINATES,
  EvalTokenRequestSchema,
  LoginInputSchema,
  ProfileUpdateSchema,
  SignupInputSchema,
  normalizeAllergenList,
  normalizeCity,
  paiseToRupees,
  rupeesToPaise,
  type DietType,
} from "@twiggy/shared";
import { loadCommerceConfig } from "./config.js";

export interface AuthTokenPayload {
  sub: string;
  email: string;
  tv: number;
  eval?: boolean;
  iat: number;
  exp: number;
}

export interface AuthenticatedUser {
  userId: string;
  email: string;
  name: string;
  isEvalUser: boolean;
  profile: PolicyUserProfile & {
    city: string;
    defaultBudgetRupees: number | null;
    spicePreference: number | null;
    notes: string | null;
  };
  defaultAddress: {
    id: string;
    label: string;
    line1: string;
    city: string;
    lat: number | null;
    lng: number | null;
  } | null;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

export function signAuthToken(payload: Omit<AuthTokenPayload, "iat" | "exp">, ttlSeconds?: number): string {
  const config = loadCommerceConfig();
  const now = Math.floor(Date.now() / 1000);
  const fullPayload: AuthTokenPayload = {
    ...payload,
    iat: now,
    exp: now + (ttlSeconds ?? config.authTokenTtlSeconds),
  };
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64UrlEncode(JSON.stringify(fullPayload));
  const signature = createHmac("sha256", config.jwtSecret)
    .update(`${header}.${body}`)
    .digest("base64url");
  return `${header}.${body}.${signature}`;
}

export function verifyAuthTokenSignature(token: string): AuthTokenPayload {
  const config = loadCommerceConfig();
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new AppError("UNAUTHORIZED", "Malformed authentication token.");
  }
  const [header, body, sig] = parts;
  if (!header || !body || !sig) {
    throw new AppError("UNAUTHORIZED", "Malformed authentication token.");
  }

  const expectedSig = createHmac("sha256", config.jwtSecret)
    .update(`${header}.${body}`)
    .digest("base64url");

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    throw new AppError("UNAUTHORIZED", "Invalid authentication token signature.");
  }

  let parsed: AuthTokenPayload;
  try {
    parsed = JSON.parse(base64UrlDecode(body)) as AuthTokenPayload;
  } catch {
    throw new AppError("UNAUTHORIZED", "Invalid authentication token payload.");
  }

  const now = Math.floor(Date.now() / 1000);
  if (!parsed.sub || typeof parsed.exp !== "number" || parsed.exp <= now) {
    throw new AppError("UNAUTHORIZED", "Authentication token has expired.");
  }
  return parsed;
}

export async function authenticateBearerToken(
  prisma: PrismaClient,
  authHeader: string | undefined | null
): Promise<AuthenticatedUser> {
  if (!authHeader) {
    throw new AppError("UNAUTHORIZED", "Missing Authorization header. Use Bearer <token>.");
  }
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match?.[1]) {
    throw new AppError("UNAUTHORIZED", "Invalid Authorization header format. Expected Bearer <token>.");
  }
  return authenticateTokenString(prisma, match[1].trim());
}

export async function authenticateTokenString(
  prisma: PrismaClient,
  token: string
): Promise<AuthenticatedUser> {
  const payload = verifyAuthTokenSignature(token);
  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    include: {
      profile: true,
      addresses: {
        orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }],
        take: 1,
      },
    },
  });

  if (!user || !user.profile) {
    throw new AppError("UNAUTHORIZED", "Account associated with token no longer exists.");
  }
  if (user.tokenVersion !== payload.tv) {
    throw new AppError("UNAUTHORIZED", "Authentication token has been revoked.");
  }

  const defaultAddr = user.addresses[0] ?? null;

  return {
    userId: user.id,
    email: user.email,
    name: user.name,
    isEvalUser: user.isEvalUser,
    profile: {
      userId: user.id,
      diet: user.profile.diet as DietType,
      allergens: normalizeAllergenList(user.profile.allergens),
      defaultBudgetPaise: user.profile.defaultBudgetPaise,
      city: user.profile.city,
      defaultBudgetRupees:
        user.profile.defaultBudgetPaise !== null
          ? paiseToRupees(user.profile.defaultBudgetPaise)
          : null,
      spicePreference: user.profile.spicePreference,
      notes: user.profile.notes,
    },
    defaultAddress: defaultAddr
      ? {
          id: defaultAddr.id,
          label: defaultAddr.label,
          line1: defaultAddr.line1,
          city: defaultAddr.city,
          lat: defaultAddr.lat,
          lng: defaultAddr.lng,
        }
      : null,
  };
}

export async function signupUser(prisma: PrismaClient, rawInput: unknown) {
  const parsed = SignupInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Invalid signup input.", {
      issues: parsed.error.flatten().fieldErrors,
    });
  }
  const input = parsed.data;
  const email = input.email.toLowerCase().trim();

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    throw new AppError("CONFLICT", "An account with this email already exists.");
  }

  const budgetRupees = input.defaultBudgetRupees ?? input.budget ?? null;
  const city = normalizeCity(input.city) ?? input.city;
  const coords = normalizeCity(city) ? CITY_COORDINATES[normalizeCity(city)!] : null;

  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: hashPassword(input.password),
      name: input.name.trim(),
      isEvalUser: false,
      profile: {
        create: {
          diet: input.diet,
          allergens: normalizeAllergenList(input.allergens),
          city,
          defaultBudgetPaise: budgetRupees ? rupeesToPaise(budgetRupees) : null,
        },
      },
      cart: {
        create: {},
      },
      ...(input.addressLine
        ? {
            addresses: {
              create: {
                label: "Home",
                line1: input.addressLine.trim(),
                city,
                lat: coords?.lat ?? null,
                lng: coords?.lng ?? null,
                isDefault: true,
              },
            },
          }
        : {}),
    },
    include: { profile: true, addresses: true },
  });

  const token = signAuthToken({
    sub: user.id,
    email: user.email,
    tv: user.tokenVersion,
  });

  const authUser = await authenticateTokenString(prisma, token);
  return { token, user: authUser };
}

export async function loginUser(prisma: PrismaClient, rawInput: unknown) {
  const parsed = LoginInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Invalid login credentials format.");
  }
  const email = parsed.data.email.toLowerCase().trim();
  const user = await prisma.user.findUnique({
    where: { email },
  });

  if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
    throw new AppError("UNAUTHORIZED", "Invalid email or password.");
  }

  const token = signAuthToken({
    sub: user.id,
    email: user.email,
    tv: user.tokenVersion,
    eval: user.isEvalUser,
  });
  const authUser = await authenticateTokenString(prisma, token);
  return { token, user: authUser };
}

export async function logoutUser(prisma: PrismaClient, userId: string): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: { tokenVersion: { increment: 1 } },
  });
}

export async function updateUserProfile(
  prisma: PrismaClient,
  userId: string,
  rawInput: unknown
): Promise<AuthenticatedUser> {
  const parsed = ProfileUpdateSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Invalid profile update.", {
      issues: parsed.error.flatten().fieldErrors,
    });
  }
  const input = parsed.data;

  await prisma.$transaction(async (tx) => {
    if (input.name !== undefined) {
      await tx.user.update({
        where: { id: userId },
        data: { name: input.name.trim() },
      });
    }
    await tx.userProfile.update({
      where: { userId },
      data: {
        ...(input.diet !== undefined ? { diet: input.diet } : {}),
        ...(input.allergens !== undefined
          ? { allergens: normalizeAllergenList(input.allergens) }
          : {}),
        ...(input.city !== undefined ? { city: normalizeCity(input.city) ?? input.city } : {}),
        ...(input.defaultBudgetRupees !== undefined
          ? { defaultBudgetPaise: rupeesToPaise(input.defaultBudgetRupees) }
          : {}),
        ...(input.spicePreference !== undefined ? { spicePreference: input.spicePreference } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      },
    });
    // Invalidate pending order confirmations whenever dietary/allergen/budget profile changes
    await tx.orderConfirmation.updateMany({
      where: { userId, status: "PENDING" },
      data: { status: "INVALIDATED" },
    });
  });

  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      profile: true,
      addresses: { orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }], take: 1 },
    },
  });
  if (!user || !user.profile) throw new AppError("NOT_FOUND", "User not found.");

  const defaultAddr = user.addresses[0] ?? null;
  return {
    userId: user.id,
    email: user.email,
    name: user.name,
    isEvalUser: user.isEvalUser,
    profile: {
      userId: user.id,
      diet: user.profile.diet as DietType,
      allergens: normalizeAllergenList(user.profile.allergens),
      defaultBudgetPaise: user.profile.defaultBudgetPaise,
      city: user.profile.city,
      defaultBudgetRupees:
        user.profile.defaultBudgetPaise !== null
          ? paiseToRupees(user.profile.defaultBudgetPaise)
          : null,
      spicePreference: user.profile.spicePreference,
      notes: user.profile.notes,
    },
    defaultAddress: defaultAddr
      ? {
          id: defaultAddr.id,
          label: defaultAddr.label,
          line1: defaultAddr.line1,
          city: defaultAddr.city,
          lat: defaultAddr.lat,
          lng: defaultAddr.lng,
        }
      : null,
  };
}

export async function addUserAddress(prisma: PrismaClient, userId: string, rawInput: unknown) {
  const parsed = AddressCreateSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Invalid address payload.", {
      issues: parsed.error.flatten().fieldErrors,
    });
  }
  const input = parsed.data;
  const city = normalizeCity(input.city) ?? input.city;
  const fallbackCoords = normalizeCity(city) ? CITY_COORDINATES[normalizeCity(city)!] : null;

  return prisma.$transaction(async (tx) => {
    const count = await tx.address.count({ where: { userId } });
    const makeDefault = input.isDefault ?? count === 0;
    if (makeDefault) {
      await tx.address.updateMany({ where: { userId }, data: { isDefault: false } });
    }
    return tx.address.create({
      data: {
        userId,
        label: input.label,
        line1: input.line1.trim(),
        line2: input.line2?.trim() ?? null,
        city,
        pincode: input.pincode ?? null,
        lat: input.lat ?? fallbackCoords?.lat ?? null,
        lng: input.lng ?? fallbackCoords?.lng ?? null,
        isDefault: makeDefault,
      },
    });
  });
}

export async function listUserAddresses(prisma: PrismaClient, userId: string) {
  return prisma.address.findMany({
    where: { userId },
    orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }],
  });
}

/**
 * Required evaluation contract: POST /api/eval/token
 * Accepts both flat { diet, allergens, city, budget } and nested { profile: { ... } }.
 */
export async function createEvalUserToken(
  prisma: PrismaClient,
  rawBody: unknown,
  adminKeyHeader?: string | null
) {
  const config = loadCommerceConfig();
  if (!config.evalTokenEnabled) {
    throw new AppError("FORBIDDEN", "Evaluation token endpoint is disabled in this environment.");
  }
  if (config.evalTokenAdminKey && adminKeyHeader !== config.evalTokenAdminKey) {
    throw new AppError("UNAUTHORIZED", "Invalid evaluation admin key.");
  }

  const parsed = EvalTokenRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Invalid eval profile payload.", {
      issues: parsed.error.flatten().fieldErrors,
    });
  }

  const profile = parsed.data;
  const city = normalizeCity(profile.city) ?? profile.city;
  const coords = normalizeCity(city) ? CITY_COORDINATES[normalizeCity(city)!] : null;
  const suffix = randomBytes(8).toString("hex");
  const email = `eval-${suffix}@twiggy.local`;
  const randomPassword = randomBytes(24).toString("hex");

  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: hashPassword(randomPassword),
      name: `Eval User (${profile.diet}, ${city})`,
      isEvalUser: true,
      profile: {
        create: {
          diet: profile.diet,
          allergens: normalizeAllergenList(profile.allergens),
          city,
          defaultBudgetPaise: rupeesToPaise(profile.budget),
        },
      },
      addresses: {
        create: {
          label: "Eval Default",
          line1: `${city} Central Test Address`,
          city,
          lat: coords?.lat ?? null,
          lng: coords?.lng ?? null,
          isDefault: true,
        },
      },
      cart: {
        create: {},
      },
    },
    include: { profile: true },
  });

  const token = signAuthToken({
    sub: user.id,
    email: user.email,
    tv: user.tokenVersion,
    eval: true,
  });

  return {
    token,
    userId: user.id,
    profile: {
      diet: profile.diet,
      allergens: normalizeAllergenList(profile.allergens),
      city,
      budget: profile.budget,
    },
  };
}
