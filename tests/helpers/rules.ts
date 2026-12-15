import { loadDetectionRules } from "../../src/infrastructure/config/detectionRules";

/** Règles de détection livrées avec Klio (config/detection.json), comme en production. */
export const rules = loadDetectionRules();
