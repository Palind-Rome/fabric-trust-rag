package ledger

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// 本文件是「链码 JSON <-> 网关统一模型」的翻译层。
//
// 为什么需要翻译，而不是直接把链码的 JSON 解成 DocumentRecord？
// ------------------------------------------------------------
// 因为两边的 JSON 形状并不完全一致，直接解码会静默丢数据：
//
//   - 时间：链码受 Fabric 合约元数据限制，时间字段是 RFC3339Nano 字符串
//     （"2026-12-10T08:00:00.123456789Z"）；而网关模型用 time.Time，
//     HTTP 响应里序列化成 ISO 字符串。类型不同就必须显式转换；
//   - 可空字段：链码用空字符串 "" 表示「没有意见/原因」，
//     网关模型用 *string 的 nil 表示「没有」——JSON 里 null 与 "" 语义不同，
//     混淆会让前端把「未填写」显示成「空内容」；
//   - 字段缺省：链码的 TamperAlert 没有 block_number，
//     直接解码会得到 0，必须由这里显式声明「live 模式下该值不可得」。
//
// 这一层还承担「契约漂移探测」：链码输出一旦改字段名，json 解码会立刻报错，
// 而不是让前端收到一个缺字段的 200 响应——快速失败原则的又一次应用。
const (
	// wireTimeLayout 是链码写入账本的时间格式（time.RFC3339Nano 的字面常量）。
	wireTimeLayout = time.RFC3339Nano
)

// wireVote 对应链码的 contract.Vote。
// 注意 Comment/Reason 是 string（链码合约元数据不支持 *string），
// 网关模型 VoteRecord 用 *string，因此需要 wireVoteToRecord 做空值转换。
type wireVote struct {
	OrgID     string `json:"org_id"`
	MSPID     string `json:"msp_id"`
	Comment   string `json:"comment"`
	Reason    string `json:"reason"`
	Timestamp string `json:"timestamp"`
}

// wireDocument 对应链码的 contract.KnowledgeRecord。
// 链码里 RegisterInput 是嵌入结构体，JSON 字段被「平铺」到顶层，
// 所以这里也平铺声明，才能和链码的真实输出一一对应。
type wireDocument struct {
	DocID             string     `json:"doc_id"`
	Version           int        `json:"version"`
	Title             string     `json:"title"`
	Domain            string     `json:"domain"`
	AuthorOrg         string     `json:"author_org"`
	AuthorSignature   string     `json:"author_signature"`
	MerkleRoot        string     `json:"merkle_root"`
	ChunkHashes       []string   `json:"chunk_hashes"`
	IPFSCid           string     `json:"ipfs_cid"`
	RequiredApprovals int        `json:"required_approvals"`
	AuthorCertID      string     `json:"author_cert_id"`
	ChunkCount        int        `json:"chunk_count"`
	Status            string     `json:"status"`
	Approvals         []wireVote `json:"approvals"`
	Rejections        []wireVote `json:"rejections"`
	TxID              string     `json:"tx_id"`
	CreatedAt         string     `json:"created_at"`
	UpdatedAt         string     `json:"updated_at"`
}

// wireTamperAlert 对应链码的 contract.TamperAlert（AlertInput + 三个链上字段）。
type wireTamperAlert struct {
	AlertID       string `json:"alert_id"`
	DocID         string `json:"doc_id"`
	Version       int    `json:"version"`
	ChunkIndex    int    `json:"chunk_index"`
	Reason        string `json:"reason"`
	ExpectedHash  string `json:"expected_hash"`
	ObservedHash  string `json:"observed_hash"`
	DetectedByOrg string `json:"detected_by_org"`
	QueryHash     string `json:"query_hash"`
	Timestamp     string `json:"timestamp"`
	TxID          string `json:"tx_id"`
}

// wireVerifyResponse 对应链码 contract.VerifyResponse。
// 单个结果与网关的 VerifyResultItem 字段完全同名同形（含 proof 内的可空字段），
// 因此可以直接复用网关类型，避免一层没有信息增量的壳。
// 例外：链码的 TrustProof 没有 block_number，解出来恒为 0，见 decodeWireVerify。
type wireVerifyResponse struct {
	Results []VerifyResultItem `json:"results"`
}

// decodeWireDocument 把链码返回的单个文档 JSON 解成 DocumentRecord。
// payload 为空视为「链码没按约定返回数据」，直接报错而不是返回零值。
func decodeWireDocument(payload []byte) (DocumentRecord, error) {
	if len(strings.TrimSpace(string(payload))) == 0 {
		return DocumentRecord{}, fmt.Errorf("chaincode returned empty document payload")
	}
	var wire wireDocument
	if err := json.Unmarshal(payload, &wire); err != nil {
		return DocumentRecord{}, fmt.Errorf("decode chaincode document payload: %w", err)
	}
	return wireToDocument(wire)
}

// decodeWireDocumentList 解码文档列表（ListDocuments / GetDocumentHistory）。
// 链码在无数据时返回空数组 []，因此空结果是合法情况，不算错误。
func decodeWireDocumentList(payload []byte) ([]DocumentRecord, error) {
	trimmed := strings.TrimSpace(string(payload))
	if trimmed == "" || trimmed == "null" {
		return []DocumentRecord{}, nil
	}
	var wires []wireDocument
	if err := json.Unmarshal(payload, &wires); err != nil {
		return nil, fmt.Errorf("decode chaincode document list payload: %w", err)
	}
	out := make([]DocumentRecord, 0, len(wires))
	for i, wire := range wires {
		rec, err := wireToDocument(wire)
		if err != nil {
			return nil, fmt.Errorf("decode chaincode document list item #%d: %w", i, err)
		}
		out = append(out, rec)
	}
	return out, nil
}

// decodeWireAlert 解码单条投毒告警。
func decodeWireAlert(payload []byte) (AlertRecord, error) {
	if len(strings.TrimSpace(string(payload))) == 0 {
		return AlertRecord{}, fmt.Errorf("chaincode returned empty alert payload")
	}
	var wire wireTamperAlert
	if err := json.Unmarshal(payload, &wire); err != nil {
		return AlertRecord{}, fmt.Errorf("decode chaincode alert payload: %w", err)
	}
	return wireToAlert(wire)
}

// decodeWireAlertList 解码告警列表（ListTamperAlerts）。
func decodeWireAlertList(payload []byte) ([]AlertRecord, error) {
	trimmed := strings.TrimSpace(string(payload))
	if trimmed == "" || trimmed == "null" {
		return []AlertRecord{}, nil
	}
	var wires []wireTamperAlert
	if err := json.Unmarshal(payload, &wires); err != nil {
		return nil, fmt.Errorf("decode chaincode alert list payload: %w", err)
	}
	out := make([]AlertRecord, 0, len(wires))
	for i, wire := range wires {
		rec, err := wireToAlert(wire)
		if err != nil {
			return nil, fmt.Errorf("decode chaincode alert list item #%d: %w", i, err)
		}
		out = append(out, rec)
	}
	return out, nil
}

// decodeWireVerify 解码 VerifyChunksBatch 的结果。
//
// 前置知识：链码该函数返回 Go 的 string 类型，而 fabric-contract-api-go 的
// 默认序列化器对 string 用 fmt.Sprint 原样输出（不加 JSON 引号），
// 所以 payload 本身就是 JSON 文本，可直接 Unmarshal——
// 这正是链码作者选择返回 string 而非结构体的原因（*string 字段保 null）。
//
// 返回的响应还不完整：verify_latency_ms 需要网关自己计时，
// cache_hit 由缓存封装器决定，故由调用方补齐。
func decodeWireVerify(payload []byte) (VerifyBatchResponse, error) {
	if len(strings.TrimSpace(string(payload))) == 0 {
		return VerifyBatchResponse{}, fmt.Errorf("chaincode returned empty verification payload")
	}
	var wire wireVerifyResponse
	if err := json.Unmarshal(payload, &wire); err != nil {
		return VerifyBatchResponse{}, fmt.Errorf("decode chaincode verification payload: %w", err)
	}
	if wire.Results == nil {
		wire.Results = []VerifyResultItem{}
	}
	// 链码的 TrustProof 不含 block_number 字段（链上没有「这条记录写在第几块」
	// 的自引用），因此 live 模式下 proof.block_number 恒为 0；
	// 这与 mock 模式的差异已在 services/fabric-gateway/README.md 中说明。
	for i := range wire.Results {
		if wire.Results[i].Proof != nil {
			wire.Results[i].Proof.BlockNumber = 0
		}
	}
	return VerifyBatchResponse{Results: wire.Results}, nil
}

// wireToDocument 完成单个文档的字段级转换。
// 任何无法解析的时间都会立刻报错——宁可 500，也不返回时间零值
// （0001-01-01）让前端误以为「1970 年就登记了」。
func wireToDocument(wire wireDocument) (DocumentRecord, error) {
	createdAt, err := parseWireTime("created_at", wire.CreatedAt)
	if err != nil {
		return DocumentRecord{}, err
	}
	updatedAt, err := parseWireTime("updated_at", wire.UpdatedAt)
	if err != nil {
		return DocumentRecord{}, err
	}
	approvals, err := wireVotesToRecords(wire.Approvals)
	if err != nil {
		return DocumentRecord{}, fmt.Errorf("approvals: %w", err)
	}
	rejections, err := wireVotesToRecords(wire.Rejections)
	if err != nil {
		return DocumentRecord{}, fmt.Errorf("rejections: %w", err)
	}
	chunkCount := wire.ChunkCount
	if chunkCount == 0 {
		// 兜底：老数据可能没写 chunk_count，用哈希数组长度推导，
		// 与链码 verifyChunksBatch 的一致性校验口径保持一致。
		chunkCount = len(wire.ChunkHashes)
	}
	if wire.ChunkHashes == nil {
		wire.ChunkHashes = []string{}
	}

	return DocumentRecord{
		DocID:             wire.DocID,
		Version:           wire.Version,
		Title:             wire.Title,
		Domain:            wire.Domain,
		AuthorOrg:         wire.AuthorOrg,
		AuthorMSPID:       wire.AuthorOrg, // 链码里 author_org 就是 MSP ID（如 Org1MSP）
		AuthorSignature:   wire.AuthorSignature,
		MerkleRoot:        wire.MerkleRoot,
		ChunkHashes:       wire.ChunkHashes,
		ChunkCount:        chunkCount,
		IPFSCid:           optionalString(wire.IPFSCid),
		Status:            wire.Status,
		RequiredApprovals: wire.RequiredApprovals,
		Approvals:         approvals,
		Rejections:        rejections,
		TxID:              wire.TxID,
		BlockNumber:       0, // 链码输出不含区块号，见 decodeWireVerify 的说明
		CreatedAt:         createdAt,
		UpdatedAt:         updatedAt,
	}, nil
}

// wireVotesToRecords 批量转换投票记录。
func wireVotesToRecords(wires []wireVote) ([]VoteRecord, error) {
	if wires == nil {
		return []VoteRecord{}, nil
	}
	out := make([]VoteRecord, 0, len(wires))
	for _, wire := range wires {
		ts, err := parseWireTime("timestamp", wire.Timestamp)
		if err != nil {
			return nil, err
		}
		out = append(out, VoteRecord{
			OrgID:     wire.OrgID,
			MSPID:     wire.MSPID,
			Comment:   optionalString(wire.Comment),
			Reason:    optionalString(wire.Reason),
			Timestamp: ts,
		})
	}
	return out, nil
}

// wireToAlert 完成告警字段转换。时间解析失败直接报错（快速失败）：
// 告警是审计证据，静默替换成「当前时间」会让取证时间线变得不可信。
func wireToAlert(wire wireTamperAlert) (AlertRecord, error) {
	ts, err := parseWireTime("timestamp", wire.Timestamp)
	if err != nil {
		return AlertRecord{}, err
	}
	return AlertRecord{
		AlertID:       wire.AlertID,
		DocID:         wire.DocID,
		Version:       wire.Version,
		ChunkIndex:    wire.ChunkIndex,
		Reason:        wire.Reason,
		ExpectedHash:  wire.ExpectedHash,
		ObservedHash:  wire.ObservedHash,
		DetectedByOrg: wire.DetectedByOrg,
		QueryHash:     optionalString(wire.QueryHash),
		Timestamp:     ts,
		TxID:          wire.TxID,
		BlockNumber:   0, // 链码的 TamperAlert 结构不含区块号
	}, nil
}

// parseWireTime 解析链码写入的时间字符串。
// 带字段名的错误信息（"created_at: ..."）在并发日志里能一眼定位问题字段。
func parseWireTime(field, raw string) (time.Time, error) {
	if strings.TrimSpace(raw) == "" {
		return time.Time{}, fmt.Errorf("chaincode field %s is empty, want RFC3339 timestamp", field)
	}
	ts, err := time.Parse(wireTimeLayout, raw)
	if err != nil {
		return time.Time{}, fmt.Errorf("chaincode field %s: parse %q: %w", field, raw, err)
	}
	return ts.UTC(), nil
}

// optionalString 把链码的「空字符串」翻译成网关模型的 nil：
// 空字符串 -> nil（JSON null，表示该字段不存在）；
// 非空字符串 -> 指向副本的指针（避免共享底层数组带来的并发读写风险）。
func optionalString(s string) *string {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	return &s
}
