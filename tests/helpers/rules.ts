import fixture from "../fixtures/detection-rules.json";
import { PlatformDetectionSchema } from "../../src/application/security/detectionSchemas";
import type { DetectionSource } from "../../src/application/security/SecurityPolicies";
import { EMPTY_WORKSPACE_DETECTION, type DetectionRules } from "../../src/domain/security/rules";

/**
 * Règles de détection des tests : mêmes valeurs que celles posées par la migration
 * (vérifié par tests/integration/detectionRules.test.ts).
 */
export const rules: DetectionRules = { ...PlatformDetectionSchema.parse(fixture), passwordWords: fixture.passwordWords };

/** Source de règles sans base : règles communes seules, aucun ajout de workspace. */
export const detection: DetectionSource = { current: () => rules, forWorkspace: async () => EMPTY_WORKSPACE_DETECTION };
