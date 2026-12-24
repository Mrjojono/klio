/** Montant en unité mineure de sa devise (centimes pour l'euro, francs pour le XOF). */
export function formatAmount(amount: number, currency: string | null): string {
    if (!currency) return `${(amount / 100).toFixed(2)}`;
    try {
        const format = new Intl.NumberFormat("en", { style: "currency", currency });
        return format.format(amount / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
    } catch {
        return `${amount / 100} ${currency}`;
    }
}
