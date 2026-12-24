import { context, SpanStatusCode, trace, type Span } from "@opentelemetry/api";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { startServerSpan } from "../../infrastructure/observability/tracing";

/** Appels de surveillance, très fréquents et sans intérêt. */
const IGNORED = new Set(["/health", "/metrics"]);

/** Un span par requête ; les requêtes SQL qu'elle déclenche en sont les enfants. */
export function registerTracing(app: FastifyInstance): void {
    const spans = new WeakMap<FastifyRequest, Span>();
    const end = (req: FastifyRequest, status?: number) => {
        const span = spans.get(req);
        if (!span) return;
        spans.delete(req);
        if (status) span.setAttribute("http.response.status_code", status);
        if (status && status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
        span.end();
    };
    app.addHook("onRequest", (req, _reply, done) => {
        const route = req.routeOptions.url ?? "unmatched";
        if (IGNORED.has(route)) return done();
        const span = startServerSpan(req.method, route);
        spans.set(req, span);
        context.with(trace.setSpan(context.active(), span), done);
    });
    // La lecture du corps peut perdre le contexte : on le repose avant la validation et le traitement.
    app.addHook("preValidation", (req, _reply, done) => {
        const span = spans.get(req);
        if (span) context.with(trace.setSpan(context.active(), span), done);
        else done();
    });
    app.addHook("onError", async (req, _reply, error) => {
        spans.get(req)?.setAttribute("error.type", error.name);
    });
    app.addHook("onResponse", async (req, reply) => end(req, reply.statusCode));
    app.addHook("onRequestAbort", async (req) => end(req));
}
