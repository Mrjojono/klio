import { BusinessRuleError } from "../../domain/errors";
import { isGuessable, MIN_PASSWORD_LENGTH } from "../../domain/passwordStrength";

/** Règle commune à tous les endroits où l'on choisit un mot de passe de compte. */
export class PasswordPolicy {
    /** `words` : mots courants, réglables en base avec les règles de détection. */
    constructor(private readonly words: () => string[]) {}

    check(password: string, account: { email: string; name?: string }) {
        if (password.length < MIN_PASSWORD_LENGTH) {
            throw new BusinessRuleError("WEAK_PASSWORD", `Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
        }
        if (isGuessable(password, this.words(), [account.email, account.name ?? ""])) {
            throw new BusinessRuleError("WEAK_PASSWORD", "This password is too easy to guess: avoid common words, your name and simple sequences, even with digits added");
        }
    }
}
