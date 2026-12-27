import type { FastifyError, FastifyInstance } from "fastify";
import { hasZodFastifySchemaValidationErrors } from "fastify-type-provider-zod";
import {
    BusinessRuleError,
    TooManyAttemptsError,
    ConflictError,
    DomainError,
    LinkUnavailableError,
    NotFoundError,
    UrlBlockedError,
    UnauthorizedError,
    ForbiddenError,
} from "../../domain/errors";

export function errorBody(code: string, message: string, details?: unknown) {
    return { error: { code, message, ...(details !== undefined ? { details } : {}) } };
}

function statusOf(err: DomainError): number {
    if (err instanceof TooManyAttemptsError) return 429;
    if (err instanceof NotFoundError) return 404;
    if (err instanceof UnauthorizedError) return 401;
    if (err instanceof ForbiddenError) return 403;
    if (err instanceof ConflictError) return 409;
    if (err instanceof UrlBlockedError) return 403;
    if (err instanceof LinkUnavailableError) return err.reason === "blocked" ? 403 : 410;
    if (err instanceof BusinessRuleError) return 422;
    return 400;
}

export function registerErrorHandling(app: FastifyInstance) {
    app.setErrorHandler((err: FastifyError, req, reply) => {
        if (hasZodFastifySchemaValidationErrors(err)) {
            return reply.code(400).send(
                errorBody(
                    "VALIDATION_ERROR",
                    "Request validation failed",
                    err.validation.map((v) => ({
                        path: `${err.validationContext ?? ""}${v.instancePath}`,
                        message: v.message,
                    })),
                ),
            );
        }
        const domain: unknown = err;
        if (domain instanceof DomainError) {
            return reply.code(statusOf(domain)).send(errorBody(domain.code, domain.message, domain.details));
        }
        if (err.statusCode && err.statusCode < 500) {
            return reply.code(err.statusCode).send(errorBody(err.code ?? "BAD_REQUEST", err.message));
        }
        req.log.error({ err }, "unhandled error");
        return reply.code(500).send(errorBody("INTERNAL_ERROR", "Internal Server Error"));
    });

    app.setNotFoundHandler((req, reply) =>
        reply.code(404).send(errorBody("ROUTE_NOT_FOUND", `${req.method} ${req.url} not found`)),
    );
}
