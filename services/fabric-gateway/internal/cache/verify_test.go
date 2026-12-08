package cache

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	gwcrypto "github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/crypto"
	"github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/ledger"
)

type countingLedger struct {
	ledger.Ledger
	calls atomic.Int64
}

func (c *countingLedger) VerifyBatch(ctx context.Context, in ledger.VerifyBatchInput) (ledger.VerifyBatchResponse, error) {
	c.calls.Add(1)
	return c.Ledger.VerifyBatch(ctx, in)
}

func sha256hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func seedLedger(t *testing.T) (*ledger.MockLedger, []ledger.VerifyItem, []string) {
	t.Helper()
	hashes := []string{sha256hex("chunk-0"), sha256hex("chunk-1")}
	root, err := gwcrypto.ComputeMerkleRoot(hashes)
	if err != nil {
		t.Fatalf("ComputeMerkleRoot: %v", err)
	}
	backend, err := ledger.NewMockLedger("ragchannel", "trustrag", "")
	if err != nil {
		t.Fatalf("NewMockLedger: %v", err)
	}
	ctx := context.Background()
	if _, err := backend.RegisterDocument(ctx, ledger.RegisterDocumentInput{
		DocID:             "doc-1",
		Version:           1,
		Title:             "缓存测试文档",
		Domain:            "test",
		AuthorOrg:         "org1",
		AuthorSignature:   "demo-signature",
		MerkleRoot:        root,
		ChunkHashes:       hashes,
		RequiredApprovals: 2,
	}); err != nil {
		t.Fatalf("RegisterDocument: %v", err)
	}
	for _, org := range []string{"org2", "org3"} {
		if _, err := backend.ApproveDocument(ctx, ledger.GovernanceActionInput{
			DocID: "doc-1", Version: 1, Actor: org,
		}); err != nil {
			t.Fatalf("ApproveDocument(%s): %v", org, err)
		}
	}
	items := []ledger.VerifyItem{
		{ChunkID: "doc-1#v1#0", DocID: "doc-1", Version: 1, ChunkIndex: 0, ObservedHash: hashes[0]},
		{ChunkID: "doc-1#v1#1", DocID: "doc-1", Version: 1, ChunkIndex: 1, ObservedHash: hashes[1]},
	}
	return backend, items, hashes
}

func testConfig(enabled bool) Config {
	return Config{Enabled: enabled, Capacity: 8, TTL: time.Hour}
}

func TestCachedLedgerHitMissAndStats(t *testing.T) {
	backend, items, _ := seedLedger(t)
	counter := &countingLedger{Ledger: backend}
	cached, err := NewCachedLedger(counter, testConfig(true))
	if err != nil {
		t.Fatalf("NewCachedLedger: %v", err)
	}
	ctx := context.Background()
	in := ledger.VerifyBatchInput{Mode: ledger.RagModeTrusted, Items: items}

	first, err := cached.VerifyBatch(ctx, in)
	if err != nil || first.CacheHit || len(first.Results) != 2 || !first.Results[0].Valid {
		t.Fatalf("first batch = %+v, err = %v", first, err)
	}
	second, err := cached.VerifyBatch(ctx, in)
	if err != nil || !second.CacheHit {
		t.Fatalf("second batch should be a full cache hit: %+v, err = %v", second, err)
	}
	if counter.calls.Load() != 1 {
		t.Fatalf("backend calls = %d, want 1", counter.calls.Load())
	}
	if len(first.Results) != len(second.Results) || first.Results[0].Proof.TxID != second.Results[0].Proof.TxID {
		t.Fatal("cached result must be identical to the original result")
	}

	status, err := cached.BlockStatus(ctx)
	if err != nil {
		t.Fatalf("BlockStatus: %v", err)
	}
	if !status.Cache.Enabled || status.Cache.Hits < 2 || status.Cache.Entries != 2 || status.Cache.TTLMs != 3600000 {
		t.Fatalf("unexpected cache status: %+v", status.Cache)
	}
}

func TestCachedLedgerDoesNotCacheInvalidResults(t *testing.T) {
	backend, items, _ := seedLedger(t)
	counter := &countingLedger{Ledger: backend}
	cached, err := NewCachedLedger(counter, testConfig(true))
	if err != nil {
		t.Fatalf("NewCachedLedger: %v", err)
	}
	ctx := context.Background()
	if _, err := cached.VerifyBatch(ctx, ledger.VerifyBatchInput{Mode: ledger.RagModeTrusted, Items: items}); err != nil {
		t.Fatalf("warm cache: %v", err)
	}

	tampered := append([]ledger.VerifyItem(nil), items...)
	tampered[1].ObservedHash = sha256hex("tampered")
	in := ledger.VerifyBatchInput{Mode: ledger.RagModeTrusted, Items: tampered}
	for attempt := 1; attempt <= 2; attempt++ {
		resp, err := cached.VerifyBatch(ctx, in)
		if err != nil {
			t.Fatalf("attempt %d: %v", attempt, err)
		}
		if resp.CacheHit || resp.Results[1].Valid || resp.Results[1].Reason != ledger.ReasonHashMismatch {
			t.Fatalf("attempt %d: tampered chunk must be rechecked and rejected: %+v", attempt, resp)
		}
	}
	if counter.calls.Load() != 3 {
		t.Fatalf("backend calls = %d, want 3 (1 warm + 2 rechecks)", counter.calls.Load())
	}
}

func TestCachedLedgerTTLExpiry(t *testing.T) {
	backend, items, _ := seedLedger(t)
	counter := &countingLedger{Ledger: backend}
	cached, err := NewCachedLedger(counter, testConfig(true))
	if err != nil {
		t.Fatalf("NewCachedLedger: %v", err)
	}
	now := time.Unix(2000, 0)
	cached.cache.now = func() time.Time { return now }

	ctx := context.Background()
	in := ledger.VerifyBatchInput{Mode: ledger.RagModeTrusted, Items: items}
	if _, err := cached.VerifyBatch(ctx, in); err != nil {
		t.Fatalf("first batch: %v", err)
	}
	now = now.Add(2 * time.Hour)
	resp, err := cached.VerifyBatch(ctx, in)
	if err != nil || resp.CacheHit {
		t.Fatalf("expired entries must not be served: %+v, err = %v", resp, err)
	}
	if counter.calls.Load() != 2 {
		t.Fatalf("backend calls = %d, want 2 after TTL expiry", counter.calls.Load())
	}
}

func TestCachedLedgerInvalidatesOnRevoke(t *testing.T) {
	backend, items, _ := seedLedger(t)
	cached, err := NewCachedLedger(backend, testConfig(true))
	if err != nil {
		t.Fatalf("NewCachedLedger: %v", err)
	}
	ctx := context.Background()
	in := ledger.VerifyBatchInput{Mode: ledger.RagModeTrusted, Items: items}
	if _, err := cached.VerifyBatch(ctx, in); err != nil {
		t.Fatalf("warm cache: %v", err)
	}
	if _, err := cached.RevokeDocument(ctx, ledger.GovernanceActionInput{
		DocID: "doc-1", Version: 1, Actor: "org3", Reason: strPtr("缓存失效测试"),
	}); err != nil {
		t.Fatalf("RevokeDocument: %v", err)
	}
	resp, err := cached.VerifyBatch(ctx, in)
	if err != nil || resp.CacheHit {
		t.Fatalf("revoked document must not be served from cache: %+v, err = %v", resp, err)
	}
	if len(resp.Results) != 2 || resp.Results[0].Reason != ledger.ReasonRevokedOrStale {
		t.Fatalf("expected stale rejection after revoke: %+v", resp.Results)
	}
	status, err := cached.BlockStatus(ctx)
	if err != nil {
		t.Fatalf("BlockStatus: %v", err)
	}
	// The stale entries were dropped; the new negative results are not cached.
	if status.Cache.Invalidations != 1 || status.Cache.Entries != 0 {
		t.Fatalf("unexpected cache status after revoke: %+v", status.Cache)
	}
}

func TestCachedLedgerDisabledBypassesCache(t *testing.T) {
	backend, items, _ := seedLedger(t)
	counter := &countingLedger{Ledger: backend}
	cached, err := NewCachedLedger(counter, testConfig(false))
	if err != nil {
		t.Fatalf("NewCachedLedger: %v", err)
	}
	ctx := context.Background()
	in := ledger.VerifyBatchInput{Mode: ledger.RagModeTrusted, Items: items}
	for i := 0; i < 2; i++ {
		resp, err := cached.VerifyBatch(ctx, in)
		if err != nil || resp.CacheHit {
			t.Fatalf("disabled cache should never report a hit: %+v, err = %v", resp, err)
		}
	}
	if counter.calls.Load() != 2 {
		t.Fatalf("backend calls = %d, want 2", counter.calls.Load())
	}
	status, err := cached.BlockStatus(ctx)
	if err != nil || status.Cache.Enabled {
		t.Fatalf("cache should report disabled: %+v, err = %v", status.Cache, err)
	}
}

func TestCachedLedgerRejectsEmptyBatch(t *testing.T) {
	backend, _, _ := seedLedger(t)
	cached, err := NewCachedLedger(backend, testConfig(true))
	if err != nil {
		t.Fatalf("NewCachedLedger: %v", err)
	}
	if _, err := cached.VerifyBatch(context.Background(), ledger.VerifyBatchInput{Mode: ledger.RagModeTrusted}); err == nil {
		t.Fatal("empty batch must fail fast like the backend")
	}
}

func TestCachedLedgerConcurrentVerify(t *testing.T) {
	backend, items, _ := seedLedger(t)
	counter := &countingLedger{Ledger: backend}
	cached, err := NewCachedLedger(counter, testConfig(true))
	if err != nil {
		t.Fatalf("NewCachedLedger: %v", err)
	}
	in := ledger.VerifyBatchInput{Mode: ledger.RagModeTrusted, Items: items}
	var wg sync.WaitGroup
	for worker := 0; worker < 32; worker++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 20; i++ {
				resp, err := cached.VerifyBatch(context.Background(), in)
				if err != nil || len(resp.Results) != 2 || !resp.Results[0].Valid || !resp.Results[1].Valid {
					t.Errorf("unexpected verification result: %+v, err = %v", resp, err)
					return
				}
			}
		}()
	}
	wg.Wait()
	if _, err := cached.VerifyBatch(context.Background(), in); err != nil {
		t.Fatalf("final verify: %v", err)
	}
}

func strPtr(s string) *string { return &s }
