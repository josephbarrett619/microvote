// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {VoterRegistry} from "./VoterRegistry.sol";

/// @title PollManager
/// @notice Creates advisory polls, checks every ballot against the VoterRegistry and keeps
///         the public tally.
/// @dev Ballots are public and final. Each voterId gets one ballot per poll, so moving to a
///      new wallet never grants a second one. Voters can submit ballots themselves
///      (castVote) or sign them for a gas-paying relayer (castVoteBySig, EIP-712; both
///      regular wallets and ERC-1271 smart wallets).
///      The off-chain mirror of these rules lives in server/src/core/ballot.ts; keep them in sync.
contract PollManager is AccessControl, EIP712 {
    bytes32 public constant POLL_CREATOR_ROLE = keccak256("POLL_CREATOR_ROLE");
    bytes32 public constant BALLOT_TYPEHASH =
        keccak256("Ballot(uint256 pollId,uint32[] votes,address voter,uint256 deadline)");
    uint8 public constant MIN_OPTIONS = 2;
    uint8 public constant MAX_OPTIONS = 16;

    enum Mode {
        OnePersonOneVote,
        Quadratic
    }

    struct PollConfig {
        string metadataURI;
        bytes32 jurisdiction;
        uint8 optionCount;
        Mode mode;
        uint32 creditsPerVoter;
        uint64 opensAt;
        uint64 closesAt;
    }

    struct Poll {
        bytes32 jurisdiction;
        uint64 opensAt;
        uint64 closesAt;
        uint32 creditsPerVoter;
        uint32 ballotCount;
        uint8 optionCount;
        Mode mode;
        string metadataURI;
    }

    VoterRegistry public immutable registry;
    uint256 public pollCount;

    mapping(uint256 pollId => Poll) private _polls;
    mapping(uint256 pollId => uint256[]) private _tally;
    mapping(uint256 pollId => mapping(bytes32 voterId => bool)) private _hasVoted;

    event PollCreated(uint256 indexed pollId, bytes32 indexed jurisdiction, PollConfig config);
    event VoteCast(uint256 indexed pollId, bytes32 indexed voterId, address indexed wallet, uint32[] votes);

    error ZeroAddress();
    error InvalidOptionCount(uint8 optionCount);
    error InvalidJurisdiction();
    error InvalidSchedule(uint64 opensAt, uint64 closesAt);
    error InvalidCredits(uint32 creditsPerVoter);
    error UnknownPoll(uint256 pollId);
    error PollNotOpen(uint256 pollId);
    error PollClosed(uint256 pollId);
    error NotEligible(address voter);
    error AlreadyVoted(uint256 pollId, bytes32 voterId);
    error WrongOptionCount(uint256 given, uint256 expected);
    error InvalidAllocation();
    error OverBudget(uint256 spent, uint256 budget);
    error SignatureExpired(uint256 deadline);
    error InvalidSignature(address voter);

    constructor(address admin, address pollCreator, VoterRegistry registry_) EIP712("MicroVote", "1") {
        if (admin == address(0) || pollCreator == address(0) || address(registry_) == address(0)) {
            revert ZeroAddress();
        }
        registry = registry_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(POLL_CREATOR_ROLE, pollCreator);
    }

    // ------------------------------------------------------------------- polls

    /// @notice Opens a new poll. One-person-one-vote polls take zero credits; quadratic polls
    ///         give every voter the same `creditsPerVoter`.
    function createPoll(PollConfig calldata config) external onlyRole(POLL_CREATOR_ROLE) returns (uint256 pollId) {
        if (config.optionCount < MIN_OPTIONS || config.optionCount > MAX_OPTIONS) {
            revert InvalidOptionCount(config.optionCount);
        }
        if (config.jurisdiction == bytes32(0)) revert InvalidJurisdiction();
        if (config.closesAt <= config.opensAt || config.closesAt <= block.timestamp) {
            revert InvalidSchedule(config.opensAt, config.closesAt);
        }
        bool quadratic = config.mode == Mode.Quadratic;
        if (quadratic ? config.creditsPerVoter == 0 : config.creditsPerVoter != 0) {
            revert InvalidCredits(config.creditsPerVoter);
        }

        pollId = ++pollCount;
        Poll storage poll = _polls[pollId];
        poll.jurisdiction = config.jurisdiction;
        poll.opensAt = config.opensAt;
        poll.closesAt = config.closesAt;
        poll.creditsPerVoter = config.creditsPerVoter;
        poll.optionCount = config.optionCount;
        poll.mode = config.mode;
        poll.metadataURI = config.metadataURI;
        _tally[pollId] = new uint256[](config.optionCount);

        emit PollCreated(pollId, config.jurisdiction, config);
    }

    // ----------------------------------------------------------------- ballots

    /// @notice Casts the caller's ballot. `votes` holds one entry per option.
    function castVote(uint256 pollId, uint32[] calldata votes) external {
        _cast(pollId, msg.sender, votes);
    }

    /// @notice Casts a ballot the voter signed, so a relayer can pay the gas. The relayer
    ///         can't change the ballot or attribute it to anyone else.
    function castVoteBySig(
        uint256 pollId,
        uint32[] calldata votes,
        address voter,
        uint256 deadline,
        bytes calldata signature
    ) external {
        if (block.timestamp > deadline) revert SignatureExpired(deadline);
        bytes32 digest = ballotDigest(pollId, votes, voter, deadline);
        if (!SignatureChecker.isValidSignatureNow(voter, digest, signature)) revert InvalidSignature(voter);
        _cast(pollId, voter, votes);
    }

    /// @notice The EIP-712 digest a voter signs for castVoteBySig.
    function ballotDigest(uint256 pollId, uint32[] calldata votes, address voter, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        // EIP-712 hashes an array as the keccak of its 32-byte-padded elements, which is
        // exactly what abi.encodePacked produces for a uint32[].
        bytes32 votesHash = keccak256(abi.encodePacked(votes));
        bytes32 structHash = keccak256(abi.encode(BALLOT_TYPEHASH, pollId, votesHash, voter, deadline));
        return _hashTypedDataV4(structHash);
    }

    // ------------------------------------------------------------------- reads

    function getPoll(uint256 pollId) external view returns (Poll memory) {
        Poll memory poll = _polls[pollId];
        if (poll.optionCount == 0) revert UnknownPoll(pollId);
        return poll;
    }

    function tallyOf(uint256 pollId) external view returns (uint256[] memory) {
        if (_polls[pollId].optionCount == 0) revert UnknownPoll(pollId);
        return _tally[pollId];
    }

    function hasVoted(uint256 pollId, bytes32 voterId) external view returns (bool) {
        return _hasVoted[pollId][voterId];
    }

    function isOpen(uint256 pollId) external view returns (bool) {
        Poll storage poll = _polls[pollId];
        return poll.optionCount != 0 && block.timestamp >= poll.opensAt && block.timestamp < poll.closesAt;
    }

    // ---------------------------------------------------------------- internal

    function _cast(uint256 pollId, address voter, uint32[] calldata votes) private {
        Poll storage poll = _polls[pollId];
        if (poll.optionCount == 0) revert UnknownPoll(pollId);
        if (block.timestamp < poll.opensAt) revert PollNotOpen(pollId);
        if (block.timestamp >= poll.closesAt) revert PollClosed(pollId);

        bytes32 voterId = registry.eligibleVoterId(voter, poll.jurisdiction);
        if (voterId == bytes32(0)) revert NotEligible(voter);
        if (_hasVoted[pollId][voterId]) revert AlreadyVoted(pollId, voterId);

        _checkAllocation(poll, votes);

        _hasVoted[pollId][voterId] = true;
        poll.ballotCount += 1;
        uint256[] storage tally = _tally[pollId];
        for (uint256 i = 0; i < votes.length; ++i) {
            if (votes[i] != 0) tally[i] += votes[i];
        }

        emit VoteCast(pollId, voterId, voter, votes);
    }

    function _checkAllocation(Poll storage poll, uint32[] calldata votes) private view {
        uint256 options = poll.optionCount;
        if (votes.length != options) revert WrongOptionCount(votes.length, options);

        uint256 total;
        if (poll.mode == Mode.OnePersonOneVote) {
            for (uint256 i = 0; i < options; ++i) {
                if (votes[i] > 1) revert InvalidAllocation();
                total += votes[i];
            }
            if (total != 1) revert InvalidAllocation();
        } else {
            uint256 spent;
            for (uint256 i = 0; i < options; ++i) {
                uint256 v = votes[i];
                total += v;
                spent += v * v;
            }
            if (total == 0) revert InvalidAllocation();
            if (spent > poll.creditsPerVoter) revert OverBudget(spent, poll.creditsPerVoter);
        }
    }
}
