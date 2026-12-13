// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {KlioRegistry} from "./KlioRegistry.sol";

contract KlioRegistryTest is Test {
    KlioRegistry registry;

    address constant SAFE = address(0x5AFE);
    address constant HOT = address(0xA11CE);
    address constant NEXT_HOT = address(0xB0B);

    bytes32 constant A = keccak256("click-a");
    bytes32 constant B = keccak256("click-b");
    bytes32 constant C = keccak256("click-c");

    event RootAnchored(bytes32 indexed root, uint256 indexed index, address indexed anchorer, uint256 leafCount, uint256 timestamp);

    function setUp() public {
        registry = new KlioRegistry(SAFE, HOT);
    }

    function hashPair(bytes32 x, bytes32 y) internal pure returns (bytes32) {
        return x < y ? keccak256(abi.encodePacked(x, y)) : keccak256(abi.encodePacked(y, x));
    }

    function test_AnchorsRoot() public {
        vm.expectEmit(true, true, true, true);
        emit RootAnchored(A, 0, HOT, 1, block.timestamp);
        vm.prank(HOT);
        registry.anchorRoot(A, 1);
        require(registry.anchoredAt(A) == block.timestamp, "timestamp not stored");
        require(registry.anchoredBy(A) == HOT, "anchorer not stored");
        require(registry.totalAnchors() == 1, "counter not incremented");
    }

    function test_RevertWhen_NotAnchorer() public {
        vm.prank(address(0xBEEF));
        vm.expectRevert(KlioRegistry.NotAnchorer.selector);
        registry.anchorRoot(A, 1);
    }

    /// L'owner (multisig) administre mais n'ancre pas.
    function test_RevertWhen_OwnerAnchors() public {
        vm.prank(SAFE);
        vm.expectRevert(KlioRegistry.NotAnchorer.selector);
        registry.anchorRoot(A, 1);
    }

    function test_RevertWhen_AnchoredTwice() public {
        vm.startPrank(HOT);
        registry.anchorRoot(A, 1);
        vm.expectRevert(abi.encodeWithSelector(KlioRegistry.AlreadyAnchored.selector, A));
        registry.anchorRoot(A, 1);
        vm.stopPrank();
    }

    function test_RevertWhen_EmptyRoot() public {
        vm.prank(HOT);
        vm.expectRevert(KlioRegistry.EmptyRoot.selector);
        registry.anchorRoot(bytes32(0), 0);
    }

    function test_RevertWhen_ZeroOwner() public {
        vm.expectRevert(KlioRegistry.ZeroAddress.selector);
        new KlioRegistry(address(0), HOT);
    }

    /// Arbre à 3 feuilles : C sans frère remonte tel quel.
    function test_VerifiesProofs() public {
        bytes32 ab = hashPair(A, B);
        bytes32 root = hashPair(ab, C);
        vm.prank(HOT);
        registry.anchorRoot(root, 3);

        bytes32[] memory proofA = new bytes32[](2);
        proofA[0] = B;
        proofA[1] = C;
        require(registry.verifyLeaf(root, A, proofA), "proof A rejected");

        bytes32[] memory proofC = new bytes32[](1);
        proofC[0] = ab;
        require(registry.verifyLeaf(root, C, proofC), "proof C rejected");

        require(!registry.verifyLeaf(root, keccak256("forged"), proofA), "forged leaf accepted");
    }

    function test_RejectsUnanchoredRoot() public view {
        bytes32[] memory proof = new bytes32[](0);
        require(!registry.verifyLeaf(A, A, proof), "unanchored root accepted");
    }

    /// Rotation : la nouvelle clé est ajoutée, l'ancienne révoquée ; les racines passées restent valides.
    function test_RotatesAnchorerKey() public {
        vm.prank(HOT);
        registry.anchorRoot(A, 1);

        vm.startPrank(SAFE);
        registry.setAnchorer(NEXT_HOT, true);
        registry.setAnchorer(HOT, false);
        vm.stopPrank();

        vm.prank(HOT);
        vm.expectRevert(KlioRegistry.NotAnchorer.selector);
        registry.anchorRoot(B, 1);

        vm.prank(NEXT_HOT);
        registry.anchorRoot(B, 1);
        require(registry.anchoredAt(A) != 0, "past root lost");
    }

    function test_RevertWhen_NonOwnerSetsAnchorer() public {
        vm.prank(HOT);
        vm.expectRevert(KlioRegistry.NotOwner.selector);
        registry.setAnchorer(address(0xBEEF), true);
    }

    function test_TwoStepOwnershipTransfer() public {
        address next = address(0x5AFE2);
        vm.prank(SAFE);
        registry.transferOwnership(next);
        require(registry.owner() == SAFE, "owner changed before acceptance");

        vm.prank(address(0xBEEF));
        vm.expectRevert(KlioRegistry.NotPendingOwner.selector);
        registry.acceptOwnership();

        vm.prank(next);
        registry.acceptOwnership();
        require(registry.owner() == next, "owner not updated");
        require(registry.pendingOwner() == address(0), "pending not cleared");

        vm.prank(SAFE);
        vm.expectRevert(KlioRegistry.NotOwner.selector);
        registry.setAnchorer(HOT, false);
    }
}
