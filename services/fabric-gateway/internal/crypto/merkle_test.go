package crypto

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

type testVectorFile struct {
	SchemaVersion string       `json:"schema_version"`
	Vectors       []testVector `json:"vectors"`
}

type testVector struct {
	Name       string            `json:"name"`
	DocID      string            `json:"doc_id"`
	Version    int               `json:"version"`
	MerkleRoot string            `json:"merkle_root"`
	Chunks     []testVectorChunk `json:"chunks"`
	Negative   struct {
		ChunkIndex          int    `json:"chunk_index"`
		TamperedNormalized  string `json:"tampered_normalized_text"`
		TamperedSHA256      string `json:"tampered_sha256"`
		ExpectedProofValid  bool   `json:"expected_proof_valid"`
	} `json:"negative_tamper_case"`
}

type testVectorChunk struct {
	ChunkIndex     int         `json:"chunk_index"`
	NormalizedText string      `json:"normalized_text"`
	SHA256         string      `json:"sha256"`
	MerkleProof    []ProofStep `json:"merkle_proof"`
}

func TestCrossLanguageVectors(t *testing.T) {
	vectorPath := filepath.Join("..", "..", "..", "..", "docs", "test-vectors.json")
	raw, err := os.ReadFile(vectorPath)
	if err != nil {
		t.Fatalf("read test vectors %s: %v", vectorPath, err)
	}

	var tv testVectorFile
	if err := json.Unmarshal(raw, &tv); err != nil {
		t.Fatalf("unmarshal test vectors: %v", err)
	}
	if len(tv.Vectors) < 3 {
		t.Fatalf("expected at least 3 vectors, got %d", len(tv.Vectors))
	}

	for _, vec := range tv.Vectors {
		t.Run(vec.Name, func(t *testing.T) {
			leaves := make([]string, len(vec.Chunks))
			for i, ch := range vec.Chunks {
				sum := sha256.Sum256([]byte(ch.NormalizedText))
				gotHash := hex.EncodeToString(sum[:])
				if gotHash != ch.SHA256 {
					t.Fatalf("chunk %d hash mismatch: got %s, want %s", i, gotHash, ch.SHA256)
				}
				leaves[i] = gotHash
			}

			gotRoot, err := ComputeMerkleRoot(leaves)
			if err != nil {
				t.Fatalf("ComputeMerkleRoot error: %v", err)
			}
			if gotRoot != vec.MerkleRoot {
				t.Fatalf("merkle root mismatch: got %s, want %s", gotRoot, vec.MerkleRoot)
			}

			for _, ch := range vec.Chunks {
				if !VerifyProof(ch.SHA256, ch.MerkleProof, vec.MerkleRoot) {
					t.Fatalf("expected valid proof for chunk %d", ch.ChunkIndex)
				}
			}

			tamperedChunk := vec.Chunks[vec.Negative.ChunkIndex]
			if VerifyProof(vec.Negative.TamperedSHA256, tamperedChunk.MerkleProof, vec.MerkleRoot) != vec.Negative.ExpectedProofValid {
				t.Fatalf("expected tampered chunk proof valid=%v", vec.Negative.ExpectedProofValid)
			}
		})
	}
}

func TestComputeMerkleRootErrors(t *testing.T) {
	if _, err := ComputeMerkleRoot(nil); err == nil {
		t.Fatal("expected error for empty leaf slice")
	}
	if _, err := ComputeMerkleRoot([]string{"not-a-sha256"}); err == nil {
		t.Fatal("expected error for invalid leaf hash")
	}
}
