import { Resolver } from "node:dns/promises";
import type { IDnsTxtResolver } from "../../domain/services";

const MISSING = new Set(["ENOTFOUND", "ENODATA", "ENONAME", "NXDOMAIN"]);

/** TXT via le résolveur du système (ou des serveurs donnés), avec un délai court. */
export class NodeDnsTxtResolver implements IDnsTxtResolver {
    private readonly resolver: Resolver;

    constructor(servers: string[] = [], timeoutMs = 3_000) {
        this.resolver = new Resolver({ timeout: timeoutMs, tries: 2 });
        if (servers.length) this.resolver.setServers(servers);
    }

    async resolveTxt(name: string): Promise<string[]> {
        try {
            // Un enregistrement TXT peut être découpé en morceaux de 255 octets.
            return (await this.resolver.resolveTxt(name)).map((chunks) => chunks.join(""));
        } catch (err) {
            if (MISSING.has((err as NodeJS.ErrnoException).code ?? "")) return [];
            throw err;
        }
    }
}
