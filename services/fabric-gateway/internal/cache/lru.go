// Package cache provides a deterministic, thread-safe short-TTL LRU cache and
// a ledger decorator that caches retrieval-time verification results.
package cache

import (
	"container/list"
	"errors"
	"fmt"
	"sync"
	"time"
)

// Stats is a snapshot of cache counters.
type Stats struct {
	Capacity      int
	Entries       int
	Hits          uint64
	Misses        uint64
	Evictions     uint64
	Expirations   uint64
	Invalidations uint64
}

// HitRate returns hits / (hits + misses), or 0 when there has been no lookup.
func (s Stats) HitRate() float64 {
	total := s.Hits + s.Misses
	if total == 0 {
		return 0
	}
	return float64(s.Hits) / float64(total)
}

type cacheEntry[V any] struct {
	key       string
	value     V
	expiresAt time.Time
	elem      *list.Element
}

// LRU is a bounded, TTL-aware LRU cache safe for concurrent use.
// The zero value is not usable; construct it with NewLRU.
type LRU[V any] struct {
	mu       sync.Mutex
	capacity int
	ttl      time.Duration
	now      func() time.Time
	entries  map[string]*cacheEntry[V]
	order    *list.List // front = most recently used
	counters Stats
}

// NewLRU validates the configuration and returns an empty cache.
func NewLRU[V any](capacity int, ttl time.Duration) (*LRU[V], error) {
	if capacity < 1 {
		return nil, fmt.Errorf("cache capacity must be >= 1, got %d", capacity)
	}
	if ttl <= 0 {
		return nil, fmt.Errorf("cache ttl must be > 0, got %s", ttl)
	}
	return &LRU[V]{
		capacity: capacity,
		ttl:      ttl,
		now:      time.Now,
		entries:  make(map[string]*cacheEntry[V], capacity),
		order:    list.New(),
	}, nil
}

// Get returns the cached value and whether the key was a live hit.
// Expired entries are removed and counted as a miss (fail fast: never serve stale data).
func (c *LRU[V]) Get(key string) (V, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()

	entry, ok := c.entries[key]
	if !ok {
		c.counters.Misses++
		var zero V
		return zero, false
	}
	if !entry.expiresAt.After(c.now()) {
		c.removeLocked(entry)
		c.counters.Expirations++
		c.counters.Misses++
		var zero V
		return zero, false
	}
	c.order.MoveToFront(entry.elem)
	c.counters.Hits++
	return entry.value, true
}

// Set inserts or replaces a value, evicting the least recently used entry when full.
func (c *LRU[V]) Set(key string, value V) {
	c.mu.Lock()
	defer c.mu.Unlock()

	if existing, ok := c.entries[key]; ok {
		c.removeLocked(existing)
	}
	entry := &cacheEntry[V]{
		key:       key,
		value:     value,
		expiresAt: c.now().Add(c.ttl),
	}
	entry.elem = c.order.PushFront(entry)
	c.entries[key] = entry

	for c.order.Len() > c.capacity {
		oldest := c.order.Back().Value.(*cacheEntry[V])
		c.removeLocked(oldest)
		c.counters.Evictions++
	}
}

// InvalidateAll drops every entry and records one invalidation event.
// Called on ledger writes so status changes can never be served from a stale cache.
func (c *LRU[V]) InvalidateAll() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.entries = make(map[string]*cacheEntry[V], c.capacity)
	c.order.Init()
	c.counters.Invalidations++
}

// Stats returns a consistent snapshot with expired entries pruned.
func (c *LRU[V]) Stats() Stats {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.pruneExpiredLocked()
	snapshot := c.counters
	snapshot.Capacity = c.capacity
	snapshot.Entries = len(c.entries)
	return snapshot
}

func (c *LRU[V]) removeLocked(entry *cacheEntry[V]) {
	delete(c.entries, entry.key)
	c.order.Remove(entry.elem)
}

func (c *LRU[V]) pruneExpiredLocked() {
	now := c.now()
	for _, entry := range c.entries {
		if !entry.expiresAt.After(now) {
			c.removeLocked(entry)
			c.counters.Expirations++
		}
	}
}

// ErrNilBackend is returned when a decorator is constructed without a ledger.
var ErrNilBackend = errors.New("cache: backend ledger must not be nil")
