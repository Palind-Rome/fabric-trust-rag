package ledger

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"path/filepath"
	"sync"
	"testing"

	gwcrypto "github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/crypto"
)

func sha(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func sampleHashes() ([]string, string) {
	hashes := []string{sha("chunk-0"), sha("chunk-1"), sha("chunk-2")}
	root, err := gwcrypto.ComputeMerkleRoot(hashes)
	if err != nil {
		panic(err)
	}
	return hashes, root
}

func TestMockLedgerLifecycleAndVerification(t *testing.T) {
	ctx := context.Background()
	stateFile := filepath.Join(t.TempDir(), "mock-ledger.json")
	ml, err := NewMockLedger("ragchannel", "trustrag", stateFile)
	if err != nil {
		t.Fatalf("NewMockLedger: %v", err)
	}

	hashes, root := sampleHashes()

	// 1. Auditor org cannot register documents
	_, err = ml.RegisterDocument(ctx, RegisterDocumentInput{
		DocID:           "doc-1",
		Version:         1,
		Title:           "ACS Guide",
		Domain:          "medical",
		AuthorOrg:       "Org3MSP",
		AuthorSignature: "sig-base64",
		MerkleRoot:      root,
		ChunkHashes:     hashes,
	})
	if !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected ErrForbidden for Org3 register, got %v", err)
	}

	// 2. Register v1 by Org1
	doc, err := ml.RegisterDocument(ctx, RegisterDocumentInput{
		DocID:           "doc-1",
		Version:         1,
		Title:           "ACS Guide",
		Domain:          "medical",
		AuthorOrg:       "org1",
		AuthorSignature: "sig-base64",
		MerkleRoot:      root,
		ChunkHashes:     hashes,
	})
	if err != nil {
		t.Fatalf("RegisterDocument: %v", err)
	}
	if doc.Status != StatusPending || doc.AuthorMSPID != "Org1MSP" {
		t.Fatalf("unexpected registered doc: %+v", doc)
	}

	// Duplicate registration fails with ErrConflict
	if _, err := ml.RegisterDocument(ctx, RegisterDocumentInput{
		DocID:           "doc-1",
		Version:         1,
		Title:           "ACS Guide",
		Domain:          "medical",
		AuthorOrg:       "Org1MSP",
		AuthorSignature: "sig-base64",
		MerkleRoot:      root,
		ChunkHashes:     hashes,
	}); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected ErrConflict on duplicate version, got %v", err)
	}

	// 3. Self-approval blocked
	if _, err := ml.ApproveDocument(ctx, GovernanceActionInput{
		DocID:   "doc-1",
		Version: 1,
		Actor:   "Org1MSP",
	}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected ErrForbidden for self-approval, got %v", err)
	}

	// 4. First approval by Org2 keeps status PENDING
	doc, err = ml.ApproveDocument(ctx, GovernanceActionInput{
		DocID:   "doc-1",
		Version: 1,
		Actor:   "Org2MSP",
	})
	if err != nil || doc.Status != StatusPending || len(doc.Approvals) != 1 {
		t.Fatalf("expected PENDING with 1 approval, got err=%v status=%s approvals=%d", err, doc.Status, len(doc.Approvals))
	}

	// Duplicate vote by Org2 fails
	if _, err := ml.ApproveDocument(ctx, GovernanceActionInput{
		DocID:   "doc-1",
		Version: 1,
		Actor:   "org2",
	}); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected ErrConflict for duplicate vote, got %v", err)
	}

	// Pending doc fails trusted verification with NOT_APPROVED
	vResp, err := ml.VerifyBatch(ctx, VerifyBatchInput{
		Mode: RagModeTrusted,
		Items: []VerifyItem{
			{ChunkID: "doc-1#v1#0", DocID: "doc-1", Version: 1, ChunkIndex: 0, ObservedHash: hashes[0]},
		},
	})
	if err != nil {
		t.Fatalf("VerifyBatch pending: %v", err)
	}
	if vResp.Results[0].Valid || vResp.Results[0].Reason != ReasonNotApproved {
		t.Fatalf("expected NOT_APPROVED, got %+v", vResp.Results[0])
	}

	// 5. Second approval by Org3 transitions to APPROVED
	doc, err = ml.ApproveDocument(ctx, GovernanceActionInput{
		DocID:   "doc-1",
		Version: 1,
		Actor:   "Org3MSP",
	})
	if err != nil || doc.Status != StatusApproved || len(doc.Approvals) != 2 {
		t.Fatalf("expected APPROVED with 2 approvals, got err=%v status=%s", err, doc.Status)
	}

	// 6. Batch verify: OK + HASH_MISMATCH + UNREGISTERED + CHUNK_INDEX_OUT_OF_RANGE
	vResp, err = ml.VerifyBatch(ctx, VerifyBatchInput{
		Mode: RagModeTrusted,
		Items: []VerifyItem{
			{ChunkID: "doc-1#v1#0", DocID: "doc-1", Version: 1, ChunkIndex: 0, ObservedHash: hashes[0]},
			{ChunkID: "doc-1#v1#1", DocID: "doc-1", Version: 1, ChunkIndex: 1, ObservedHash: sha("tampered")},
			{ChunkID: "ghost#v1#0", DocID: "ghost", Version: 1, ChunkIndex: 0, ObservedHash: sha("ghost")},
			{ChunkID: "doc-1#v1#9", DocID: "doc-1", Version: 1, ChunkIndex: 9, ObservedHash: hashes[0]},
		},
	})
	if err != nil {
		t.Fatalf("VerifyBatch approved: %v", err)
	}
	if !vResp.Results[0].Valid || vResp.Results[0].Reason != ReasonOK || vResp.Results[0].Proof == nil {
		t.Fatalf("expected item 0 OK with proof, got %+v", vResp.Results[0])
	}
	if vResp.Results[1].Valid || vResp.Results[1].Reason != ReasonHashMismatch {
		t.Fatalf("expected item 1 HASH_MISMATCH, got %+v", vResp.Results[1])
	}
	if vResp.Results[2].Valid || vResp.Results[2].Reason != ReasonUnregistered {
		t.Fatalf("expected item 2 UNREGISTERED, got %+v", vResp.Results[2])
	}
	if vResp.Results[3].Valid || vResp.Results[3].Reason != ReasonChunkIndexOutOfRange {
		t.Fatalf("expected item 3 CHUNK_INDEX_OUT_OF_RANGE, got %+v", vResp.Results[3])
	}

	// 7. Upgrade to v2 (approved) makes v1 REVOKED_OR_STALE
	v2Hashes := []string{sha("v2-chunk-0")}
	v2Root, _ := gwcrypto.ComputeMerkleRoot(v2Hashes)
	if _, err := ml.RegisterDocument(ctx, RegisterDocumentInput{
		DocID:             "doc-1",
		Version:           2,
		Title:             "ACS Guide v2",
		Domain:            "medical",
		AuthorOrg:         "Org1MSP",
		AuthorSignature:   "sig-v2",
		MerkleRoot:        v2Root,
		ChunkHashes:       v2Hashes,
		RequiredApprovals: 2,
	}); err != nil {
		t.Fatalf("register v2: %v", err)
	}
	_, _ = ml.ApproveDocument(ctx, GovernanceActionInput{DocID: "doc-1", Version: 2, Actor: "Org2MSP"})
	_, _ = ml.ApproveDocument(ctx, GovernanceActionInput{DocID: "doc-1", Version: 2, Actor: "Org3MSP"})

	vStale, err := ml.VerifyBatch(ctx, VerifyBatchInput{
		Mode: RagModeTrusted,
		Items: []VerifyItem{
			{ChunkID: "doc-1#v1#0", DocID: "doc-1", Version: 1, ChunkIndex: 0, ObservedHash: hashes[0]},
			{ChunkID: "doc-1#v2#0", DocID: "doc-1", Version: 2, ChunkIndex: 0, ObservedHash: v2Hashes[0]},
		},
	})
	if err != nil {
		t.Fatalf("VerifyBatch stale check: %v", err)
	}
	if vStale.Results[0].Valid || vStale.Results[0].Reason != ReasonRevokedOrStale {
		t.Fatalf("expected v1 to be REVOKED_OR_STALE, got %+v", vStale.Results[0])
	}
	if !vStale.Results[1].Valid || vStale.Results[1].Reason != ReasonOK {
		t.Fatalf("expected v2 to be OK, got %+v", vStale.Results[1])
	}

	// 8. Revoke v2 by Org3 (non-auditor fails)
	if _, err := ml.RevokeDocument(ctx, GovernanceActionInput{DocID: "doc-1", Version: 2, Actor: "Org2MSP"}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected ErrForbidden for Org2 revoke, got %v", err)
	}
	if _, err := ml.RevokeDocument(ctx, GovernanceActionInput{DocID: "doc-1", Version: 2, Actor: "Org3MSP"}); err != nil {
		t.Fatalf("revoke v2: %v", err)
	}

	// 9. Record & deduplicate alerts
	a1, err := ml.RecordAlert(ctx, CreateAlertInput{
		DocID:        "doc-1",
		Version:      1,
		ChunkIndex:   1,
		Reason:       ReasonHashMismatch,
		ExpectedHash: hashes[1],
		ObservedHash: sha("tampered"),
	})
	if err != nil {
		t.Fatalf("RecordAlert: %v", err)
	}
	a2, err := ml.RecordAlert(ctx, CreateAlertInput{
		DocID:        "doc-1",
		Version:      1,
		ChunkIndex:   1,
		Reason:       ReasonHashMismatch,
		ExpectedHash: hashes[1],
		ObservedHash: sha("tampered"),
	})
	if err != nil || a1.AlertID != a2.AlertID {
		t.Fatalf("expected deduplicated alert, got %+v vs %+v (err=%v)", a1, a2, err)
	}

	// 10. Reload from persisted stateFile
	reloaded, err := NewMockLedger("ragchannel", "trustrag", stateFile)
	if err != nil {
		t.Fatalf("reload MockLedger: %v", err)
	}
	hist, err := reloaded.GetDocumentHistory(ctx, "doc-1")
	if err != nil || len(hist) != 2 {
		t.Fatalf("expected 2 versions after reload, got len=%d err=%v", len(hist), err)
	}
	alerts, err := reloaded.ListAlerts(ctx)
	if err != nil || len(alerts) != 1 {
		t.Fatalf("expected 1 alert after reload, got len=%d err=%v", len(alerts), err)
	}
}

func TestMockLedgerConcurrency(t *testing.T) {
	ctx := context.Background()
	ml, err := NewMockLedger("ragchannel", "trustrag", "")
	if err != nil {
		t.Fatalf("NewMockLedger: %v", err)
	}
	hashes, root := sampleHashes()
	_, err = ml.RegisterDocument(ctx, RegisterDocumentInput{
		DocID:           "race-doc",
		Version:         1,
		Title:           "Race Test",
		Domain:          "education",
		AuthorOrg:       "Org1MSP",
		AuthorSignature: "sig",
		MerkleRoot:      root,
		ChunkHashes:     hashes,
	})
	if err != nil {
		t.Fatalf("register: %v", err)
	}
	_, _ = ml.ApproveDocument(ctx, GovernanceActionInput{DocID: "race-doc", Version: 1, Actor: "Org2MSP"})
	_, _ = ml.ApproveDocument(ctx, GovernanceActionInput{DocID: "race-doc", Version: 1, Actor: "Org3MSP"})

	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				resp, err := ml.VerifyBatch(ctx, VerifyBatchInput{
					Mode: RagModeTrusted,
					Items: []VerifyItem{
						{ChunkID: "race-doc#v1#0", DocID: "race-doc", Version: 1, ChunkIndex: 0, ObservedHash: hashes[0]},
					},
				})
				if err != nil || !resp.Results[0].Valid {
					t.Errorf("concurrent verify failed: err=%v resp=%+v", err, resp)
					return
				}
			}
		}()
	}
	wg.Wait()
}
