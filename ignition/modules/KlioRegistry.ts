import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// owner : le Safe multisig (paramètre `owner`), anchorer : la clé ou le signataire du serveur Klio.
export default buildModule("KlioRegistryModule", (m) => {
    const deployer = m.getAccount(0);
    const owner = m.getParameter("owner", deployer);
    const anchorer = m.getParameter("anchorer", deployer);
    const registry = m.contract("KlioRegistry", [owner, anchorer]);
    return { registry };
});
