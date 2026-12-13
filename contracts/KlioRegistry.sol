// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title KlioRegistry
/// @notice Horodate les racines Merkle des lots de Klio (clics et journal d'audit de sécurité).
///         Chaque feuille est une empreinte : aucune URL ni donnée personnelle n'est publiée.
///         N'importe qui peut vérifier qu'une feuille fait partie d'un lot ancré sans faire
///         confiance au serveur.
/// @dev Deux rôles :
///      - owner : froid, idéalement un Safe multisig ; ne fait qu'administrer les rôles ;
///      - anchorers : clés « chaudes » utilisées par les serveurs Klio, révocables à tout moment.
///      Une clé d'ancrage volée ne peut qu'ajouter des racines (jamais en retirer ni en modifier) :
///      Klio les détecte (RootAnchored émis par une adresse ou avec une racine inconnue) et
///      l'owner révoque la clé.
contract KlioRegistry {
    address public owner;
    address public pendingOwner;
    mapping(address => bool) public isAnchorer;

    /// @notice Horodatage (block.timestamp) de l'ancrage d'une racine, 0 si inconnue.
    mapping(bytes32 => uint256) public anchoredAt;
    /// @notice Adresse qui a ancré la racine.
    mapping(bytes32 => address) public anchoredBy;

    uint256 public totalAnchors;

    event RootAnchored(
        bytes32 indexed root,
        uint256 indexed index,
        address indexed anchorer,
        uint256 leafCount,
        uint256 timestamp
    );
    event AnchorerUpdated(address indexed account, bool enabled);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotOwner();
    error NotAnchorer();
    error NotPendingOwner();
    error ZeroAddress();
    error EmptyRoot();
    error AlreadyAnchored(bytes32 root);

    constructor(address initialOwner, address initialAnchorer) {
        if (initialOwner == address(0)) revert ZeroAddress();
        owner = initialOwner;
        emit OwnershipTransferred(address(0), initialOwner);
        if (initialAnchorer != address(0)) {
            isAnchorer[initialAnchorer] = true;
            emit AnchorerUpdated(initialAnchorer, true);
        }
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @notice Publie la racine d'un lot. Réservé aux anchorers.
    function anchorRoot(bytes32 root, uint256 leafCount) external {
        if (!isAnchorer[msg.sender]) revert NotAnchorer();
        if (root == bytes32(0)) revert EmptyRoot();
        if (anchoredAt[root] != 0) revert AlreadyAnchored(root);
        anchoredAt[root] = block.timestamp;
        anchoredBy[root] = msg.sender;
        emit RootAnchored(root, totalAnchors++, msg.sender, leafCount, block.timestamp);
    }

    /// @notice Vrai si `leaf` appartient à l'arbre de racine `root` et que cette racine est ancrée.
    /// @dev Hachage de paires triées, compatible OpenZeppelin MerkleProof.
    function verifyLeaf(bytes32 root, bytes32 leaf, bytes32[] calldata proof) external view returns (bool) {
        if (anchoredAt[root] == 0) return false;
        bytes32 computed = leaf;
        for (uint256 i = 0; i < proof.length; ++i) {
            bytes32 sibling = proof[i];
            computed = computed < sibling
                ? keccak256(abi.encodePacked(computed, sibling))
                : keccak256(abi.encodePacked(sibling, computed));
        }
        return computed == root;
    }

    /// @notice Active ou révoque une clé d'ancrage (rotation : ajouter la nouvelle, puis révoquer l'ancienne).
    function setAnchorer(address account, bool enabled) external onlyOwner {
        if (account == address(0)) revert ZeroAddress();
        isAnchorer[account] = enabled;
        emit AnchorerUpdated(account, enabled);
    }

    /// @notice Première étape du transfert : le nouveau propriétaire doit appeler acceptOwnership.
    ///         Évite de perdre le contrat en transférant vers une adresse erronée.
    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotPendingOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }
}
