export type ErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "CONFLICT"
  | "DIET_VIOLATION"
  | "ALLERGEN_VIOLATION"
  | "ALLERGEN_UNKNOWN"
  | "DIET_UNKNOWN"
  | "BUDGET_EXCEEDED"
  | "RESTAURANT_CLOSED"
  | "DISH_UNAVAILABLE"
  | "MULTI_RESTAURANT_CONFLICT"
  | "EMPTY_CART"
  | "CONFIRMATION_REQUIRED"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_CONSUMED"
  | "CART_MODIFIED"
  | "PRICE_CHANGED"
  | "HIGH_VALUE_RECONFIRM_REQUIRED"
  | "CANCELLATION_NOT_ALLOWED"
  | "RATE_LIMITED"
  | "SERVICE_UNAVAILABLE"
  | "INTERNAL_ERROR";

const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION_ERROR: 400,
  CONFLICT: 409,
  DIET_VIOLATION: 422,
  ALLERGEN_VIOLATION: 422,
  ALLERGEN_UNKNOWN: 422,
  DIET_UNKNOWN: 422,
  BUDGET_EXCEEDED: 422,
  RESTAURANT_CLOSED: 409,
  DISH_UNAVAILABLE: 409,
  MULTI_RESTAURANT_CONFLICT: 409,
  EMPTY_CART: 400,
  CONFIRMATION_REQUIRED: 400,
  CONFIRMATION_INVALID: 400,
  CONFIRMATION_EXPIRED: 409,
  CONFIRMATION_CONSUMED: 409,
  CART_MODIFIED: 409,
  PRICE_CHANGED: 409,
  HIGH_VALUE_RECONFIRM_REQUIRED: 409,
  CANCELLATION_NOT_ALLOWED: 409,
  RATE_LIMITED: 429,
  SERVICE_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
};

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.statusCode = ERROR_HTTP_STATUS[code];
    this.details = details;
  }

  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}
