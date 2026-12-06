// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/// @title VoterRegistry
/// @notice The public list of verified, unique MicroVote voters.
/// @dev Each verified person gets one random voterId, bound to exactly one wallet at a time.
///      Only REGISTRAR_ROLE (the verification backend) writes; anyone can read.
///      No personal data lives here: voterIds are random, and jurisdictions are keccak256
///      hashes of public codes such as "US-CA-CD50".
contract VoterRegistry is AccessControl {
    bytes32 public constant REGISTRAR_ROLE = keccak256("REGISTRAR_ROLE");
    uint256 public constant MAX_JURISDICTIONS = 16;

    struct Voter {
        bytes32 voterId;
        uint64 expiresAt;
        bool active;
    }

    /// @dev Every wallet ever bound keeps its record, so a retired wallet can never be
    ///      handed to someone else.
    mapping(address wallet => Voter) private _voters;
    /// @dev The wallet each voterId is currently bound to.
    mapping(bytes32 voterId => address) private _walletOf;
    mapping(bytes32 voterId => bytes32[]) private _jurisdictionList;
    mapping(bytes32 voterId => mapping(bytes32 jurisdiction => bool)) private _inJurisdiction;

    /// @notice Number of voterIds ever issued.
    uint256 public voterCount;

    event VoterRegistered(bytes32 indexed voterId, address indexed wallet, bytes32[] jurisdictions, uint64 expiresAt);
    event JurisdictionsUpdated(bytes32 indexed voterId, bytes32[] jurisdictions);
    event VoterRenewed(bytes32 indexed voterId, uint64 expiresAt);
    event VoterRebound(bytes32 indexed voterId, address indexed oldWallet, address indexed newWallet);
    event VoterRevoked(bytes32 indexed voterId, address indexed wallet);
    event VoterReinstated(bytes32 indexed voterId, address indexed wallet);

    error ZeroAddress();
    error ZeroVoterId();
    error WalletAlreadyUsed(address wallet);
    error VoterIdAlreadyUsed(bytes32 voterId);
    error UnknownVoter(bytes32 voterId);
    error UnknownWallet(address wallet);
    error NotActive(address wallet);
    error AlreadyActive(address wallet);
    error NotCurrentWallet(address wallet);
    error ExpiryNotInFuture(uint64 expiresAt);
    error TooManyJurisdictions(uint256 count);
    error InvalidJurisdiction();
    error DuplicateJurisdiction(bytes32 jurisdiction);

    constructor(address admin, address registrar) {
        if (admin == address(0) || registrar == address(0)) revert ZeroAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(REGISTRAR_ROLE, registrar);
    }

    // ------------------------------------------------------------------ writes

    /// @notice Adds a newly verified person. Wallets and voterIds are single-use forever.
    function register(address wallet, bytes32 voterId, bytes32[] calldata jurisdictions, uint64 expiresAt)
        external
        onlyRole(REGISTRAR_ROLE)
    {
        if (wallet == address(0)) revert ZeroAddress();
        if (voterId == bytes32(0)) revert ZeroVoterId();
        if (_voters[wallet].voterId != bytes32(0)) revert WalletAlreadyUsed(wallet);
        if (_walletOf[voterId] != address(0)) revert VoterIdAlreadyUsed(voterId);
        if (expiresAt <= block.timestamp) revert ExpiryNotInFuture(expiresAt);

        _voters[wallet] = Voter({voterId: voterId, expiresAt: expiresAt, active: true});
        _walletOf[voterId] = wallet;
        _setJurisdictions(voterId, jurisdictions);
        voterCount += 1;

        emit VoterRegistered(voterId, wallet, jurisdictions, expiresAt);
    }

    /// @notice Replaces a voter's jurisdictions, for example after a verified move.
    function setJurisdictions(bytes32 voterId, bytes32[] calldata jurisdictions) external onlyRole(REGISTRAR_ROLE) {
        if (_walletOf[voterId] == address(0)) revert UnknownVoter(voterId);
        _setJurisdictions(voterId, jurisdictions);
        emit JurisdictionsUpdated(voterId, jurisdictions);
    }

    /// @notice Extends an active registration after a fresh ID check.
    function renew(bytes32 voterId, uint64 expiresAt) external onlyRole(REGISTRAR_ROLE) {
        address wallet = _walletOf[voterId];
        if (wallet == address(0)) revert UnknownVoter(voterId);
        if (!_voters[wallet].active) revert NotActive(wallet);
        if (expiresAt <= block.timestamp) revert ExpiryNotInFuture(expiresAt);

        _voters[wallet].expiresAt = expiresAt;
        emit VoterRenewed(voterId, expiresAt);
    }

    /// @notice Moves a voter to a new wallet (lost phone). The voterId moves with them,
    ///         so ballots already cast still count against the same person.
    function rebind(address oldWallet, address newWallet) external onlyRole(REGISTRAR_ROLE) {
        Voter memory voter = _voters[oldWallet];
        if (!voter.active) revert NotActive(oldWallet);
        if (newWallet == address(0)) revert ZeroAddress();
        if (_voters[newWallet].voterId != bytes32(0)) revert WalletAlreadyUsed(newWallet);

        _voters[oldWallet].active = false;
        _voters[newWallet] = Voter({voterId: voter.voterId, expiresAt: voter.expiresAt, active: true});
        _walletOf[voter.voterId] = newWallet;

        emit VoterRebound(voter.voterId, oldWallet, newWallet);
    }

    /// @notice Suspends a voter, for example after proven vote selling.
    function revoke(address wallet) external onlyRole(REGISTRAR_ROLE) {
        Voter storage voter = _voters[wallet];
        if (!voter.active) revert NotActive(wallet);

        voter.active = false;
        emit VoterRevoked(voter.voterId, wallet);
    }

    /// @notice Undoes a mistaken revocation without issuing a new voterId, which would
    ///         otherwise grant a second ballot in polls already voted in.
    function reinstate(address wallet) external onlyRole(REGISTRAR_ROLE) {
        Voter storage voter = _voters[wallet];
        if (voter.voterId == bytes32(0)) revert UnknownWallet(wallet);
        if (voter.active) revert AlreadyActive(wallet);
        if (_walletOf[voter.voterId] != wallet) revert NotCurrentWallet(wallet);

        voter.active = true;
        emit VoterReinstated(voter.voterId, wallet);
    }

    // ------------------------------------------------------------------- reads

    /// @notice True when `wallet` may vote in polls for `jurisdiction` right now.
    function isEligible(address wallet, bytes32 jurisdiction) external view returns (bool) {
        return _eligibleVoterId(wallet, jurisdiction) != bytes32(0);
    }

    /// @notice The voterId if `wallet` may vote in `jurisdiction` right now, otherwise zero.
    function eligibleVoterId(address wallet, bytes32 jurisdiction) external view returns (bytes32) {
        return _eligibleVoterId(wallet, jurisdiction);
    }

    /// @notice The voterId ever bound to `wallet` (also for retired wallets; check `voterOf().active`).
    function voterIdOf(address wallet) external view returns (bytes32) {
        return _voters[wallet].voterId;
    }

    function voterOf(address wallet) external view returns (Voter memory) {
        return _voters[wallet];
    }

    function walletOf(bytes32 voterId) external view returns (address) {
        return _walletOf[voterId];
    }

    function jurisdictionsOf(bytes32 voterId) external view returns (bytes32[] memory) {
        return _jurisdictionList[voterId];
    }

    // ---------------------------------------------------------------- internal

    function _eligibleVoterId(address wallet, bytes32 jurisdiction) private view returns (bytes32) {
        Voter memory voter = _voters[wallet];
        if (!voter.active || voter.expiresAt <= block.timestamp || !_inJurisdiction[voter.voterId][jurisdiction]) {
            return bytes32(0);
        }
        return voter.voterId;
    }

    function _setJurisdictions(bytes32 voterId, bytes32[] calldata jurisdictions) private {
        uint256 count = jurisdictions.length;
        if (count > MAX_JURISDICTIONS) revert TooManyJurisdictions(count);

        bytes32[] storage current = _jurisdictionList[voterId];
        for (uint256 i = 0; i < current.length; ++i) {
            _inJurisdiction[voterId][current[i]] = false;
        }
        delete _jurisdictionList[voterId];

        for (uint256 i = 0; i < count; ++i) {
            bytes32 jurisdiction = jurisdictions[i];
            if (jurisdiction == bytes32(0)) revert InvalidJurisdiction();
            if (_inJurisdiction[voterId][jurisdiction]) revert DuplicateJurisdiction(jurisdiction);
            _inJurisdiction[voterId][jurisdiction] = true;
            _jurisdictionList[voterId].push(jurisdiction);
        }
    }
}
