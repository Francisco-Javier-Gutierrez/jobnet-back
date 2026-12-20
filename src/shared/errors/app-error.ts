/**
 * Typed application errors. Use cases/services throw these; the HTTP layer maps them
 * to stable status codes, machine-readable codes and safe client messages.
 */

export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number = 500,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = new.target.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ValidationError extends AppError {
  constructor(
    message = "Error de validación en los datos enviados.",
    details?: unknown,
    code = "VALIDATION_ERROR",
  ) {
    super(code, message, 400, details);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "No autorizado.", code = "UNAUTHORIZED") {
    super(code, message, 401);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "Acceso denegado.", code = "FORBIDDEN") {
    super(code, message, 403);
  }
}

export class NotFoundError extends AppError {
  constructor(code = "NOT_FOUND", message = "Recurso no encontrado.") {
    super(code, message, 404);
  }
}

export class ConflictError extends AppError {
  constructor(
    message = "El recurso ya existe o fue modificado.",
    code = "CONFLICT",
    details?: unknown,
  ) {
    super(code, message, 409, details);
  }
}

export class TooManyRequestsError extends AppError {
  constructor(message = "Demasiadas solicitudes. Intenta más tarde.", retryAfterSeconds?: number) {
    super(
      "TOO_MANY_REQUESTS",
      message,
      429,
      retryAfterSeconds !== undefined ? { retryAfterSeconds } : undefined,
    );
  }
}

export class UpstreamError extends AppError {
  constructor(
    message = "Servicio externo no disponible.",
    code = "UPSTREAM_ERROR",
    details?: unknown,
  ) {
    super(code, message, 502, details);
  }
}

export class InternalError extends AppError {
  constructor(message = "Error interno del servidor.", code = "INTERNAL_ERROR") {
    super(code, message, 500);
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
