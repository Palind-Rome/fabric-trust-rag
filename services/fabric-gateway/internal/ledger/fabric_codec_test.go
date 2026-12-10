package ledger

import (
	"strings"
	"testing"
	"time"
)

// sampleDocumentPayload 是一条与链码 KnowledgeRecord 完全同形的 JSON，
// 覆盖：平铺的嵌入结构字段、字符串时间、空字符串的 comment/reason。
const sampleDocumentPayload = `{
  "doc_id": "med-guideline-001",
  "version": 1,
  "title": "高血压诊疗指南",
  "domain": "medical",
  "author_org": "Org1MSP",
  "author_signature": "base64-signature",
  "merkle_root": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "chunk_hashes": [
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
  ],
  "ipfs_cid": "",
  "required_approvals": 2,
  "author_cert_id": "x509::/CN=contributor::id",
  "chunk_count": 2,
  "status": "APPROVED",
  "approvals": [
    {"org_id": "org2", "msp_id": "Org2MSP", "comment": "同意", "reason": "", "timestamp": "2026-12-01T03:04:05.123456789Z"},
    {"org_id": "org3", "msp_id": "Org3MSP", "comment": "", "reason": "", "timestamp": "2026-12-01T04:00:00Z"}
  ],
  "rejections": [],
  "tx_id": "tx-abc123",
  "created_at": "2026-12-01T03:00:00.123456789Z",
  "updatedAt": "2026-12-01T04:00:00Z"
}`

// TestDecodeWireDocument 验证单文档解码的关键映射：
// 时间 -> time.Time、空字符串 -> nil 指针、author_org -> 双字段。
func TestDecodeWireDocument(t *testing.T) {
	// 链码输出使用 updated_at（这里样本里笔误成 updatedAt 正好顺带验证：
	// 未声明字段被忽略，updated_at 缺失会被 parseWireTime 拦下）。
	payload := strings.Replace(sampleDocumentPayload, `"updatedAt"`, `"updated_at"`, 1)
	rec, err := decodeWireDocument([]byte(payload))
	if err != nil {
		t.Fatalf("解码不应失败: %v", err)
	}
	if rec.DocID != "med-guideline-001" || rec.Version != 1 {
		t.Fatalf("基础字段错误: %+v", rec)
	}
	if rec.AuthorOrg != "Org1MSP" || rec.AuthorMSPID != "Org1MSP" {
		t.Fatalf("机构字段应同时填充 author_org/author_msp_id: %+v", rec)
	}
	if rec.IPFSCid != nil {
		t.Fatalf("空 ipfs_cid 应解成 nil, got %q", *rec.IPFSCid)
	}
	if rec.ChunkCount != 2 || len(rec.ChunkHashes) != 2 {
		t.Fatalf("切片信息错误: count=%d len=%d", rec.ChunkCount, len(rec.ChunkHashes))
	}
	if rec.Status != StatusApproved || rec.RequiredApprovals != 2 {
		t.Fatalf("状态/门槛错误: %+v", rec)
	}
	if len(rec.Approvals) != 2 {
		t.Fatalf("应有 2 条批准记录, got %d", len(rec.Approvals))
	}
	if rec.Approvals[0].Comment == nil || *rec.Approvals[0].Comment != "同意" {
		t.Fatalf("第一条批准的 comment 应保留: %+v", rec.Approvals[0])
	}
	if rec.Approvals[1].Comment != nil {
		t.Fatalf("空 comment 应解成 nil, got %q", *rec.Approvals[1].Comment)
	}
	if rec.Approvals[0].Reason != nil {
		t.Fatalf("空 reason 应解成 nil, got %q", *rec.Approvals[0].Reason)
	}
	wantTS := time.Date(2026, 12, 1, 3, 4, 5, 123456789, time.UTC)
	if !rec.Approvals[0].Timestamp.Equal(wantTS) {
		t.Fatalf("投票时间解析错误: got %v, want %v", rec.Approvals[0].Timestamp, wantTS)
	}
	if rec.CreatedAt.Location() != time.UTC {
		t.Fatalf("时间应归一化到 UTC, got %v", rec.CreatedAt.Location())
	}
	if rec.BlockNumber != 0 {
		t.Fatalf("链码输出没有区块号, 应为 0, got %d", rec.BlockNumber)
	}
	if rec.TxID != "tx-abc123" {
		t.Fatalf("tx_id 未透传: %q", rec.TxID)
	}
}

// TestDecodeWireDocumentRejectsBadTime 确认时间字段损坏时立刻报错，
// 不返回「时间零值」的脏数据。
func TestDecodeWireDocumentRejectsBadTime(t *testing.T) {
	payload := strings.Replace(sampleDocumentPayload, `"2026-12-01T03:00:00.123456789Z"`, `"not-a-time"`, 1)
	if _, err := decodeWireDocument([]byte(payload)); err == nil {
		t.Fatal("损坏的 created_at 应当报错")
	} else if !strings.Contains(err.Error(), "created_at") {
		t.Fatalf("错误应指明字段名, got %v", err)
	}
	if _, err := decodeWireDocument([]byte("")); err == nil {
		t.Fatal("空 payload 应当报错")
	}
	if _, err := decodeWireDocument([]byte("{invalid json")); err == nil {
		t.Fatal("非法 JSON 应当报错")
	}
}

// TestDecodeWireDocumentList 覆盖列表解码：空数组合法、null 视为空列表。
func TestDecodeWireDocumentList(t *testing.T) {
	list := "[" + strings.Replace(sampleDocumentPayload, `"updatedAt"`, `"updated_at"`, 1) + "]"
	recs, err := decodeWireDocumentList([]byte(list))
	if err != nil || len(recs) != 1 {
		t.Fatalf("列表解码失败: err=%v len=%d", err, len(recs))
	}
	for _, empty := range []string{"", "[]", "null"} {
		recs, err := decodeWireDocumentList([]byte(empty))
		if err != nil {
			t.Fatalf("空输入 %q 不应报错: %v", empty, err)
		}
		if len(recs) != 0 {
			t.Fatalf("空输入 %q 应得到空列表", empty)
		}
	}
}

// TestDecodeWireAlert 验证告警解码与可空字段处理。
func TestDecodeWireAlert(t *testing.T) {
	payload := `{
  "alert_id": "alert-abc",
  "doc_id": "med-guideline-001",
  "version": 1,
  "chunk_index": 0,
  "reason": "HASH_MISMATCH",
  "expected_hash": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "observed_hash": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
  "detected_by_org": "Org3MSP",
  "query_hash": "",
  "timestamp": "2026-12-02T10:00:00Z",
  "tx_id": "tx-alert-1"
}`
	rec, err := decodeWireAlert([]byte(payload))
	if err != nil {
		t.Fatalf("告警解码不应失败: %v", err)
	}
	if rec.AlertID != "alert-abc" || rec.Reason != ReasonHashMismatch {
		t.Fatalf("告警字段错误: %+v", rec)
	}
	if rec.QueryHash != nil {
		t.Fatalf("空 query_hash 应解成 nil, got %q", *rec.QueryHash)
	}
	if rec.BlockNumber != 0 {
		t.Fatalf("链码告警不含区块号, got %d", rec.BlockNumber)
	}
	if _, err := decodeWireAlert([]byte(`{"timestamp":"bad"}`)); err == nil {
		t.Fatal("损坏时间的告警应报错")
	}
}

// TestDecodeWireVerify 验证验真响应解码：
// 结果顺序保持、proof 被解析、block_number 显式归零、空结果可容忍。
func TestDecodeWireVerify(t *testing.T) {
	payload := `{
  "results": [
    {
      "chunk_id": "med-guideline-001#v1#0",
      "valid": true,
      "reason": "OK",
      "expected_hash": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "doc_status": "APPROVED",
      "is_latest_version": true,
      "proof": {
        "tx_id": "tx-abc123",
        "author_org": "Org1MSP",
        "approvers": ["Org2MSP", "Org3MSP"],
        "merkle_root": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "chunk_hash": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        "version": 1
      }
    },
    {
      "chunk_id": "ghost#v1#0",
      "valid": false,
      "reason": "UNREGISTERED",
      "expected_hash": null,
      "doc_status": null,
      "is_latest_version": false,
      "proof": null
    }
  ]
}`
	resp, err := decodeWireVerify([]byte(payload))
	if err != nil {
		t.Fatalf("验真响应解码失败: %v", err)
	}
	if len(resp.Results) != 2 {
		t.Fatalf("应有 2 条结果, got %d", len(resp.Results))
	}
	first := resp.Results[0]
	if !first.Valid || first.Reason != ReasonOK || first.Proof == nil {
		t.Fatalf("第一条结果错误: %+v", first)
	}
	if first.Proof.BlockNumber != 0 {
		t.Fatalf("live 模式 proof.block_number 应为 0, got %d", first.Proof.BlockNumber)
	}
	if len(first.Proof.Approvers) != 2 || first.Proof.Approvers[0] != "Org2MSP" {
		t.Fatalf("approvers 解析错误: %+v", first.Proof.Approvers)
	}
	second := resp.Results[1]
	if second.Valid || second.ExpectedHash != nil || second.DocStatus != nil || second.Proof != nil {
		t.Fatalf("可空字段应全部为 nil: %+v", second)
	}
	if resp.CacheHit {
		t.Fatal("链码输出不含缓存信息, cache_hit 应保持零值")
	}

	// 空结果与畸形输入。
	empty, err := decodeWireVerify([]byte(`{"results":[]}`))
	if err != nil || len(empty.Results) != 0 {
		t.Fatalf("空结果应可解码: %v", err)
	}
	if _, err := decodeWireVerify([]byte(`{"results":null}`)); err != nil || len(empty.Results) != 0 {
		t.Fatalf("null results 应解成空切片: %v", err)
	}
	if _, err := decodeWireVerify([]byte("oops")); err == nil {
		t.Fatal("畸形 JSON 应当报错")
	}
	if _, err := decodeWireVerify([]byte("  ")); err == nil {
		t.Fatal("空 payload 应当报错")
	}
}

// TestOptionalString 覆盖空字符串 <-> nil 的转换规则。
func TestOptionalString(t *testing.T) {
	if optionalString("") != nil || optionalString("   ") != nil {
		t.Fatal("空白字符串应转成 nil")
	}
	got := optionalString(" abc ")
	if got == nil || *got != "abc" {
		t.Fatalf("非空字符串应裁剪后返回指针, got %v", got)
	}
}
