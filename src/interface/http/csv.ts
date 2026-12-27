/** Cellule CSV : échappement, et neutralisation des formules (injection dans Excel/Sheets). */
export function csvCell(value: unknown): string {
    if (value === null || value === undefined) return "";
    // Un nombre n'est pas une formule : -0.2 reste -0.2.
    if (typeof value === "number") return String(value);
    const s = value instanceof Date ? value.toISOString() : Array.isArray(value) ? value.join("|") : String(value);
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export const csvLine = (values: unknown[]) => `${values.map(csvCell).join(",")}\n`;
