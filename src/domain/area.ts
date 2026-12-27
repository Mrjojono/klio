/** Point [longitude, latitude]. */
export type LngLat = readonly [number, number];

/** Zone dessinée sur la carte : polygone fermé implicitement. */
export type Area = readonly LngLat[];

const POINT = /^-?\d{1,3}(\.\d{1,6})?,-?\d{1,2}(\.\d{1,6})?$/;
export const MAX_AREA_POINTS = 64;

/** « lng,lat;lng,lat;… » (3 à 64 points) ; null si le texte n'est pas une zone valide. */
export function parseArea(text: string): Area | null {
    const parts = text.split(";");
    if (parts.length < 3 || parts.length > MAX_AREA_POINTS || !parts.every((p) => POINT.test(p))) return null;
    const points = parts.map((p) => p.split(",").map(Number) as [number, number]);
    return points.every(([lng, lat]) => Math.abs(lng) <= 180 && Math.abs(lat) <= 90) ? points : null;
}

/** Le point est-il dans la zone ? (règle pair-impair) */
export function inArea([x, y]: LngLat, area: Area): boolean {
    let inside = false;
    for (let i = 0, j = area.length - 1; i < area.length; j = i++) {
        const [xi, yi] = area[i]!;
        const [xj, yj] = area[j]!;
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

const EARTH_KM = 6371;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Distance au sol. */
export function distanceKm([aLng, aLat]: LngLat, [bLng, bLat]: LngLat): number {
    const h = Math.sin(rad(bLat - aLat) / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLng - aLng) / 2) ** 2;
    return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}
