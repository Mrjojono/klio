export const DEVICE_TYPES = ["mobile", "tablet", "desktop", "other"] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];

/** Une règle s'applique si toutes ses conditions renseignées correspondent. */
export type RoutingRule = {
    url: string;
    countries?: string[];
    devices?: DeviceType[];
    os?: string[];
};

export type Variant = { url: string; weight: number };

export type RoutingConfig = {
    rules?: RoutingRule[];
    variants?: Variant[];
};

export type VisitorContext = {
    countryCode: string | null;
    device: DeviceType;
    /** Clé d'OS normalisée : ios, android, windows, macos, linux, chromeos… */
    os: string | null;
};

export type Destination = { url: string; variant: string | null };

function matches(rule: RoutingRule, ctx: VisitorContext): boolean {
    if (rule.countries?.length) {
        if (!ctx.countryCode || !rule.countries.includes(ctx.countryCode.toUpperCase())) return false;
    }
    if (rule.devices?.length && !rule.devices.includes(ctx.device)) return false;
    if (rule.os?.length) {
        if (!ctx.os || !rule.os.includes(ctx.os.toLowerCase())) return false;
    }
    return true;
}

/**
 * Choisit la destination : première règle qui correspond, sinon tirage pondéré
 * entre les variantes A/B, sinon l'URL par défaut.
 */
export function resolveDestination(
    defaultUrl: string,
    routing: RoutingConfig | null,
    ctx: VisitorContext,
    random: () => number = Math.random,
): Destination {
    const rules = routing?.rules ?? [];
    for (const [i, rule] of rules.entries()) {
        if (matches(rule, ctx)) return { url: rule.url, variant: `rule:${i}` };
    }

    const variants = routing?.variants ?? [];
    const total = variants.reduce((sum, v) => sum + v.weight, 0);
    if (total > 0) {
        let pick = random() * total;
        for (const [i, v] of variants.entries()) {
            pick -= v.weight;
            if (pick < 0) return { url: v.url, variant: `variant:${i}` };
        }
        const last = variants.length - 1;
        return { url: variants[last]!.url, variant: `variant:${last}` };
    }

    return { url: defaultUrl, variant: null };
}

export function routingUrls(routing: RoutingConfig | null): string[] {
    return [
        ...(routing?.rules ?? []).map((r) => r.url),
        ...(routing?.variants ?? []).map((v) => v.url),
    ];
}
