// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.10;

contract KlioRegistry {
    event HashAnchored(bytes32 indexed hash, string linkCode, uint256 timestamp);
    
    struct Anchor {
        bytes32 hash;
        string linkCode;
        uint256 timestamp;
    }

    Anchor[] public anchors;

    function anchorHash(bytes32 hash, string calldata linkCode) external {
        Anchor memory a = Anchor({
            hash: hash,
            linkCode: linkCode,
            timestamp: block.timestamp
        });

        anchors.push(a);
        emit HashAnchored(hash, linkCode, block.timestamp);
    }

    function getAnchor(uint256 index) external view returns (Anchor memory) {
        require(index < anchors.length, "Index out of bounds");
        return anchors[index];
    }

    function totalAnchors() external view returns (uint256) {
        return anchors.length;
    }
}
