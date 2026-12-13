/** Décision prise pour une URL. */
export type Verdict = "ALLOW" | "WARN" | "BLOCK";

/**
 * Un indice de risque. `critical` = preuve directe (flux de menaces, liste noire) :
 * bloque quel que soit le score.
 */
export type Signal = {
    source: string;
    code: string;
    score: number;
    detail?: string;
    critical?: boolean;
};

export type RiskThresholds = { warn: number; block: number };

export type RiskAssessment = { score: number; verdict: Verdict };

/** Score = somme des signaux, plafonnée à 100. */
export function assessRisk(signals: Signal[], thresholds: RiskThresholds): RiskAssessment {
    if (signals.some((s) => s.critical)) return { score: 100, verdict: "BLOCK" };
    const score = Math.min(
        100,
        signals.reduce((sum, s) => sum + Math.max(0, s.score), 0),
    );
    if (score >= thresholds.block) return { score, verdict: "BLOCK" };
    if (score >= thresholds.warn) return { score, verdict: "WARN" };
    return { score, verdict: "ALLOW" };
}

/** Garde un seul signal par (source, code, détail). */
export function dedupeSignals(signals: Signal[]): Signal[] {
    const seen = new Set<string>();
    return signals.filter((s) => {
        const key = `${s.source}|${s.code}|${s.detail ?? ""}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}
