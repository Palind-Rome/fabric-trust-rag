package contract

import (
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/hyperledger/fabric-contract-api-go/contractapi"
)

func latestKey(ctx contractapi.TransactionContextInterface, id string) (string, error) {
	return ctx.GetStub().CreateCompositeKey("latestApprovedVersion", []string{id})
}
func latestApproved(ctx contractapi.TransactionContextInterface, id string) (int, error) {
	key, err := latestKey(ctx, id)
	if err != nil {
		return 0, err
	}
	data, err := ctx.GetStub().GetState(key)
	if err != nil {
		return 0, fmt.Errorf("read latest approved version: %w", err)
	}
	if data == nil {
		return 0, nil
	}
	v, err := strconv.Atoi(string(data))
	if err != nil || v < 1 {
		return 0, fmt.Errorf("invalid latest approved version state")
	}
	return v, nil
}

func (s *SmartContract) govern(ctx contractapi.TransactionContextInterface, id string, version int, action, note string) (*KnowledgeRecord, error) {
	if version < 1 {
		return nil, fmt.Errorf("INVALID_REQUEST: positive version required")
	}
	msp, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return nil, fmt.Errorf("identity MSP: %w", err)
	}
	if action == "revoke" {
		if msp != "Org3MSP" {
			return nil, fmt.Errorf("FORBIDDEN: auditor required")
		}
	} else if msp != "Org2MSP" && msp != "Org3MSP" {
		return nil, fmt.Errorf("FORBIDDEN: reviewer required")
	}
	rec, err := s.GetDocument(ctx, id, version)
	if err != nil {
		return nil, err
	}
	if action != "revoke" && rec.AuthorOrg == msp {
		return nil, fmt.Errorf("FORBIDDEN: contributor cannot review its own document")
	}
	if action == "revoke" {
		if rec.Status != "APPROVED" {
			return nil, fmt.Errorf("CONFLICT: only approved document can be revoked")
		}
	} else {
		if rec.Status != "PENDING" {
			return nil, fmt.Errorf("CONFLICT: only pending document can be reviewed")
		}
		for _, vote := range append(append([]Vote{}, rec.Approvals...), rec.Rejections...) {
			if vote.MSPID == msp {
				return nil, fmt.Errorf("CONFLICT: organization already voted")
			}
		}
	}
	if action != "approve" && strings.TrimSpace(note) == "" {
		return nil, fmt.Errorf("INVALID_REQUEST: reason required")
	}
	stamp, err := txTime(ctx)
	if err != nil {
		return nil, err
	}
	vote := Vote{OrgID: orgID(msp), MSPID: msp, Timestamp: stamp}
	switch action {
	case "approve":
		vote.Comment = note
		rec.Approvals = append(rec.Approvals, vote)
		if len(rec.Approvals) >= rec.RequiredApprovals {
			latest, err := latestApproved(ctx, id)
			if err != nil {
				return nil, err
			}
			if version < latest {
				return nil, fmt.Errorf("CONFLICT: newer approved version exists")
			}
			key, err := latestKey(ctx, id)
			if err != nil {
				return nil, err
			}
			if err := ctx.GetStub().PutState(key, []byte(strconv.Itoa(version))); err != nil {
				return nil, fmt.Errorf("write latest approved version: %w", err)
			}
			rec.Status = "APPROVED"
		}
	case "reject":
		vote.Reason = note
		rec.Rejections = append(rec.Rejections, vote)
		rec.Status = "REJECTED"
	case "revoke":
		vote.Reason = note
		rec.Rejections = append(rec.Rejections, vote)
		rec.Status = "REVOKED"
	}
	// 吊销不回退水位，防止旧知识因新版本吊销而意外恢复有效。
	rec.UpdatedAt = stamp
	rec.TxID = ctx.GetStub().GetTxID()
	if err := saveDocument(ctx, rec); err != nil {
		return nil, err
	}
	return rec, nil
}

func (s *SmartContract) ApproveDocument(ctx contractapi.TransactionContextInterface, id string, version int, comment string) (*KnowledgeRecord, error) {
	return s.govern(ctx, id, version, "approve", comment)
}
func (s *SmartContract) RejectDocument(ctx contractapi.TransactionContextInterface, id string, version int, reason string) (*KnowledgeRecord, error) {
	return s.govern(ctx, id, version, "reject", reason)
}
func (s *SmartContract) RevokeDocument(ctx contractapi.TransactionContextInterface, id string, version int, reason string) (*KnowledgeRecord, error) {
	return s.govern(ctx, id, version, "revoke", reason)
}

// GetDocumentHistory 读取账本中的不可覆盖快照，保留每个版本的登记及治理变化。
func (s *SmartContract) GetDocumentHistory(ctx contractapi.TransactionContextInterface, id string) ([]*KnowledgeRecord, error) {
	if strings.TrimSpace(id) == "" {
		return nil, fmt.Errorf("INVALID_REQUEST: doc_id required")
	}
	it, err := ctx.GetStub().GetStateByPartialCompositeKey("documentHistory", []string{id})
	if err != nil {
		return nil, err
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
			return nil, err
		}
		out = append(out, &rec)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Version != out[j].Version {
			return out[i].Version < out[j].Version
		}
		a, _ := time.Parse(time.RFC3339Nano, out[i].UpdatedAt)
		b, _ := time.Parse(time.RFC3339Nano, out[j].UpdatedAt)
		if !a.Equal(b) {
			return a.Before(b)
		}
		return out[i].TxID < out[j].TxID
	})
	return out, nil
}
