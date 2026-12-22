/**
 * Résumé HyperLogLog des visiteurs uniques. Les registres sont calculés et fusionnés en SQL
 * (fonction `visitor_sketch_entry`, colonnes `ClickDaily.*Sketch`) ; ici, l'estimation.
 */
export const SKETCH_REGISTERS = 2048;

const ALPHA = 0.7213 / (1 + 1.079 / SKETCH_REGISTERS);

/**
 * Nombre estimé de visiteurs distincts (erreur type d'environ 2,3 %, presque exact pour les
 * petits nombres).
 * @param filled registres non vides
 * @param inverseSum somme de 2^-rang sur ces registres
 */
export function estimateVisitors(filled: number, inverseSum: number): number {
    if (filled <= 0) return 0;
    const empty = SKETCH_REGISTERS - filled;
    const estimate = (ALPHA * SKETCH_REGISTERS ** 2) / (inverseSum + empty);
    if (estimate <= 2.5 * SKETCH_REGISTERS && empty > 0) {
        return Math.round(SKETCH_REGISTERS * Math.log(SKETCH_REGISTERS / empty));
    }
    return Math.round(estimate);
}
