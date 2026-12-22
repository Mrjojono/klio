const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtmlText(value: string): string {
    return value.replace(/[&<>"']/g, (c) => ENTITIES[c]!);
}
