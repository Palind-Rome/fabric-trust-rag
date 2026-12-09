package contract

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/hyperledger/fabric-contract-api-go/contractapi"
)

// 所有键和时间均由交易上下文确定，保证不同背书节点得到一致结果。
func documentKey(ctx contractapi.TransactionContextInterface, id string, version int) (string, error) {
	if strings.TrimSpace(id) == "" || version < 1 {
		return "", fmt.Errorf("INVALID_REQUEST: doc_id and positive version required")
	}
	return ctx.GetStub().CreateCompositeKey("document", []string{id, strconv.Itoa(version)})
}

func txTime(ctx contractapi.TransactionContextInterface) (string, error) {
	ts, err := ctx.GetStub().GetTxTimestamp()
	if err != nil {
		return "", fmt.Errorf("transaction timestamp: %w", err)
	}
	if ts == nil {
		return "", fmt.Errorf("transaction timestamp missing")
	}
	return time.Unix(ts.Seconds, int64(ts.Nanos)).UTC().Format(time.RFC3339Nano), nil
}

func orgID(msp string) string {
	switch msp {
	case "Org1MSP":
		return "org1"
	case "Org2MSP":
		return "org2"
	case "Org3MSP":
		return "org3"
	}
	return ""
}

func hashBytes(s string) ([]byte, error) {
	if len(s) != 64 || strings.ToLower(s) != s {
		return nil, fmt.Errorf("INVALID_REQUEST: hash must be 64 lowercase hex characters")
	}
	b, err := hex.DecodeString(s)
	if err != nil {
		return nil, fmt.Errorf("INVALID_REQUEST: invalid hash: %w", err)
	}
	return b, nil
}

func merkleRoot(hashes []string) (string, error) {
	if len(hashes) == 0 {
		return "", fmt.Errorf("INVALID_REQUEST: empty chunks")
	}
	level := make([][]byte, len(hashes))
	for i, h := range hashes {
		b, err := hashBytes(h)
		if err != nil {
			return "", err
		}
		level[i] = b
	}
	for len(level) > 1 {
		next := make([][]byte, 0, (len(level)+1)/2)
		for i := 0; i < len(level); i += 2 {
			j := i + 1
			if j == len(level) {
				j = i
			}
			pair := append(append([]byte{}, level[i]...), level[j]...)
			h := sha256.Sum256(pair)
			next = append(next, h[:])
		}
		level = next
	}
	return hex.EncodeToString(level[0]), nil
}

// RegisterDocument 接受与 REST 契约一致的 JSON；签名公钥绑定到 Fabric 调用者证书。
func (s *SmartContract) RegisterDocument(ctx contractapi.TransactionContextInterface, inputJSON string) (*KnowledgeRecord, error) {
	var in RegisterInput
	if err := json.Unmarshal([]byte(inputJSON), &in); err != nil {
		return nil, fmt.Errorf("INVALID_REQUEST: %w", err)
	}
	key, err := documentKey(ctx, in.DocID, in.Version)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(in.Title) == "" || strings.TrimSpace(in.Domain) == "" {
		return nil, fmt.Errorf("INVALID_REQUEST: title and domain required")
	}
	msp, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return nil, fmt.Errorf("identity MSP: %w", err)
	}
	if (msp != "Org1MSP" && msp != "Org2MSP") || in.AuthorOrg != msp {
		return nil, fmt.Errorf("FORBIDDEN: contributor identity must match author_org")
	}
	if in.RequiredApprovals == 0 {
		in.RequiredApprovals = 2
	}
	// 两名 reviewer 中，贡献机构不能自审；拒绝无法达成的门槛。
	maxApprovals := 2
	if msp == "Org2MSP" {
		maxApprovals = 1
	}
	if in.RequiredApprovals < 1 || in.RequiredApprovals > maxApprovals {
		return nil, fmt.Errorf("INVALID_REQUEST: unattainable required_approvals")
	}
	root, err := merkleRoot(in.ChunkHashes)
	if err != nil {
		return nil, err
	}
	if _, err := hashBytes(in.MerkleRoot); err != nil {
		return nil, err
	}
	if root != in.MerkleRoot {
		return nil, fmt.Errorf("INVALID_REQUEST: merkle_root mismatch")
	}
	signature, err := base64.StdEncoding.Strict().DecodeString(in.AuthorSignature)
	if err != nil {
		return nil, fmt.Errorf("INVALID_REQUEST: signature encoding: %w", err)
	}
	cert, err := ctx.GetClientIdentity().GetX509Certificate()
	if err != nil {
		return nil, fmt.Errorf("identity certificate: %w", err)
	}
	if cert == nil {
		return nil, fmt.Errorf("FORBIDDEN: X.509 certificate required")
	}
	payload := []byte(fmt.Sprintf("%s:%d:%s", in.DocID, in.Version, in.MerkleRoot))
	valid := false
	switch pub := cert.PublicKey.(type) {
	case *ecdsa.PublicKey:
		digest := sha256.Sum256(payload)
		valid = ecdsa.VerifyASN1(pub, digest[:], signature)
	case ed25519.PublicKey:
		valid = ed25519.Verify(pub, payload, signature)
	}
	if !valid {
		return nil, fmt.Errorf("FORBIDDEN: invalid author signature")
	}
	existing, err := ctx.GetStub().GetState(key)
	if err != nil {
		return nil, fmt.Errorf("read document: %w", err)
	}
	if existing != nil {
		return nil, fmt.Errorf("CONFLICT: document version already exists")
	}
	// 版本必须单调递增，并禁止其他机构抢占已有文档的后续版本。
	records, err := s.documentVersions(ctx, in.DocID)
	if err != nil {
		return nil, err
	}
	for _, old := range records {
		if old.AuthorOrg != msp {
			return nil, fmt.Errorf("FORBIDDEN: document belongs to another organization")
		}
		if old.Version >= in.Version {
			return nil, fmt.Errorf("CONFLICT: version must increase")
		}
	}
	stamp, err := txTime(ctx)
	if err != nil {
		return nil, err
	}
	certID, err := ctx.GetClientIdentity().GetID()
	if err != nil {
		return nil, fmt.Errorf("identity ID: %w", err)
	}
	rec := &KnowledgeRecord{RegisterInput: in, AuthorCertID: certID, ChunkCount: len(in.ChunkHashes), Status: "PENDING", Approvals: []Vote{}, Rejections: []Vote{}, TxID: ctx.GetStub().GetTxID(), CreatedAt: stamp, UpdatedAt: stamp}
	if err := saveDocument(ctx, rec); err != nil {
		return nil, err
	}
	return rec, nil
}

func saveDocument(ctx contractapi.TransactionContextInterface, rec *KnowledgeRecord) error {
	key, err := documentKey(ctx, rec.DocID, rec.Version)
	if err != nil {
		return err
	}
	data, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	if err := ctx.GetStub().PutState(key, data); err != nil {
		return fmt.Errorf("write document: %w", err)
	}
	historyKey, err := ctx.GetStub().CreateCompositeKey("documentHistory", []string{rec.DocID, strconv.Itoa(rec.Version), ctx.GetStub().GetTxID()})
	if err != nil {
		return err
	}
	if err := ctx.GetStub().PutState(historyKey, data); err != nil {
		return fmt.Errorf("write document history: %w", err)
	}
	return nil
}

func (s *SmartContract) documentVersions(ctx contractapi.TransactionContextInterface, id string) ([]*KnowledgeRecord, error) {
	attrs := []string{}
	if id != "" {
		attrs = append(attrs, id)
	}
	it, err := ctx.GetStub().GetStateByPartialCompositeKey("document", attrs)
	if err != nil {
		return nil, fmt.Errorf("query documents: %w", err)
	}
	defer it.Close()
	out := []*KnowledgeRecord{}
	for it.HasNext() {
		kv, err := it.Next()
		if err != nil {
			return nil, err
		}
		var rec KnowledgeRecord
		if err := json.Unmarshal(kv.Value, &rec); err != nil {
			return nil, fmt.Errorf("decode document: %w", err)
		}
		out = append(out, &rec)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].DocID != out[j].DocID {
			return out[i].DocID < out[j].DocID
		}
		return out[i].Version < out[j].Version
	})
	return out, nil
}

// version=0 查询最新登记版本；指定正整数查询历史版本。
func (s *SmartContract) GetDocument(ctx contractapi.TransactionContextInterface, id string, version int) (*KnowledgeRecord, error) {
	if strings.TrimSpace(id) == "" || version < 0 {
		return nil, fmt.Errorf("INVALID_REQUEST: invalid document identity")
	}
	if version == 0 {
		records, err := s.documentVersions(ctx, id)
		if err != nil {
			return nil, err
		}
		if len(records) == 0 {
			return nil, fmt.Errorf("NOT_FOUND: document")
		}
		return records[len(records)-1], nil
	}
	key, err := documentKey(ctx, id, version)
	if err != nil {
		return nil, err
	}
	data, err := ctx.GetStub().GetState(key)
	if err != nil {
		return nil, err
	}
	if data == nil {
		return nil, fmt.Errorf("NOT_FOUND: document version")
	}
	var rec KnowledgeRecord
	if err := json.Unmarshal(data, &rec); err != nil {
		return nil, err
	}
	return &rec, nil
}

// ListDocuments 返回每份文档的最新登记版本，再按状态与领域过滤。
func (s *SmartContract) ListDocuments(ctx contractapi.TransactionContextInterface, status, domain string) ([]*KnowledgeRecord, error) {
	switch status {
	case "", "PENDING", "APPROVED", "REJECTED", "REVOKED":
	default:
		return nil, fmt.Errorf("INVALID_REQUEST: invalid status")
	}
	records, err := s.documentVersions(ctx, "")
	if err != nil {
		return nil, err
	}
	out := []*KnowledgeRecord{}
	for i, rec := range records {
		if i+1 < len(records) && records[i+1].DocID == rec.DocID {
			continue
		}
		if (status == "" || status == rec.Status) && (domain == "" || domain == rec.Domain) {
			out = append(out, rec)
		}
	}
	return out, nil
}
