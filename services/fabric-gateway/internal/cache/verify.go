package cache

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/ledger"
)

// Config controls the verification cache. Disabled still validates config so
// that invalid startup settings fail fast instead of silently degrading.
type Config struct {
	Enabled  bool
	Capacity int
	TTL      time.Duration
}

// CachedLedger decorates a Ledger with a short-TTL LRU cache for successful
// batch verification results. Every document write invalidates the whole cache
// so status transitions (approval / rejection / revocation / new version) can
// never be served from a stale entry.
type CachedLedger struct {
	ledger ledger.Ledger
	cache  *LRU[ledger.VerifyResultItem]
	cfg    Config
}

// NewCachedLedger wraps backend. A nil backend is rejected.
func NewCachedLedger(backend ledger.Ledger, cfg Config) (*CachedLedger, error) {
	if backend == nil {
		return nil, ErrNilBackend
	}
	store, err := NewLRU[ledger.VerifyResultItem](cfg.Capacity, cfg.TTL)
	if err != nil {
		return nil, fmt.Errorf("configure verification cache: %w", err)
	}
	return &CachedLedger{ledger: backend, cache: store, cfg: cfg}, nil
}

// verifyKey quotes every string field, so distinct inputs cannot collide.
func verifyKey(mode string, item ledger.VerifyItem) string {
	return fmt.Sprintf("%q|%q|%q|%d|%d|%q",
		mode,
		item.ChunkID,
		item.DocID,
		item.Version,
		item.ChunkIndex,
		strings.ToLower(strings.TrimSpace(item.ObservedHash)),
	)
}

// VerifyBatch serves cached OK results and queries the backend only for misses.
// Negative results (tampered / unapproved / revoked) are deliberately NOT
// cached: poisoned chunks must always be re-checked against the ledger.
// CacheHit is true only when the entire batch came from cache.
func (c *CachedLedger) VerifyBatch(ctx context.Context, in ledger.VerifyBatchInput) (ledger.VerifyBatchResponse, error) {
	// Let the backend own input validation (empty items, invalid mode) so that
	// malformed requests fail fast exactly as they do without the cache.
	if !c.cfg.Enabled || len(in.Items) == 0 {
		return c.ledger.VerifyBatch(ctx, in)
	}

	start := time.Now()
	mode := strings.TrimSpace(in.Mode)
	if mode == "" {
		mode = ledger.RagModeTrusted
	}

	results := make([]ledger.VerifyResultItem, len(in.Items))
	misses := make([]int, 0, len(in.Items))
	for i, item := range in.Items {
		if cached, ok := c.cache.Get(verifyKey(mode, item)); ok {
			results[i] = cached
		} else {
			misses = append(misses, i)
		}
	}

	if len(misses) > 0 {
		sub := ledger.VerifyBatchInput{
			Mode:  mode,
			Items: make([]ledger.VerifyItem, 0, len(misses)),
		}
		for _, i := range misses {
			sub.Items = append(sub.Items, in.Items[i])
		}
		resp, err := c.ledger.VerifyBatch(ctx, sub)
		if err != nil {
			return ledger.VerifyBatchResponse{}, err
		}
		if len(resp.Results) != len(misses) {
			return ledger.VerifyBatchResponse{}, errors.New("cache: backend returned unexpected result count")
		}
		for j, i := range misses {
			result := resp.Results[j]
			results[i] = result
			if result.Valid && result.Reason == ledger.ReasonOK {
				c.cache.Set(verifyKey(mode, in.Items[i]), result)
			}
		}
	}

	return ledger.VerifyBatchResponse{
		VerifyLatencyMS: float64(time.Since(start).Microseconds()) / 1000.0,
		CacheHit:        len(in.Items) > 0 && len(misses) == 0,
		Results:         results,
	}, nil
}

// BlockStatus delegates to the backend and overwrites the cache section.
func (c *CachedLedger) BlockStatus(ctx context.Context) (ledger.BlockStatus, error) {
	status, err := c.ledger.BlockStatus(ctx)
	if err != nil {
		return ledger.BlockStatus{}, err
	}
	stats := c.cache.Stats()
	status.Cache = ledger.CacheStatus{
		Enabled:       c.cfg.Enabled,
		Capacity:      stats.Capacity,
		Entries:       stats.Entries,
		Hits:          stats.Hits,
		Misses:        stats.Misses,
		HitRate:       stats.HitRate(),
		Invalidations: stats.Invalidations,
		TTLMs:         c.cfg.TTL.Milliseconds(),
	}
	return status, nil
}

func (c *CachedLedger) Health(ctx context.Context) (ledger.HealthInfo, error) {
	return c.ledger.Health(ctx)
}

func (c *CachedLedger) RegisterDocument(ctx context.Context, in ledger.RegisterDocumentInput) (ledger.DocumentRecord, error) {
	record, err := c.ledger.RegisterDocument(ctx, in)
	if err == nil {
		c.cache.InvalidateAll()
	}
	return record, err
}

func (c *CachedLedger) ListDocuments(ctx context.Context, filter ledger.ListDocumentsFilter) ([]ledger.DocumentRecord, error) {
	return c.ledger.ListDocuments(ctx, filter)
}

func (c *CachedLedger) GetDocument(ctx context.Context, docID string, version *int) (ledger.DocumentRecord, error) {
	return c.ledger.GetDocument(ctx, docID, version)
}

func (c *CachedLedger) GetDocumentHistory(ctx context.Context, docID string) ([]ledger.DocumentRecord, error) {
	return c.ledger.GetDocumentHistory(ctx, docID)
}

func (c *CachedLedger) ApproveDocument(ctx context.Context, in ledger.GovernanceActionInput) (ledger.DocumentRecord, error) {
	record, err := c.ledger.ApproveDocument(ctx, in)
	if err == nil {
		c.cache.InvalidateAll()
	}
	return record, err
}

func (c *CachedLedger) RejectDocument(ctx context.Context, in ledger.GovernanceActionInput) (ledger.DocumentRecord, error) {
	record, err := c.ledger.RejectDocument(ctx, in)
	if err == nil {
		c.cache.InvalidateAll()
	}
	return record, err
}

func (c *CachedLedger) RevokeDocument(ctx context.Context, in ledger.GovernanceActionInput) (ledger.DocumentRecord, error) {
	record, err := c.ledger.RevokeDocument(ctx, in)
	if err == nil {
		c.cache.InvalidateAll()
	}
	return record, err
}

func (c *CachedLedger) RecordAlert(ctx context.Context, in ledger.CreateAlertInput) (ledger.AlertRecord, error) {
	return c.ledger.RecordAlert(ctx, in)
}

func (c *CachedLedger) ListAlerts(ctx context.Context) ([]ledger.AlertRecord, error) {
	return c.ledger.ListAlerts(ctx)
}

var _ ledger.Ledger = (*CachedLedger)(nil)
