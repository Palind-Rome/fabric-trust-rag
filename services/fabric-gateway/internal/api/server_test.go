package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/cache"
	gwcrypto "github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/crypto"
	"github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/ledger"
)

func digest(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func doJSON(t *testing.T, client *http.Client, method, url string, headers map[string]string, body any) *http.Response {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode request: %v", err)
		}
	}
	req, err := http.NewRequest(method, url, &buf)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	return resp
}

func TestGatewayHTTPFullFlow(t *testing.T) {
	ml, err := ledger.NewMockLedger("ragchannel", "trustrag", "")
	if err != nil {
		t.Fatalf("NewMockLedger: %v", err)
	}
	ts := httptest.NewServer(NewServer(ml))
	defer ts.Close()
	client := ts.Client()

	// 1. Health check
	resp := doJSON(t, client, http.MethodGet, ts.URL+"/api/fabric/health", nil, nil)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("health status = %d, want 200", resp.StatusCode)
	}
	var health ledger.HealthInfo
	_ = json.NewDecoder(resp.Body).Decode(&health)
	if health.Mode != "mock" || health.Channel != "ragchannel" {
		t.Fatalf("unexpected health: %+v", health)
	}

	// 2. Register document
	hashes := []string{digest("aspirin 300mg"), digest("clopidogrel 300mg")}
	root, err := gwcrypto.ComputeMerkleRoot(hashes)
	if err != nil {
		t.Fatalf("ComputeMerkleRoot: %v", err)
	}

	regResp := doJSON(t, client, http.MethodPost, ts.URL+"/api/fabric/documents", map[string]string{
		"X-Org-Id": "org1",
	}, map[string]any{
		"doc_id":             "med-guideline-001",
		"version":            1,
		"title":              "急性冠脉综合征临床诊疗指南（2025版）",
		"domain":             "medical",
		"author_org":         "Org1MSP",
		"author_signature":   "base64-demo-sig",
		"merkle_root":        root,
		"chunk_hashes":       hashes,
		"required_approvals": 2,
	})
	defer regResp.Body.Close()
	if regResp.StatusCode != http.StatusCreated {
		t.Fatalf("register status = %d, want 201", regResp.StatusCode)
	}
	var doc ledger.DocumentRecord
	_ = json.NewDecoder(regResp.Body).Decode(&doc)
	if doc.Status != ledger.StatusPending || doc.BlockNumber != 1 {
		t.Fatalf("unexpected registered doc: %+v", doc)
	}

	// Mismatched X-Org-Id header vs body fails fast with 400
	badHeaderResp := doJSON(t, client, http.MethodPost, ts.URL+"/api/fabric/documents/med-guideline-001/approve", map[string]string{
		"X-Org-Id": "org3",
	}, map[string]any{
		"version":      1,
		"reviewer_org": "Org2MSP",
	})
	badHeaderResp.Body.Close()
	if badHeaderResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("mismatched org status = %d, want 400", badHeaderResp.StatusCode)
	}

	// 3. Cross-org 2-of-2 approvals
	app1 := doJSON(t, client, http.MethodPost, ts.URL+"/api/fabric/documents/med-guideline-001/approve", nil, map[string]any{
		"version":      1,
		"reviewer_org": "Org2MSP",
		"comment":      "临床规范校验通过",
	})
	app1.Body.Close()
	if app1.StatusCode != http.StatusOK {
		t.Fatalf("approve #1 status = %d, want 200", app1.StatusCode)
	}

	app2 := doJSON(t, client, http.MethodPost, ts.URL+"/api/fabric/documents/med-guideline-001/approve", map[string]string{
		"X-Org-Id": "org3",
	}, map[string]any{
		"version": 1,
		"comment": "审计复核通过",
	})
	defer app2.Body.Close()
	if app2.StatusCode != http.StatusOK {
		t.Fatalf("approve #2 status = %d, want 200", app2.StatusCode)
	}
	var approvedDoc ledger.DocumentRecord
	_ = json.NewDecoder(app2.Body).Decode(&approvedDoc)
	if approvedDoc.Status != ledger.StatusApproved {
		t.Fatalf("expected APPROVED after 2 votes, got %s", approvedDoc.Status)
	}

	// 4. List & Get & History
	listResp := doJSON(t, client, http.MethodGet, ts.URL+"/api/fabric/documents?status=APPROVED&domain=medical", nil, nil)
	defer listResp.Body.Close()
	var listBody struct {
		Items []ledger.DocumentRecord `json:"items"`
		Total int                     `json:"total"`
	}
	_ = json.NewDecoder(listResp.Body).Decode(&listBody)
	if listBody.Total != 1 || listBody.Items[0].DocID != "med-guideline-001" {
		t.Fatalf("unexpected list response: %+v", listBody)
	}

	// 5. Batch verify (1 clean + 1 tampered)
	tamperedHash := digest("aspirin 5000mg")
	verifyResp := doJSON(t, client, http.MethodPost, ts.URL+"/api/fabric/verify/batch", nil, map[string]any{
		"mode": "trusted",
		"items": []map[string]any{
			{
				"chunk_id":      "med-guideline-001#v1#0",
				"doc_id":        "med-guideline-001",
				"version":       1,
				"chunk_index":   0,
				"observed_hash": hashes[0],
			},
			{
				"chunk_id":      "med-guideline-001#v1#1",
				"doc_id":        "med-guideline-001",
				"version":       1,
				"chunk_index":   1,
				"observed_hash": tamperedHash,
			},
		},
	})
	defer verifyResp.Body.Close()
	if verifyResp.StatusCode != http.StatusOK {
		t.Fatalf("verify/batch status = %d, want 200", verifyResp.StatusCode)
	}
	var batch ledger.VerifyBatchResponse
	_ = json.NewDecoder(verifyResp.Body).Decode(&batch)
	if len(batch.Results) != 2 || !batch.Results[0].Valid || batch.Results[0].Proof == nil {
		t.Fatalf("expected clean chunk valid with proof, got %+v", batch.Results)
	}
	if batch.Results[1].Valid || batch.Results[1].Reason != ledger.ReasonHashMismatch {
		t.Fatalf("expected tampered chunk HASH_MISMATCH, got %+v", batch.Results[1])
	}

	// 6. Record tamper alert & list alerts
	alertResp := doJSON(t, client, http.MethodPost, ts.URL+"/api/fabric/alerts", nil, map[string]any{
		"doc_id":          "med-guideline-001",
		"version":         1,
		"chunk_index":     1,
		"reason":          "HASH_MISMATCH",
		"expected_hash":   hashes[1],
		"observed_hash":   tamperedHash,
		"detected_by_org": "Org3MSP",
		"query_hash":      digest("阿司匹林推荐负荷剂量是多少？"),
	})
	defer alertResp.Body.Close()
	if alertResp.StatusCode != http.StatusCreated {
		t.Fatalf("create alert status = %d, want 201", alertResp.StatusCode)
	}

	alertsListResp := doJSON(t, client, http.MethodGet, ts.URL+"/api/fabric/alerts", nil, nil)
	defer alertsListResp.Body.Close()
	var alertsList struct {
		Items []ledger.AlertRecord `json:"items"`
		Total int                  `json:"total"`
	}
	_ = json.NewDecoder(alertsListResp.Body).Decode(&alertsList)
	if alertsList.Total != 1 || alertsList.Items[0].Reason != ledger.ReasonHashMismatch {
		t.Fatalf("unexpected alerts list: %+v", alertsList)
	}

	// 7. Revoke document & check history
	revResp := doJSON(t, client, http.MethodPost, ts.URL+"/api/fabric/documents/med-guideline-001/revoke", map[string]string{
		"X-Org-Id": "org3",
	}, map[string]any{
		"version": 1,
		"reason":  "演示吊销旧版本",
	})
	revResp.Body.Close()
	if revResp.StatusCode != http.StatusOK {
		t.Fatalf("revoke status = %d, want 200", revResp.StatusCode)
	}

	histResp := doJSON(t, client, http.MethodGet, ts.URL+"/api/fabric/documents/med-guideline-001/history", nil, nil)
	defer histResp.Body.Close()
	var histBody struct {
		DocID    string                  `json:"doc_id"`
		Versions []ledger.DocumentRecord `json:"versions"`
	}
	_ = json.NewDecoder(histResp.Body).Decode(&histBody)
	if len(histBody.Versions) != 1 || histBody.Versions[0].Status != ledger.StatusRevoked {
		t.Fatalf("unexpected history after revoke: %+v", histBody)
	}
}

func TestBlockStatusEndpointReportsCacheStats(t *testing.T) {
	ml, err := ledger.NewMockLedger("ragchannel", "trustrag", "")
	if err != nil {
		t.Fatalf("NewMockLedger: %v", err)
	}
	cached, err := cache.NewCachedLedger(ml, cache.Config{Enabled: true, Capacity: 4, TTL: time.Second})
	if err != nil {
		t.Fatalf("NewCachedLedger: %v", err)
	}
	ts := httptest.NewServer(NewServer(cached))
	defer ts.Close()

	// Seed one approved document so the second request is a real cache hit.
	hashes := []string{digest("status-chunk")}
	root, err := gwcrypto.ComputeMerkleRoot(hashes)
	if err != nil {
		t.Fatalf("ComputeMerkleRoot: %v", err)
	}
	ctx := context.Background()
	if _, err := ml.RegisterDocument(ctx, ledger.RegisterDocumentInput{
		DocID: "status-doc", Version: 1, Title: "区块状态测试", Domain: "test",
		AuthorOrg: "org1", AuthorSignature: "demo-signature", MerkleRoot: root,
		ChunkHashes: hashes, RequiredApprovals: 2,
	}); err != nil {
		t.Fatalf("RegisterDocument: %v", err)
	}
	for _, org := range []string{"org2", "org3"} {
		if _, err := ml.ApproveDocument(ctx, ledger.GovernanceActionInput{DocID: "status-doc", Version: 1, Actor: org}); err != nil {
			t.Fatalf("ApproveDocument(%s): %v", org, err)
		}
	}
	items := []ledger.VerifyItem{{ChunkID: "status-doc#v1#0", DocID: "status-doc", Version: 1, ChunkIndex: 0, ObservedHash: hashes[0]}}
	in := ledger.VerifyBatchInput{Mode: ledger.RagModeTrusted, Items: items}
	for i := 0; i < 2; i++ {
		resp := doJSON(t, ts.Client(), http.MethodPost, ts.URL+"/api/fabric/verify/batch", nil, in)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("verify/batch status = %d, want 200", resp.StatusCode)
		}
	}

	resp := doJSON(t, ts.Client(), http.MethodGet, ts.URL+"/api/fabric/blocks/status", nil, nil)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("blocks/status status = %d, want 200", resp.StatusCode)
	}
	var status ledger.BlockStatus
	if err := json.NewDecoder(resp.Body).Decode(&status); err != nil {
		t.Fatalf("decode block status: %v", err)
	}
	if status.Mode != "mock" || status.BlockHeight < 0 || status.Cache.TTLMs != 1000 {
		t.Fatalf("unexpected block status: %+v", status)
	}
	if !status.Cache.Enabled || status.Cache.Hits < 1 || status.Cache.Misses < 1 || status.Cache.Entries != 1 || status.Cache.HitRate <= 0 {
		t.Fatalf("unexpected cache stats: %+v", status.Cache)
	}
}
