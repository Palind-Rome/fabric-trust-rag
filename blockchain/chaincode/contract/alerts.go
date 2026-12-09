package contract

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"github.com/hyperledger/fabric-contract-api-go/contractapi"
	"sort"
	"time"
)

type AlertInput struct {
	DocID         string `json:"doc_id"`
	Version       int    `json:"version"`
	ChunkIndex    int    `json:"chunk_index"`
	Reason        string `json:"reason"`
	ExpectedHash  string `json:"expected_hash"`
	ObservedHash  string `json:"observed_hash"`
	DetectedByOrg string `json:"detected_by_org"`
	QueryHash     string `json:"query_hash"`
}
type TamperAlert struct {
	AlertInput
	AlertID   string `json:"alert_id"`
	Timestamp string `json:"timestamp"`
	TxID      string `json:"tx_id"`
}

func (s *SmartContract) RecordTamperAlert(ctx contractapi.TransactionContextInterface, inputJSON string) (*TamperAlert, error) {
	var in AlertInput
	if err := json.Unmarshal([]byte(inputJSON), &in); err != nil {
		return nil, fmt.Errorf("INVALID_REQUEST: %w", err)
	}
	msp, err := ctx.GetClientIdentity().GetMSPID()
	if err != nil {
		return nil, fmt.Errorf("identity MSP: %w", err)
	}
	if orgID(msp) == "" || in.DetectedByOrg != msp {
		return nil, fmt.Errorf("FORBIDDEN: detector must match caller MSP")
	}
	if in.QueryHash != "" {
		if _, err := hashBytes(in.QueryHash); err != nil {
			return nil, err
		}
	}
	item := VerifyItem{DocID: in.DocID, Version: in.Version, ChunkIndex: in.ChunkIndex, ChunkID: fmt.Sprintf("%s#v%d#%d", in.DocID, in.Version, in.ChunkIndex), ObservedHash: in.ObservedHash}
	request, err := json.Marshal(VerifyInput{Items: []VerifyItem{item}})
	if err != nil {
		return nil, err
	}
	verified, err := s.verifyChunksBatch(ctx, string(request))
	if err != nil {
		return nil, err
	}
	result := verified.Results[0]
	expected := ""
	if result.ExpectedHash != nil {
		expected = *result.ExpectedHash
	}
	if result.Valid || result.Reason != in.Reason || expected != in.ExpectedHash {
		return nil, fmt.Errorf("INVALID_REQUEST: alert does not match ledger verification")
	}
	// 去重键严格遵循 API 约定，不含查询、检测机构及交易时间。
	dedup, err := json.Marshal([]interface{}{in.DocID, in.Version, in.ChunkIndex, in.Reason, in.ObservedHash})
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(dedup)
	id := "alert-" + hex.EncodeToString(digest[:])
	key, err := ctx.GetStub().CreateCompositeKey("tamperAlert", []string{id})
	if err != nil {
		return nil, err
	}
	data, err := ctx.GetStub().GetState(key)
	if err != nil {
		return nil, fmt.Errorf("read alert: %w", err)
	}
	if data != nil {
		var existing TamperAlert
		if err := json.Unmarshal(data, &existing); err != nil {
			return nil, err
		}
		return &existing, nil
	}
	stamp, err := txTime(ctx)
	if err != nil {
		return nil, err
	}
	alert := &TamperAlert{AlertInput: in, AlertID: id, Timestamp: stamp, TxID: ctx.GetStub().GetTxID()}
	data, err = json.Marshal(alert)
	if err != nil {
		return nil, err
	}
	if err := ctx.GetStub().PutState(key, data); err != nil {
		return nil, fmt.Errorf("write alert: %w", err)
	}
	if err := ctx.GetStub().SetEvent("TamperAlertRecorded", data); err != nil {
		return nil, fmt.Errorf("emit alert event: %w", err)
	}
	return alert, nil
}

func (s *SmartContract) ListTamperAlerts(ctx contractapi.TransactionContextInterface) ([]*TamperAlert, error) {
	it, err := ctx.GetStub().GetStateByPartialCompositeKey("tamperAlert", []string{})
	if err != nil {
		return nil, err
	}
	defer it.Close()
	out := []*TamperAlert{}
	for it.HasNext() {
		kv, err := it.Next()
		if err != nil {
			return nil, err
		}
		var alert TamperAlert
		if err := json.Unmarshal(kv.Value, &alert); err != nil {
			return nil, err
		}
		out = append(out, &alert)
	}
	sort.Slice(out, func(i, j int) bool {
		a, _ := time.Parse(time.RFC3339Nano, out[i].Timestamp)
		b, _ := time.Parse(time.RFC3339Nano, out[j].Timestamp)
		if !a.Equal(b) {
			return a.After(b)
		}
		return out[i].AlertID < out[j].AlertID
	})
	return out, nil
}
