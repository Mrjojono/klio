import { describe, expect, it } from "bun:test";
import { WatchRegistryUseCase } from "../../src/application/anchors/WatchRegistry";
import { SecurityAlerts } from "../../src/application/security/SecurityAlerts";
import type { Anchor } from "../../src/domain/entities/Anchor";
import type { IAnchorRepository } from "../../src/domain/repositories";
import type { IRegistryMonitor, IStateStore, JobMap, RegistryEvent, RegistryRoles } from "../../src/domain/services";
import { RecordingJobs, silentLogger } from "../helpers/fakes";

const KLIO = "0x00000000000000000000000000000000000000A1";
const OTHER_KLIO = "0x00000000000000000000000000000000000000A2";
const ATTACKER = "0x0000000000000000000000000000000000000BAD";
const SAFE = "0x0000000000000000000000000000000000005AFE";
const root = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as `0x${string}`;

class FakeMonitor implements IRegistryMonitor {
    readonly chainId = 31337;
    readonly contractAddress = "0x00000000000000000000000000000000000000C0";
    readonly anchorerAddress = KLIO;
    latest = 100n;
    log: RegistryEvent[] = [];
    rolesValue: RegistryRoles = { owner: SAFE, pendingOwner: null, anchorer: KLIO, anchorerEnabled: true };
    ranges: [bigint, bigint][] = [];

    async latestBlock() {
        return this.latest;
    }
    async events(from: bigint, to: bigint) {
        this.ranges.push([from, to]);
        return this.log.filter((e) => e.blockNumber >= from && e.blockNumber <= to);
    }
    async roles() {
        return this.rolesValue;
    }
    anchored(block: bigint, r: `0x${string}`, anchorer: string): void {
        this.log.push({ type: "RootAnchored", blockNumber: block, txHash: `0xtx${block}`, logIndex: 0, root: r, index: 0n, anchorer, leafCount: 3n, timestamp: 0n });
    }
}

class MemoryState implements IStateStore {
    data = new Map<string, string>();
    async get(k: string) {
        return this.data.get(k) ?? null;
    }
    async set(k: string, v: string) {
        this.data.set(k, v);
    }
}

function setup(knownRoots: string[] = []) {
    const monitor = new FakeMonitor();
    const jobs = new RecordingJobs();
    const anchors = { findByRoot: async (r: string) => (knownRoots.includes(r) ? ({ id: "a" } as Anchor) : null) } as unknown as IAnchorRepository;
    const watch = new WatchRegistryUseCase(monitor, anchors, new MemoryState(), new SecurityAlerts(jobs, true, silentLogger), silentLogger, {
        trustedAnchorers: [OTHER_KLIO],
        fromBlock: 0n,
        chunkSize: 40,
    });
    const alertTypes = () => jobs.jobs.map((j) => (j.payload as JobMap["security.alert"]).type);
    return { monitor, watch, alertTypes, jobs };
}

describe("surveillance du contrat d'ancrage", () => {
    it("ignore les ancrages de Klio connus et des instances de confiance", async () => {
        const { monitor, watch, alertTypes } = setup([root(1)]);
        monitor.anchored(10n, root(1), KLIO);
        monitor.anchored(20n, root(2), OTHER_KLIO.toLowerCase());
        const result = await watch.execute();
        expect(result.events).toBe(2);
        expect(alertTypes()).toEqual([]);
    });

    it("alerte sur un émetteur étranger et sur une racine inconnue signée par la clé de Klio", async () => {
        const { monitor, watch, alertTypes, jobs } = setup([root(1)]);
        monitor.anchored(10n, root(9), ATTACKER);
        monitor.anchored(60n, root(8), KLIO);
        await watch.execute();
        expect(alertTypes()).toEqual(["registry.foreign_anchorer", "registry.unknown_root"]);
        expect((jobs.jobs[0]!.payload as JobMap["security.alert"]).data).toMatchObject({ anchorer: ATTACKER, root: root(9), txHash: "0xtx10" });
    });

    it("signale tout changement de rôles", async () => {
        const { monitor, watch, alertTypes } = setup();
        monitor.log.push({ type: "AnchorerUpdated", blockNumber: 5n, txHash: "0x1", logIndex: 0, account: ATTACKER, enabled: true });
        monitor.log.push({ type: "OwnershipTransferStarted", blockNumber: 6n, txHash: "0x2", logIndex: 0, previousOwner: SAFE, newOwner: ATTACKER });
        await watch.execute();
        expect(alertTypes()).toEqual(["registry.roles_changed", "registry.roles_changed"]);
    });

    it("avance par morceaux et reprend au curseur", async () => {
        const { monitor, watch, alertTypes } = setup();
        await watch.execute();
        expect(monitor.ranges).toEqual([[0n, 39n], [40n, 79n], [80n, 100n]]);

        monitor.anchored(50n, root(7), ATTACKER); // déjà parcouru : n'est pas relu
        monitor.latest = 130n;
        monitor.anchored(120n, root(6), ATTACKER);
        const second = await watch.execute();
        expect(second.fromBlock).toBe("101");
        expect(alertTypes()).toEqual(["registry.foreign_anchorer"]);
    });

    it("alerte une seule fois quand la clé de Klio est révoquée, puis à nouveau après réactivation", async () => {
        const { monitor, watch, alertTypes } = setup();
        monitor.rolesValue = { ...monitor.rolesValue, anchorerEnabled: false };
        await watch.execute();
        await watch.execute();
        expect(alertTypes()).toEqual(["registry.anchorer_revoked"]);
        monitor.rolesValue = { ...monitor.rolesValue, anchorerEnabled: true };
        await watch.execute();
        monitor.rolesValue = { ...monitor.rolesValue, anchorerEnabled: false };
        await watch.execute();
        expect(alertTypes()).toEqual(["registry.anchorer_revoked", "registry.anchorer_revoked"]);
    });
});

describe("surveillance du contrat : déploiement", () => {
    it("n'alerte pas sur les rôles posés par le constructeur", async () => {
        const { monitor, watch, alertTypes } = setup();
        const zero = "0x0000000000000000000000000000000000000000";
        monitor.log.push({ type: "OwnershipTransferred", blockNumber: 1n, txHash: "0xdeploy", logIndex: 0, previousOwner: zero, newOwner: SAFE });
        monitor.log.push({ type: "AnchorerUpdated", blockNumber: 1n, txHash: "0xdeploy", logIndex: 1, account: KLIO, enabled: true });
        monitor.log.push({ type: "AnchorerUpdated", blockNumber: 2n, txHash: "0xlater", logIndex: 0, account: ATTACKER, enabled: true });
        await watch.execute();
        expect(alertTypes()).toEqual(["registry.roles_changed"]);
    });
});
