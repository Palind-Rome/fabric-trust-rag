package crypto

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
)

// ProofStep represents one sibling node in a binary Merkle inclusion proof.
type ProofStep struct {
	Position string `json:"position"` // "left" or "right"
	Hash     string `json:"hash"`
}

// ValidateSHA256Hex verifies that s is a 64-character hexadecimal SHA-256 digest
// and returns its canonical lowercase representation.
func ValidateSHA256Hex(s string) (string, error) {
	if len(s) != 64 {
		return "", fmt.Errorf("invalid sha256 hex length: got %d, want 64", len(s))
	}
	lower := strings.ToLower(s)
	if _, err := hex.DecodeString(lower); err != nil {
		return "", fmt.Errorf("invalid sha256 hex: %w", err)
	}
	return lower, nil
}

// HashPair hashes the concatenation of two 32-byte raw SHA-256 digests,
// matching services/rag-backend/app/crypto/merkle.py and docs/test-vectors.json.
func HashPair(leftHex, rightHex string) (string, error) {
	leftBytes, err := hex.DecodeString(leftHex)
	if err != nil || len(leftBytes) != 32 {
		return "", errors.New("invalid left sha256 hex")
	}
	rightBytes, err := hex.DecodeString(rightHex)
	if err != nil || len(rightBytes) != 32 {
		return "", errors.New("invalid right sha256 hex")
	}
	combined := make([]byte, 64)
	copy(combined[:32], leftBytes)
	copy(combined[32:], rightBytes)
	sum := sha256.Sum256(combined)
	return hex.EncodeToString(sum[:]), nil
}

// ComputeMerkleRoot computes the binary SHA-256 Merkle root from leaf hex hashes.
// Odd levels (>1) duplicate the last node; a single leaf returns itself.
func ComputeMerkleRoot(leafHashes []string) (string, error) {
	if len(leafHashes) == 0 {
		return "", errors.New("leaf hashes must not be empty")
	}
	current := make([]string, len(leafHashes))
	for i, h := range leafHashes {
		norm, err := ValidateSHA256Hex(h)
		if err != nil {
			return "", fmt.Errorf("leaf %d: %w", i, err)
		}
		current[i] = norm
	}

	for len(current) > 1 {
		if len(current)%2 == 1 {
			current = append(current, current[len(current)-1])
		}
		next := make([]string, 0, len(current)/2)
		for i := 0; i < len(current); i += 2 {
			pairHash, err := HashPair(current[i], current[i+1])
			if err != nil {
				return "", err
			}
			next = append(next, pairHash)
		}
		current = next
	}
	return current[0], nil
}

// VerifyProof validates a binary Merkle inclusion proof against expectedRoot.
func VerifyProof(leafHash string, proof []ProofStep, expectedRoot string) bool {
	current, err := ValidateSHA256Hex(leafHash)
	if err != nil {
		return false
	}
	target, err := ValidateSHA256Hex(expectedRoot)
	if err != nil {
		return false
	}

	for _, step := range proof {
		sibling, err := ValidateSHA256Hex(step.Hash)
		if err != nil {
			return false
		}
		switch step.Position {
		case "left":
			current, err = HashPair(sibling, current)
		case "right":
			current, err = HashPair(current, sibling)
		default:
			return false
		}
		if err != nil {
			return false
		}
	}
	return current == target
}
