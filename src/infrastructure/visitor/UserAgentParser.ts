import { isbot } from "isbot";
import { UAParser } from "ua-parser-js";
import type { DeviceType } from "../../domain/routing";
import type { IUserAgentParser, ParsedUserAgent } from "../../domain/services";

function osKey(name: string | undefined): string | null {
    if (!name) return null;
    const n = name.toLowerCase();
    if (n === "ios") return "ios";
    if (n.includes("android")) return "android";
    if (n.includes("windows")) return "windows";
    if (n.includes("mac")) return "macos";
    if (n.includes("chrom")) return "chromeos";
    if (["linux", "ubuntu", "debian", "fedora", "arch", "mint", "gentoo", "suse", "redhat", "centos"].some((d) => n.includes(d))) {
        return "linux";
    }
    return n.replace(/\s+/g, "");
}

function deviceType(type: string | undefined, isBot: boolean): DeviceType {
    if (isBot) return "other";
    if (type === "mobile" || type === "wearable") return "mobile";
    if (type === "tablet") return "tablet";
    if (type === undefined) return "desktop";
    return "other";
}

export class UserAgentParser implements IUserAgentParser {
    parse(userAgent: string): ParsedUserAgent {
        const bot = userAgent === "" || userAgent === "unknown" || isbot(userAgent);
        const result = new UAParser(userAgent).getResult();
        const model = [result.device.vendor, result.device.model].filter(Boolean).join(" ");
        return {
            browser: result.browser.name ?? null,
            browserVersion: result.browser.major ?? null,
            os: result.os.name ?? null,
            osVersion: result.os.version ?? null,
            // « K » : modèle masqué par la réduction du User-Agent d'Android.
            deviceModel: model && result.device.model !== "K" ? model : null,
            osKey: osKey(result.os.name),
            device: deviceType(result.device.type, bot),
            isBot: bot,
        };
    }
}
