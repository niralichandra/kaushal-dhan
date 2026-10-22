// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @title KaushalCreditLedger
/// @notice Restricted-transfer ledger for Kaushal Credits (KSC).
/// @dev KSC is a platform utility credit, deliberately NOT an ERC-20: holders cannot transfer
///      credits themselves. Balances are keyed by opaque bytes32 account IDs (a hash of the
///      platform's random user ID) so no personal data is stored on-chain.
///      - ISSUER_ROLE issues new credits, bounded by a global issuance cap.
///      - OPERATOR_ROLE (granted to the TaskEscrow contract) moves credits between accounts.
///      - Every movement carries a unique reference ID; reusing one reverts, which makes
///        off-chain retries safe against double application.
contract KaushalCreditLedger is AccessControl, Pausable {
    bytes32 public constant ISSUER_ROLE = keccak256("ISSUER_ROLE");
    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");

    /// @dev Issuance kinds mirror the off-chain credit transaction types.
    uint8 public constant KIND_STARTER = 1;
    uint8 public constant KIND_ADMIN = 2;

    mapping(bytes32 account => uint256) private _balances;
    mapping(bytes32 ref => bool) public referenceUsed;

    uint256 public totalIssued;
    uint256 public issuanceCap;

    event CreditsIssued(bytes32 indexed account, uint256 amount, uint8 kind, bytes32 indexed ref);
    event CreditsMoved(bytes32 indexed from, bytes32 indexed to, uint256 amount, bytes32 indexed ref);
    event IssuanceCapChanged(uint256 previousCap, uint256 newCap);

    error ZeroAccount();
    error ZeroAmount();
    error SameAccount();
    error ReferenceAlreadyUsed(bytes32 ref);
    error IssuanceCapExceeded(uint256 requested, uint256 remaining);
    error InsufficientBalance(bytes32 account, uint256 balance, uint256 required);
    error InvalidKind(uint8 kind);
    error CapBelowIssued(uint256 cap, uint256 issued);

    constructor(address admin, uint256 initialCap) {
        if (admin == address(0)) revert ZeroAccount();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        issuanceCap = initialCap;
        emit IssuanceCapChanged(0, initialCap);
    }

    function balanceOf(bytes32 account) external view returns (uint256) {
        return _balances[account];
    }

    function issue(bytes32 account, uint256 amount, uint8 kind, bytes32 ref)
        external
        onlyRole(ISSUER_ROLE)
        whenNotPaused
    {
        if (account == bytes32(0)) revert ZeroAccount();
        if (amount == 0) revert ZeroAmount();
        if (kind != KIND_STARTER && kind != KIND_ADMIN) revert InvalidKind(kind);
        _useReference(ref);
        uint256 remaining = issuanceCap - totalIssued;
        if (amount > remaining) revert IssuanceCapExceeded(amount, remaining);

        totalIssued += amount;
        _balances[account] += amount;
        emit CreditsIssued(account, amount, kind, ref);
    }

    function move(bytes32 from, bytes32 to, uint256 amount, bytes32 ref)
        external
        onlyRole(OPERATOR_ROLE)
        whenNotPaused
    {
        if (from == bytes32(0) || to == bytes32(0)) revert ZeroAccount();
        if (from == to) revert SameAccount();
        if (amount == 0) revert ZeroAmount();
        _useReference(ref);
        uint256 balance = _balances[from];
        if (balance < amount) revert InsufficientBalance(from, balance, amount);

        unchecked {
            _balances[from] = balance - amount;
        }
        _balances[to] += amount;
        emit CreditsMoved(from, to, amount, ref);
    }

    function setIssuanceCap(uint256 newCap) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newCap < totalIssued) revert CapBelowIssued(newCap, totalIssued);
        emit IssuanceCapChanged(issuanceCap, newCap);
        issuanceCap = newCap;
    }

    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    function _useReference(bytes32 ref) private {
        if (referenceUsed[ref]) revert ReferenceAlreadyUsed(ref);
        referenceUsed[ref] = true;
    }
}
