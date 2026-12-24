/**
 * Traces OpenTelemetry (ADR-021), actives seulement si OTEL_EXPORTER_OTLP_ENDPOINT est défini.
 * Jamais d'IP, d'URL réelle, d'en-tête ni de message d'erreur : routes modèles et types seulement.
 */
import { context, SpanKind, SpanStatusCode, trace, type Attributes, type Span } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, SimpleSpanProcessor, TracerProvider, type SpanExporter } from "@opentelemetry/sdk-trace";
import { PrismaInstrumentation } from "@prisma/instrumentation";

const tracer = () => trace.getTracer("klio");

/** À appeler avant de créer le client Prisma. L'adresse et les en-têtes sont lus par l'exporteur. */
export function startTracing(options: { enabled: boolean; serviceName: string; exporter?: SpanExporter }) {
    if (!options.enabled) return { shutdown: async () => {} };
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    const provider = new TracerProvider({
        resource: resourceFromAttributes({ "service.name": options.serviceName }),
        spanProcessors: [
            options.exporter ? new SimpleSpanProcessor({ exporter: options.exporter }) : new BatchSpanProcessor({ exporter: new OTLPTraceExporter() }),
        ],
    });
    trace.setGlobalTracerProvider(provider);
    const prisma = new PrismaInstrumentation();
    return {
        /** Envoie ce qui reste avant l'arrêt ; un collecteur injoignable ne bloque pas. */
        shutdown: async () => {
            prisma.disable();
            await provider.shutdown().catch(() => {});
            trace.disable();
            context.disable();
        },
    };
}

export function startServerSpan(method: string, route: string): Span {
    return tracer().startSpan(`${method} ${route}`, { kind: SpanKind.SERVER, attributes: { "http.request.method": method, "http.route": route } });
}

/** Exécute `fn` dans un span ; une exception est notée par son type puis relancée. */
export async function withSpan<T>(name: string, attributes: Attributes, fn: () => Promise<T>): Promise<T> {
    return tracer().startActiveSpan(name, { kind: SpanKind.CONSUMER, attributes }, async (span) => {
        try {
            return await fn();
        } catch (err) {
            span.setAttribute("error.type", err instanceof Error ? err.name : "unknown");
            span.setStatus({ code: SpanStatusCode.ERROR });
            throw err;
        } finally {
            span.end();
        }
    });
}
