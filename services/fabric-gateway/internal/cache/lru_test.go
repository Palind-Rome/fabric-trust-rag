package cache

import (
	"sync"
	"testing"
	"time"
)

func newTestLRU(t *testing.T, capacity int, ttl time.Duration) *LRU[string] {
	t.Helper()
	store, err := NewLRU[string](capacity, ttl)
	if err != nil {
		t.Fatalf("NewLRU: %v", err)
	}
	return store
}

func TestNewLRURejectsInvalidConfig(t *testing.T) {
	if _, err := NewLRU[string](0, time.Second); err == nil {
		t.Fatal("expected error for zero capacity")
	}
	if _, err := NewLRU[string](1, 0); err == nil {
		t.Fatal("expected error for zero TTL")
	}
}

func TestLRULRUOrderAndEviction(t *testing.T) {
	store := newTestLRU(t, 2, time.Hour)
	store.Set("a", "1")
	store.Set("b", "2")
	if got, ok := store.Get("a"); !ok || got != "1" {
		t.Fatalf("Get(a) = %q, %t; want 1, true", got, ok)
	}
	store.Set("c", "3") // "a" was just used, so "b" is evicted

	if _, ok := store.Get("b"); ok {
		t.Fatal("b should have been evicted as least recently used")
	}
	if got, ok := store.Get("a"); !ok || got != "1" {
		t.Fatalf("Get(a) after eviction = %q, %t", got, ok)
	}
	if got, ok := store.Get("c"); !ok || got != "3" {
		t.Fatalf("Get(c) = %q, %t", got, ok)
	}
	stats := store.Stats()
	if stats.Entries != 2 || stats.Evictions != 1 {
		t.Fatalf("unexpected stats: %+v", stats)
	}
}

func TestLRUTTLExpiry(t *testing.T) {
	store := newTestLRU(t, 4, time.Second)
	now := time.Unix(1000, 0)
	store.now = func() time.Time { return now }

	store.Set("k", "value")
	now = now.Add(999 * time.Millisecond)
	if got, ok := store.Get("k"); !ok || got != "value" {
		t.Fatalf("Get before expiry = %q, %t", got, ok)
	}
	now = now.Add(2 * time.Millisecond)
	if _, ok := store.Get("k"); ok {
		t.Fatal("expired entry must not be served")
	}
	stats := store.Stats()
	if stats.Entries != 0 || stats.Expirations != 1 || stats.Misses != 1 {
		t.Fatalf("unexpected stats after expiry: %+v", stats)
	}
}

func TestLRUInvalidateAll(t *testing.T) {
	store := newTestLRU(t, 4, time.Hour)
	store.Set("a", "1")
	store.Set("b", "2")
	store.InvalidateAll()
	if _, ok := store.Get("a"); ok {
		t.Fatal("entry survived invalidation")
	}
	stats := store.Stats()
	if stats.Entries != 0 || stats.Invalidations != 1 {
		t.Fatalf("unexpected stats: %+v", stats)
	}
}

func TestLRUConcurrentAccess(t *testing.T) {
	store := newTestLRU(t, 16, time.Hour)
	var wg sync.WaitGroup
	for worker := 0; worker < 32; worker++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			for i := 0; i < 200; i++ {
				key := string(rune('a' + (worker+i)%32))
				store.Set(key, key)
				store.Get(key)
			}
		}(worker)
	}
	wg.Wait()
	if stats := store.Stats(); stats.Entries > 16 || stats.Hits+stats.Misses != 32*200 {
		t.Fatalf("unexpected stats after concurrent access: %+v", stats)
	}
}
