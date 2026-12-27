export class DomainError extends Error {
    constructor(
        readonly code: string,
        message: string,
        readonly details?: unknown,
    ) {
        super(message);
        this.name = new.target.name;
    }
}

export class NotFoundError extends DomainError {
    constructor(resource: string) {
        super(`${resource.toUpperCase()}_NOT_FOUND`, `${resource} not found`);
    }
}

export class ConflictError extends DomainError {}

/** Données valides syntaxiquement mais refusées par une règle métier. */
export class BusinessRuleError extends DomainError {}

export type UnavailableReason = "expired" | "disabled" | "max_clicks" | "blocked";

export class LinkUnavailableError extends DomainError {
    constructor(readonly reason: UnavailableReason) {
        super("LINK_UNAVAILABLE", `Link unavailable (${reason})`, { reason });
    }
}

/** Destination jugée dangereuse au moment du clic. */
export class UrlBlockedError extends DomainError {
    constructor(
        readonly url: string,
        readonly score: number,
        readonly reasons: string[],
    ) {
        super("URL_BLOCKED", "Destination blocked for security reasons", { score, reasons });
    }
}

/** Identifiants absents ou invalides (401). */
export class UnauthorizedError extends DomainError {
    constructor(message = "Missing or invalid credentials") {
        super("UNAUTHORIZED", message);
    }
}

/** Authentifié, mais le rôle ne suffit pas (403). */
export class ForbiddenError extends DomainError {
    constructor(message = "Your role does not allow this action") {
        super("FORBIDDEN", message);
    }
}

/** Trop d'échecs de connexion depuis la même adresse (429). */
export class TooManyAttemptsError extends DomainError {
    constructor() {
        super("TOO_MANY_ATTEMPTS", "Too many failed attempts: wait a few minutes before trying again");
    }
}
