import { randomBytes, scrypt, timingSafeEqual, type BinaryLike } from "node:crypto";
import type { IPasswordHasher } from "../../domain/services";

const KEY_LENGTH = 32;

function derive(password: BinaryLike, salt: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) =>
        scrypt(password, salt, KEY_LENGTH, (err, key) => (err ? reject(err) : resolve(key))),
    );
}

/** Format stocké : `scrypt$<sel base64>$<clé base64>`. */
export class ScryptPasswordHasher implements IPasswordHasher {
    async hash(password: string): Promise<string> {
        const salt = randomBytes(16);
        const key = await derive(password, salt);
        return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
    }

    async verify(password: string, stored: string): Promise<boolean> {
        const [scheme, salt, key] = stored.split("$");
        if (scheme !== "scrypt" || !salt || !key) return false;
        const expected = Buffer.from(key, "base64");
        const actual = await derive(password, Buffer.from(salt, "base64"));
        return expected.length === actual.length && timingSafeEqual(expected, actual);
    }
}
