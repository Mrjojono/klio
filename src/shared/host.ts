/** Hôte d'une adresse : le chemin et la requête peuvent porter des jetons, on ne les montre pas. */
export function hostOf(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return "unknown host";
    }
}
