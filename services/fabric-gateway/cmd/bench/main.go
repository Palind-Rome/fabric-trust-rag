// Command bench runs a self-contained concurrent benchmark of Fabric Gateway
// batch verification, comparing the direct ledger path with the cached path.
// It prints a JSON report (TPS and P50/P95/P99) for the experiments module.
package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/api"
	"github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/cache"
	gwcrypto "github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/crypto"
	"github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/ledger"
)

var httpClient = &http.Client{
	Transport: &http.Transport{
		MaxIdleConns:        128,
		MaxIdleConnsPerHost: 128,
	},
}

type config struct {
	concurrency int
	requests    int
	warmup      int
	items       int
	capacity    int
	ttl         time.Duration
	url         string
	out         string
	cacheLabel  bool
}

type scenarioResult struct {
	CacheEnabled     bool    `json:"cache_enabled"`
	Requests         int     `json:"requests"`
	Concurrency      int     `json:"concurrency"`
	Errors           int64   `json:"errors"`
	TPS              float64 `json:"tps"`
	AvgLatencyMS     float64 `json:"avg_latency_ms"`
	P50MS            float64 `json:"p50_ms"`
	P95MS            float64 `json:"p95_ms"`
	P99MS            float64 `json:"p99_ms"`
	CacheHitRequests int64   `json:"cache_hit_requests"`
	CacheHitRate     float64 `json:"cache_hit_rate"`
}

type speedup struct {
	TPSRatio float64 `json:"tps_ratio"`
	P50Ratio float64 `json:"p50_ratio"`
	P95Ratio float64 `json:"p95_ratio"`
	P99Ratio float64 `json:"p99_ratio"`
}

type report struct {
	GeneratedAt         string                    `json:"generated_at"`
	Mode                string                    `json:"mode"`
	Concurrency         int                       `json:"concurrency"`
	RequestsPerScenario int                       `json:"requests_per_scenario"`
	ItemsPerRequest     int                       `json:"items_per_request"`
	Scenarios           map[string]scenarioResult `json:"scenarios"`
	Speedup             *speedup                  `json:"speedup,omitempty"`
}

func main() {
	concurrency := flag.Int("concurrency", 8, "并发 worker 数")
	requests := flag.Int("requests", 500, "每个场景的请求数")
	warmup := flag.Int("warmup", 20, "正式计时前的预热请求数")
	items := flag.Int("items", 8, "每次批量验真的切片数")
	capacity := flag.Int("cache-capacity", 256, "LRU 容量")
	ttl := flag.Duration("cache-ttl", 5*time.Second, "缓存 TTL（Go duration，如 5s）")
	url := flag.String("url", "", "可选：压测已运行的网关；留空则启动进程内双场景对比")
	out := flag.String("out", "", "可选：JSON 报告输出文件，留空则输出到 stdout")
	cacheLabel := flag.Bool("cache", false, "-url 模式下标记目标网关已开启缓存")
	flag.Parse()

	cfg := config{
		concurrency: *concurrency,
		requests:    *requests,
		warmup:      *warmup,
		items:       *items,
		capacity:    *capacity,
		ttl:         *ttl,
		url:         *url,
		out:         *out,
		cacheLabel:  *cacheLabel,
	}

	if cfg.concurrency < 1 || cfg.requests < 1 || cfg.items < 1 || cfg.capacity < 1 || cfg.warmup < 0 || cfg.ttl <= 0 {
		fatal(errors.New("concurrency/requests/items/cache-capacity must be >= 1, warmup >= 0 and cache-ttl > 0"))
	}

	ctx := context.Background()
	rep := report{
		GeneratedAt:         time.Now().UTC().Format(time.RFC3339),
		Concurrency:         cfg.concurrency,
		RequestsPerScenario: cfg.requests,
		ItemsPerRequest:     cfg.items,
		Scenarios:           make(map[string]scenarioResult),
	}

	if cfg.url != "" {
		rep.Mode = "external"
		items, err := seed(ctx, cfg.url, fmt.Sprintf("bench-%d", time.Now().UnixNano()), cfg.items)
		if err != nil {
			fatal(err)
		}
		label := "external"
		if cfg.cacheLabel {
			label = "cached"
		}
		result := run(ctx, cfg, cfg.url, items)
		result.CacheEnabled = cfg.cacheLabel
		rep.Scenarios[label] = result
	} else {
		rep.Mode = "in-process-mock"
		for _, scenario := range []struct {
			name    string
			enabled bool
		}{
			{name: "direct", enabled: false},
			{name: "cached", enabled: true},
		} {
			backend, err := ledger.NewMockLedger("ragchannel", "trustrag", "")
			if err != nil {
				fatal(err)
			}
			var gw ledger.Ledger = backend
			if scenario.enabled {
				gw, err = cache.NewCachedLedger(backend, cache.Config{
					Enabled:  true,
					Capacity: cfg.capacity,
					TTL:      cfg.ttl,
				})
				if err != nil {
					fatal(err)
				}
			}
			server := httptest.NewServer(api.NewServer(gw))
			items, err := seed(ctx, server.URL, "bench-doc-"+scenario.name, cfg.items)
			if err != nil {
				server.Close()
				fatal(err)
			}
			result := run(ctx, cfg, server.URL, items)
			result.CacheEnabled = scenario.enabled
			rep.Scenarios[scenario.name] = result
			server.Close()
		}
		direct, okDirect := rep.Scenarios["direct"]
		cached, okCached := rep.Scenarios["cached"]
		if okDirect && okCached && direct.TPS > 0 && cached.P50MS > 0 && cached.P95MS > 0 && cached.P99MS > 0 {
			rep.Speedup = &speedup{
				TPSRatio: cached.TPS / direct.TPS,
				P50Ratio: direct.P50MS / cached.P50MS,
				P95Ratio: direct.P95MS / cached.P95MS,
				P99Ratio: direct.P99MS / cached.P99MS,
			}
		}
	}

	if cfg.out != "" {
		file, err := os.Create(cfg.out)
		if err != nil {
			fatal(err)
		}
		defer file.Close()
		if err := json.NewEncoder(file).Encode(rep); err != nil {
			fatal(err)
		}
	} else if err := json.NewEncoder(os.Stdout).Encode(rep); err != nil {
		fatal(err)
	}

	for name, result := range rep.Scenarios {
		fmt.Fprintf(os.Stderr, "[bench] %s: tps=%.1f p50=%.3fms p95=%.3fms p99=%.3fms cache_hit_rate=%.3f errors=%d\n",
			name, result.TPS, result.P50MS, result.P95MS, result.P99MS, result.CacheHitRate, result.Errors)
	}
}

func fatal(err error) {
	fmt.Fprintln(os.Stderr, "[bench] error:", err)
	os.Exit(1)
}

// seed registers one document with a known chunk hash set and approves it via
// two independent organizations, returning verification items for that document.
func seed(ctx context.Context, baseURL, docID string, count int) ([]ledger.VerifyItem, error) {
	hashes := make([]string, count)
	for i := range hashes {
		sum := sha256.Sum256([]byte(fmt.Sprintf("%s#chunk#%d", docID, i)))
		hashes[i] = hex.EncodeToString(sum[:])
	}
	root, err := gwcrypto.ComputeMerkleRoot(hashes)
	if err != nil {
		return nil, err
	}
	register := ledger.RegisterDocumentInput{
		DocID:             docID,
		Version:           1,
		Title:             "Fabric Gateway 压测语料",
		Domain:            "benchmark",
		AuthorOrg:         "org1",
		AuthorSignature:   "bench-demo-signature",
		MerkleRoot:        root,
		ChunkHashes:       hashes,
		RequiredApprovals: 2,
	}
	if err := post(ctx, baseURL+"/api/fabric/documents", map[string]string{"X-Org-Id": "org1"}, register, nil, http.StatusCreated); err != nil {
		return nil, fmt.Errorf("seed register: %w", err)
	}
	for _, org := range []string{"org2", "org3"} {
		approve := map[string]any{"version": 1, "reviewer_org": org, "comment": "bench approval"}
		if err := post(ctx, baseURL+"/api/fabric/documents/"+docID+"/approve", nil, approve, nil, http.StatusOK); err != nil {
			return nil, fmt.Errorf("seed approve (%s): %w", org, err)
		}
	}

	items := make([]ledger.VerifyItem, count)
	for i, hash := range hashes {
		items[i] = ledger.VerifyItem{
			ChunkID:      fmt.Sprintf("%s#v1#%d", docID, i),
			DocID:        docID,
			Version:      1,
			ChunkIndex:   i,
			ObservedHash: hash,
		}
	}
	return items, nil
}

func post(ctx context.Context, url string, headers map[string]string, body any, dst any, wantStatus int) error {
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != wantStatus {
		detail, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("status %d (want %d): %s", resp.StatusCode, wantStatus, detail)
	}
	if dst != nil {
		return json.NewDecoder(resp.Body).Decode(dst)
	}
	_, err = io.Copy(io.Discard, resp.Body)
	return err
}

func run(ctx context.Context, cfg config, baseURL string, items []ledger.VerifyItem) scenarioResult {
	body, err := json.Marshal(ledger.VerifyBatchInput{Mode: ledger.RagModeTrusted, Items: items})
	if err != nil {
		fatal(err)
	}
	for i := 0; i < cfg.warmup; i++ {
		if _, err := verify(ctx, baseURL, body); err != nil {
			fatal(err)
		}
	}

	var next atomic.Int64
	var errorCount, hitCount atomic.Int64
	latencies := make([]float64, 0, cfg.requests)
	var mu sync.Mutex
	var wg sync.WaitGroup
	start := time.Now()
	for worker := 0; worker < cfg.concurrency; worker++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			local := make([]float64, 0, cfg.requests/cfg.concurrency+1)
			for {
				if next.Add(1) > int64(cfg.requests) {
					break
				}
				begin := time.Now()
				hit, err := verify(ctx, baseURL, body)
				local = append(local, float64(time.Since(begin).Microseconds())/1000.0)
				if err != nil {
					errorCount.Add(1)
				}
				if hit {
					hitCount.Add(1)
				}
			}
			mu.Lock()
			latencies = append(latencies, local...)
			mu.Unlock()
		}()
	}
	wg.Wait()
	elapsed := time.Since(start)
	sort.Float64s(latencies)

	var sum float64
	for _, latency := range latencies {
		sum += latency
	}
	avg := 0.0
	if len(latencies) > 0 {
		avg = sum / float64(len(latencies))
	}
	return scenarioResult{
		Requests:         cfg.requests,
		Concurrency:      cfg.concurrency,
		Errors:           errorCount.Load(),
		TPS:              float64(cfg.requests) / elapsed.Seconds(),
		AvgLatencyMS:     avg,
		P50MS:            percentile(latencies, 0.50),
		P95MS:            percentile(latencies, 0.95),
		P99MS:            percentile(latencies, 0.99),
		CacheHitRequests: hitCount.Load(),
		CacheHitRate:     float64(hitCount.Load()) / float64(cfg.requests),
	}
}

func verify(ctx context.Context, baseURL string, body []byte) (bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/api/fabric/verify/batch", bytes.NewReader(body))
	if err != nil {
		return false, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := httpClient.Do(req)
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()
	var result ledger.VerifyBatchResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return false, err
	}
	if resp.StatusCode != http.StatusOK {
		return false, fmt.Errorf("verify/batch status %d", resp.StatusCode)
	}
	return result.CacheHit, nil
}

// percentile uses the nearest-rank method on an already sorted slice.
func percentile(sorted []float64, p float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	index := int(math.Ceil(p*float64(len(sorted)))) - 1
	if index < 0 {
		index = 0
	}
	if index >= len(sorted) {
		index = len(sorted) - 1
	}
	return sorted[index]
}
