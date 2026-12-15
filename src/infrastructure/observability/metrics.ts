/**
 * Métriques au format texte Prometheus, sans dépendance : compteurs et histogrammes
 * étiquetés, en mémoire du processus. Chaque processus (API, workers) expose les siennes.
 */
type Labels = Record<string, string>;

const escape = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
const labelKey = (labels: Labels) =>
    Object.keys(labels)
        .sort()
        .map((k) => `${k}="${escape(labels[k]!)}"`)
        .join(",");

export class Counter {
    private readonly values = new Map<string, number>();
    constructor(readonly name: string, readonly help: string) {}

    inc(labels: Labels = {}, by = 1): void {
        const key = labelKey(labels);
        this.values.set(key, (this.values.get(key) ?? 0) + by);
    }

    render(): string {
        const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
        for (const [key, v] of this.values) lines.push(`${this.name}${key ? `{${key}}` : ""} ${v}`);
        return lines.join("\n");
    }
}

export class Histogram {
    private readonly series = new Map<string, { counts: number[]; sum: number; count: number }>();
    constructor(
        readonly name: string,
        readonly help: string,
        readonly buckets: number[] = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    ) {}

    observe(labels: Labels, value: number): void {
        const key = labelKey(labels);
        let s = this.series.get(key);
        if (!s) {
            s = { counts: this.buckets.map(() => 0), sum: 0, count: 0 };
            this.series.set(key, s);
        }
        this.buckets.forEach((b, i) => {
            if (value <= b) s!.counts[i]! += 1;
        });
        s.sum += value;
        s.count += 1;
    }

    render(): string {
        const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
        for (const [key, s] of this.series) {
            const sep = key ? `${key},` : "";
            this.buckets.forEach((b, i) => lines.push(`${this.name}_bucket{${sep}le="${b}"} ${s.counts[i]}`));
            lines.push(`${this.name}_bucket{${sep}le="+Inf"} ${s.count}`);
            lines.push(`${this.name}_sum${key ? `{${key}}` : ""} ${s.sum}`);
            lines.push(`${this.name}_count${key ? `{${key}}` : ""} ${s.count}`);
        }
        return lines.join("\n");
    }
}

export class Metrics {
    readonly httpRequests = new Counter("klio_http_requests_total", "HTTP requests by route, method and status");
    readonly httpDuration = new Histogram("klio_http_request_duration_seconds", "HTTP request duration by route");
    readonly redirects = new Counter("klio_redirects_total", "Short-link visits by outcome (redirect, warning, blocked, unavailable…)");
    readonly securityDecisions = new Counter("klio_security_decisions_total", "Click-time security decisions by action");
    readonly webhookDeliveries = new Counter("klio_webhook_deliveries_total", "Webhook delivery attempts by outcome");
    private readonly startedAt = Date.now();

    render(): string {
        const mem = process.memoryUsage();
        const process_ = [
            "# HELP klio_process_uptime_seconds Process uptime",
            "# TYPE klio_process_uptime_seconds gauge",
            `klio_process_uptime_seconds ${(Date.now() - this.startedAt) / 1000}`,
            "# HELP klio_process_resident_memory_bytes Resident memory",
            "# TYPE klio_process_resident_memory_bytes gauge",
            `klio_process_resident_memory_bytes ${mem.rss}`,
            "# HELP klio_process_heap_used_bytes Heap in use",
            "# TYPE klio_process_heap_used_bytes gauge",
            `klio_process_heap_used_bytes ${mem.heapUsed}`,
        ].join("\n");
        return [
            this.httpRequests.render(),
            this.httpDuration.render(),
            this.redirects.render(),
            this.securityDecisions.render(),
            this.webhookDeliveries.render(),
            process_,
        ].join("\n\n") + "\n";
    }
}
