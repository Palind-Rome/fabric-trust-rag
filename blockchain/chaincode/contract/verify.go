package contract

import (
	"encoding/json"
	"fmt"
	"github.com/hyperledger/fabric-contract-api-go/contractapi"
)

type VerifyItem struct {
	ChunkID      string `json:"chunk_id"`
	DocID        string `json:"doc_id"`
	Version      int    `json:"version"`
	ChunkIndex   int    `json:"chunk_index"`
	ObservedHash string `json:"observed_hash"`
}
type VerifyInput struct {
	Mode  string       `json:"mode,omitempty"`
	Items []VerifyItem `json:"items"`
}
type TrustProof struct {
	TxID       string   `json:"tx_id"`
	AuthorOrg  string   `json:"author_org"`
	Approvers  []string `json:"approvers"`
	MerkleRoot string   `json:"merkle_root"`
	ChunkHash  string   `json:"chunk_hash"`
	Version    int      `json:"version"`
}
type VerifyResult struct {
	ChunkID         string      `json:"chunk_id"`
	Valid           bool        `json:"valid"`
	Reason          string      `json:"reason"`
	ExpectedHash    *string     `json:"expected_hash"`
	DocStatus       *string     `json:"doc_status"`
	IsLatestVersion bool        `json:"is_latest_version"`
	Proof           *TrustProof `json:"proof"`
}
type VerifyResponse struct {
	Results []VerifyResult `json:"results"`
}

// VerifyChunksBatch 始终执行完整可信校验，不提供绕过审核的链码开关。
// 耗时、缓存命中和提交区块高度由网关补充，不在背书执行中取本地时间或伪造高度。
func (s *SmartContract) VerifyChunksBatch(ctx contractapi.TransactionContextInterface, inputJSON string) (string, error) {
	response, err := s.verifyChunksBatch(ctx, inputJSON)
	if err != nil {
		return "", err
	}
	// Fabric 1.x 合约元数据不支持 *string；返回 JSON 保留契约要求的 null。
	data, err := json.Marshal(response)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

func (s *SmartContract) verifyChunksBatch(ctx contractapi.TransactionContextInterface, inputJSON string) (*VerifyResponse, error) {
	var in VerifyInput
	if err := json.Unmarshal([]byte(inputJSON), &in); err != nil {
		return nil, fmt.Errorf("INVALID_REQUEST: %w", err)
	}
	if in.Mode != "" && in.Mode != "trusted" {
		return nil, fmt.Errorf("INVALID_REQUEST: chaincode verification requires trusted mode")
	}
	if len(in.Items) == 0 || len(in.Items) > 1000 {
		return nil, fmt.Errorf("INVALID_REQUEST: batch must contain 1..1000 items")
	}
	// 单批内按文档版本复用读取，缓存仅存在于本次调用，不能跨交易复用。
	documents := map[string]*KnowledgeRecord{}
	latestVersions := map[string]int{}
	response := &VerifyResponse{Results: make([]VerifyResult, 0, len(in.Items))}
	for _, item := range in.Items {
		key, err := documentKey(ctx, item.DocID, item.Version)
		if err != nil {
			return nil, err
		}
		if item.ChunkID != fmt.Sprintf("%s#v%d#%d", item.DocID, item.Version, item.ChunkIndex) {
			return nil, fmt.Errorf("INVALID_REQUEST: chunk_id does not match document coordinates")
		}
		if _, err := hashBytes(item.ObservedHash); err != nil {
			return nil, err
		}
		rec, loaded := documents[key]
		if !loaded {
			data, err := ctx.GetStub().GetState(key)
			if err != nil {
				return nil, fmt.Errorf("read verification document: %w", err)
			}
			if data != nil {
				rec = new(KnowledgeRecord)
				if err := json.Unmarshal(data, rec); err != nil {
					return nil, fmt.Errorf("decode verification document: %w", err)
				}
			}
			documents[key] = rec
		}
		latest, loaded := latestVersions[item.DocID]
		if !loaded {
			latest, err = latestApproved(ctx, item.DocID)
			if err != nil {
				return nil, err
			}
			latestVersions[item.DocID] = latest
		}
		result := VerifyResult{ChunkID: item.ChunkID, Reason: "UNREGISTERED"}
		if rec == nil {
			if latest > item.Version {
				result.Reason = "REVOKED_OR_STALE"
			}
			response.Results = append(response.Results, result)
			continue
		}
		if rec.ChunkCount != len(rec.ChunkHashes) {
			return nil, fmt.Errorf("corrupt document chunk count")
		}
		status := rec.Status
		result.DocStatus = &status
		result.IsLatestVersion = latest == item.Version
		if item.ChunkIndex < 0 || item.ChunkIndex >= len(rec.ChunkHashes) {
			result.Reason = "CHUNK_INDEX_OUT_OF_RANGE"
			response.Results = append(response.Results, result)
			continue
		}
		expected := rec.ChunkHashes[item.ChunkIndex]
		result.ExpectedHash = &expected
		switch rec.Status {
		case "PENDING":
			result.Reason = "NOT_APPROVED"
		case "REJECTED", "REVOKED":
			result.Reason = "REVOKED_OR_STALE"
		case "APPROVED":
			if !result.IsLatestVersion {
				result.Reason = "REVOKED_OR_STALE"
			} else if expected != item.ObservedHash {
				result.Reason = "HASH_MISMATCH"
			} else {
				result.Reason = "OK"
				result.Valid = true
			}
		default:
			return nil, fmt.Errorf("corrupt document status %q", rec.Status)
		}
		if result.Valid {
			approvers := make([]string, 0, len(rec.Approvals))
			for _, vote := range rec.Approvals {
				approvers = append(approvers, vote.MSPID)
			}
			result.Proof = &TrustProof{TxID: rec.TxID, AuthorOrg: rec.AuthorOrg, Approvers: approvers, MerkleRoot: rec.MerkleRoot, ChunkHash: expected, Version: rec.Version}
		}
		response.Results = append(response.Results, result)
	}
	return response, nil
}
