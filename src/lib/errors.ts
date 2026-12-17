import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";

/**
 * The only error type handlers should throw on purpose.
 * `code` is a stable machine-readable string; `message` is safe to show to a client.
 */
export class AppError extends Error {
  constructor(
    public readonly code: string,
    public readonly httpStatus: number,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const notFound = (what = "Resource") => new AppError("NOT_FOUND", 404, `${what} not found`);
export const unauthorized = (msg = "Authentication required") => new AppError("UNAUTHORIZED", 401, msg);
export const forbidden = (msg = "Not allowed") => new AppError("FORBIDDEN", 403, msg);
export const badRequest = (msg: string) => new AppError("BAD_REQUEST", 400, msg);
export const conflict = (msg: string) => new AppError("CONFLICT", 409, msg);

type ErrorBody = { error: { code: string; message: string; issues?: unknown } };

/**
 * Central Fastify error handler. Returns `{ error: { code, message } }` and never leaks
 * SQL, stack traces or internal messages for unexpected errors.
 */
export function errorHandler(
  err: FastifyError | Error,
  request: FastifyRequest,
  reply: FastifyReply,
): FastifyReply {
  if (err instanceof AppError) {
    if (err.httpStatus >= 500) request.log.error({ err }, "app error");
    return reply.status(err.httpStatus).send({ error: { code: err.code, message: err.message } } satisfies ErrorBody);
  }

  if (err instanceof ZodError) {
    return reply.status(400).send({
      error: {
        code: "VALIDATION_FAILED",
        message: "Request validation failed",
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
    } satisfies ErrorBody);
  }

  // Fastify's own 4xx errors (bad JSON body, payload too large, etc.) are safe to surface.
  const status = (err as FastifyError).statusCode;
  if (typeof status === "number" && status >= 400 && status < 500) {
    const code = (err as FastifyError).code ?? "BAD_REQUEST";
    return reply.status(status).send({ error: { code, message: err.message } } satisfies ErrorBody);
  }

  request.log.error({ err }, "unhandled error");
  return reply.status(500).send({ error: { code: "INTERNAL", message: "Something went wrong" } } satisfies ErrorBody);
}

export function notFoundHandler(request: FastifyRequest, reply: FastifyReply): FastifyReply {
  return reply.status(404).send({ error: { code: "NOT_FOUND", message: `Route ${request.method} ${request.url} not found` } });
}
