/** Endroit où un QR code est posé (affiche, boutique, stand) : sa position est connue, pas déduite. */
export type QrPlace = {
    id: string;
    workspaceId: string;
    name: string;
    latitude: number;
    longitude: number;
    createdAt: Date;
};

export type QrPlaceInput = Pick<QrPlace, "name" | "latitude" | "longitude">;
/** `clicks` : clics humains de tous les liens du lieu, depuis leur création. */
export type QrPlaceWithCounts = QrPlace & { linkCount: number; clicks: number };

/** Écart entre la position donnée par une base et le lieu réel du QR code. */
export type SourceAccuracy = {
    /** « combined » : la position retenue par Klio. */
    source: string;
    /** « all », ou le type de réseau. */
    network: string;
    clicks: number;
    medianKm: number;
    p90Km: number;
    /** Part des clics situés à moins de 50 km du lieu réel. */
    within50Km: number;
};
