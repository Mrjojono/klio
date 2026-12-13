import type { IAnchorRepository } from "../../domain/repositories";
import type { IRegistryMonitor, IStateStore, Logger, RegistryEvent, SecurityAlertType } from "../../domain/services";
import type { AuditLog } from "../audit/AuditLog";
import type { SecurityAlerts } from "../security/SecurityAlerts";

export type WatchOptions = {
    /** Adresses d'ancrage légitimes en plus de celle de ce serveur (autres instances). */
    trustedAnchorers: string[];
    /** Point de départ de la première surveillance (bloc de déploiement). */
    fromBlock?: bigint;
    /** Sans fromBlock : nombre de blocs relus au premier lancement. */
    initialLookback?: bigint;
    chunkSize: number;
};

export type WatchResult = {
    fromBlock: string | null;
    toBlock: string;
    events: number;
    alerts: { type: SecurityAlertType; txHash?: string }[];
};

/**
 * Surveille le contrat : toute racine ancrée par une adresse inconnue, ou par la clé de
 * Klio mais absente de sa base (clé volée), et tout changement de rôles déclenche une
 * alerte. La clé d'ancrage peut alors être révoquée par l'owner (multisig).
 */
export class WatchRegistryUseCase {
    private readonly trusted: Set<string>;

    constructor(
        private readonly monitor: IRegistryMonitor,
        private readonly anchors: IAnchorRepository,
        private readonly state: IStateStore,
        private readonly alerts: SecurityAlerts,
        private readonly logger: Logger,
        private readonly options: WatchOptions,
        private readonly audit: AuditLog | null = null,
    ) {
        this.trusted = new Set(options.trustedAnchorers.map((a) => a.toLowerCase()));
    }

    private key(name: string) {
        return `klio:registry:${this.monitor.chainId}:${this.monitor.contractAddress.toLowerCase()}:${name}`;
    }

    async execute(): Promise<WatchResult> {
        const result: WatchResult = { fromBlock: null, toBlock: "0", events: 0, alerts: [] };
        await this.checkRoles(result);

        const latest = await this.monitor.latestBlock();
        result.toBlock = latest.toString();
        const cursor = await this.state.get(this.key("cursor"));
        let from = cursor
            ? BigInt(cursor) + 1n
            : (this.options.fromBlock ?? bigMax(0n, latest - (this.options.initialLookback ?? 10_000n)));
        if (from > latest) return result;
        result.fromBlock = from.toString();

        const chunk = BigInt(this.options.chunkSize);
        while (from <= latest) {
            const to = bigMin(latest, from + chunk - 1n);
            const events = await this.monitor.events(from, to);
            // Les rôles initiaux posés par le constructeur ne sont pas des changements.
            const deployTxs = new Set(
                events
                    .filter((e) => e.type === "OwnershipTransferred" && BigInt(e.previousOwner) === 0n)
                    .map((e) => e.txHash),
            );
            for (const event of events) {
                if (event.type !== "RootAnchored" && deployTxs.has(event.txHash)) continue;
                await this.inspect(event, result);
            }
            result.events += events.length;
            // Curseur avancé seulement après traitement : un crash relit le morceau.
            await this.state.set(this.key("cursor"), to.toString());
            from = to + 1n;
        }
        return result;
    }

    private async inspect(event: RegistryEvent, result: WatchResult) {
        const where = { txHash: event.txHash, blockNumber: event.blockNumber.toString() };
        if (event.type === "RootAnchored") {
            const anchorer = event.anchorer.toLowerCase();
            const self = anchorer === this.monitor.anchorerAddress.toLowerCase();
            if (!self && !this.trusted.has(anchorer)) {
                await this.raise(result, "registry.foreign_anchorer", {
                    ...where,
                    root: event.root,
                    anchorer: event.anchorer,
                    leafCount: event.leafCount.toString(),
                    action: "Révoquer cette adresse avec setAnchorer(adresse, false) depuis le multisig.",
                });
            } else if (self && !(await this.anchors.findByRoot(event.root))) {
                await this.raise(result, "registry.unknown_root", {
                    ...where,
                    root: event.root,
                    anchorer: event.anchorer,
                    leafCount: event.leafCount.toString(),
                    action: "La clé d'ancrage de Klio a publié une racine inconnue : clé probablement compromise, la faire tourner.",
                });
            }
            return;
        }
        // Tout changement de rôles est signalé, même légitime : il doit être attendu.
        const { blockNumber: _b, txHash: _t, logIndex: _l, ...details } = event;
        await this.raise(result, "registry.roles_changed", { ...where, ...details });
    }

    private async checkRoles(result: WatchResult) {
        const roles = await this.monitor.roles();
        const flag = this.key("revoked");
        const wasRevoked = (await this.state.get(flag)) === "1";
        if (!roles.anchorerEnabled && !wasRevoked) {
            await this.raise(result, "registry.anchorer_revoked", {
                anchorer: roles.anchorer,
                owner: roles.owner,
                action: "Les ancrages échoueront : configurer une nouvelle clé autorisée par le multisig.",
            });
        }
        if (roles.anchorerEnabled === wasRevoked) await this.state.set(flag, roles.anchorerEnabled ? "0" : "1");
    }

    private async raise(result: WatchResult, type: SecurityAlertType, data: Record<string, unknown>) {
        const payload = { chainId: this.monitor.chainId, contract: this.monitor.contractAddress, ...data };
        this.logger.warn(payload, `registry alert: ${type}`);
        result.alerts.push({ type, txHash: data.txHash as string | undefined });
        await this.alerts.emit(type, payload);
        await this.audit?.record("registry.alert", { type: "registry", id: this.monitor.contractAddress }, { alert: type, ...payload });
    }
}

const bigMax = (a: bigint, b: bigint) => (a > b ? a : b);
const bigMin = (a: bigint, b: bigint) => (a < b ? a : b);
