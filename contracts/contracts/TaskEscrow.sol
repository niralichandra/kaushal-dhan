// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {KaushalCreditLedger} from "./KaushalCreditLedger.sol";

/// @title TaskEscrow
/// @notice Holds Kaushal Credits for a task until it is released to the provider or refunded.
/// @dev The contract does not judge work quality. The platform backend (OPERATOR_ROLE) applies
///      the client's acceptance or a cancellation; disputes are settled by a human arbiter
///      (ARBITER_ROLE). Each escrow can settle exactly once.
contract TaskEscrow is AccessControl, ReentrancyGuard {
    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");
    bytes32 public constant ARBITER_ROLE = keccak256("ARBITER_ROLE");

    /// @notice Ledger account that holds all reserved credits.
    bytes32 public constant ESCROW_ACCOUNT = keccak256("kaushal:escrow");

    enum Status {
        None,
        Held,
        Released,
        Refunded
    }

    struct Escrow {
        bytes32 client;
        bytes32 provider;
        uint256 amount;
        Status status;
    }

    KaushalCreditLedger public immutable ledger;
    mapping(bytes32 taskId => Escrow) private _escrows;

    event EscrowCreated(bytes32 indexed taskId, bytes32 indexed client, bytes32 indexed provider, uint256 amount);
    event EscrowReleased(bytes32 indexed taskId, bytes32 indexed provider, uint256 amount, bool viaDispute);
    event EscrowRefunded(bytes32 indexed taskId, bytes32 indexed client, uint256 amount, bool viaDispute);

    error EscrowExists(bytes32 taskId);
    error EscrowNotHeld(bytes32 taskId, Status status);
    error InvalidParties();
    error ZeroAmount();

    constructor(address admin, KaushalCreditLedger ledger_) {
        if (admin == address(0) || address(ledger_) == address(0)) revert InvalidParties();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        ledger = ledger_;
    }

    function getEscrow(bytes32 taskId) external view returns (Escrow memory) {
        return _escrows[taskId];
    }

    function createEscrow(bytes32 taskId, bytes32 client, bytes32 provider, uint256 amount)
        external
        onlyRole(OPERATOR_ROLE)
        nonReentrant
    {
        if (_escrows[taskId].status != Status.None) revert EscrowExists(taskId);
        if (
            client == bytes32(0) || provider == bytes32(0) || client == provider || client == ESCROW_ACCOUNT
                || provider == ESCROW_ACCOUNT
        ) revert InvalidParties();
        if (amount == 0) revert ZeroAmount();

        // Effects before the external call to the ledger.
        _escrows[taskId] = Escrow({client: client, provider: provider, amount: amount, status: Status.Held});
        ledger.move(client, ESCROW_ACCOUNT, amount, _ref(taskId, "reserve"));
        emit EscrowCreated(taskId, client, provider, amount);
    }

    function release(bytes32 taskId) external onlyRole(OPERATOR_ROLE) nonReentrant {
        _release(taskId, false);
    }

    function refund(bytes32 taskId) external onlyRole(OPERATOR_ROLE) nonReentrant {
        _refund(taskId, false);
    }

    /// @notice Settle a disputed task after human review.
    function resolveDispute(bytes32 taskId, bool releaseToProvider) external onlyRole(ARBITER_ROLE) nonReentrant {
        if (releaseToProvider) {
            _release(taskId, true);
        } else {
            _refund(taskId, true);
        }
    }

    function _release(bytes32 taskId, bool viaDispute) private {
        Escrow storage e = _requireHeld(taskId);
        e.status = Status.Released;
        ledger.move(ESCROW_ACCOUNT, e.provider, e.amount, _ref(taskId, "release"));
        emit EscrowReleased(taskId, e.provider, e.amount, viaDispute);
    }

    function _refund(bytes32 taskId, bool viaDispute) private {
        Escrow storage e = _requireHeld(taskId);
        e.status = Status.Refunded;
        ledger.move(ESCROW_ACCOUNT, e.client, e.amount, _ref(taskId, "refund"));
        emit EscrowRefunded(taskId, e.client, e.amount, viaDispute);
    }

    function _requireHeld(bytes32 taskId) private view returns (Escrow storage e) {
        e = _escrows[taskId];
        if (e.status != Status.Held) revert EscrowNotHeld(taskId, e.status);
    }

    function _ref(bytes32 taskId, string memory action) private pure returns (bytes32) {
        return keccak256(abi.encodePacked("kaushal:escrow:", action, ":", taskId));
    }
}
