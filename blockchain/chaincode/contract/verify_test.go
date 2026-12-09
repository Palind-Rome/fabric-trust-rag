package contract

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/hyperledger/fabric-chaincode-go/shim"
	"github.com/hyperledger/fabric-chaincode-go/shimtest"
	"github.com/hyperledger/fabric-contract-api-go/contractapi"
)

func verifyItem(rec *KnowledgeRecord, index int) VerifyItem {
	return VerifyItem{ChunkID: fmt.Sprintf("%s#v%d#%d", rec.DocID, rec.Version, index), DocID: rec.DocID, Version: rec.Version, ChunkIndex: index, ObservedHash: rec.ChunkHashes[0]}
}
func (f *fixture) verify(t *testing.T, items ...VerifyItem) (*VerifyResponse, error) {
	t.Helper()
	data, err := json.Marshal(VerifyInput{Items: items})
	if err != nil {
		t.Fatal(err)
	}
	return f.sc.verifyChunksBatch(f.ctx, string(data))
}
func TestVerifyReasonsAndProof(t *testing.T) {
	f := newFixture(t)
	old := f.approved(t, 1)
	rec := f.approved(t, 2)
	f.as("Org1MSP")
	in := f.input()
	in.Version = 3
	pending, err := f.register(t, in)
	if err != nil {
		t.Fatal(err)
	}
	valid := verifyItem(rec, 0)
	tampered := valid
	tampered.ObservedHash = strings.Repeat("a", 64)
	absent := valid
	absent.DocID = "unknown"
	absent.ChunkID = "unknown#v2#0"
	outOfRange := verifyItem(rec, 99)
	items := []VerifyItem{valid, tampered, absent, verifyItem(pending, 0), verifyItem(old, 0), outOfRange}
	response, err := f.verify(t, items...)
	if err != nil {
		t.Fatal(err)
	}
	reasons := []string{"OK", "HASH_MISMATCH", "UNREGISTERED", "NOT_APPROVED", "REVOKED_OR_STALE", "CHUNK_INDEX_OUT_OF_RANGE"}
	for i, result := range response.Results {
		if result.Reason != reasons[i] || result.Valid != (i == 0) {
			t.Fatalf("result %d: %+v", i, result)
		}
		if i != 0 && result.Proof != nil {
			t.Fatal("invalid chunk has trusted proof")
		}
	}
	proof := response.Results[0].Proof
	if proof == nil || proof.TxID == "" || proof.AuthorOrg != "Org1MSP" || len(proof.Approvers) != 2 || proof.MerkleRoot != rec.MerkleRoot || proof.ChunkHash != valid.ObservedHash || proof.Version != 2 {
		t.Fatalf("incomplete proof %+v", proof)
	}
	f.as("Org3MSP")
	if _, err := f.sc.RevokeDocument(f.ctx, rec.DocID, 2, "有误"); err != nil {
		t.Fatal(err)
	}
	response, err = f.verify(t, valid, verifyItem(old, 0))
	if err != nil {
		t.Fatal(err)
	}
	for _, result := range response.Results {
		if result.Valid || result.Reason != "REVOKED_OR_STALE" {
			t.Fatalf("revoked/stale allowed %+v", result)
		}
	}
}
func TestVerifyPendingAndRejectedNeverPass(t *testing.T) {
	f := newFixture(t)
	in := f.input()
	rec, err := f.register(t, in)
	if err != nil {
		t.Fatal(err)
	}
	item := verifyItem(rec, 0)
	response, err := f.verify(t, item)
	if err != nil || response.Results[0].Reason != "NOT_APPROVED" {
		t.Fatalf("pending %+v %v", response, err)
	}
	f.as("Org3MSP")
	if _, err := f.sc.RejectDocument(f.ctx, in.DocID, 1, "未通过"); err != nil {
		t.Fatal(err)
	}
	response, err = f.verify(t, item)
	if err != nil || response.Results[0].Reason != "REVOKED_OR_STALE" {
		t.Fatalf("rejected %+v %v", response, err)
	}
}
func TestVerifyRejectsMalformedBatch(t *testing.T) {
	f := newFixture(t)
	item := verifyItem(f.approved(t, 1), 0)
	for _, data := range []string{`{`, `{}`, `{"mode":"traditional","items":[]}`, `{"mode":"basic_blockchain","items":[]}`} {
		if _, err := f.sc.VerifyChunksBatch(f.ctx, data); err == nil {
			t.Fatalf("accepted %s", data)
		}
	}
	for _, change := range []func(*VerifyItem){func(i *VerifyItem) { i.ObservedHash = "invalid" }, func(i *VerifyItem) { i.ChunkID = "forged" }, func(i *VerifyItem) { i.Version = 0 }} {
		bad := item
		change(&bad)
		if _, err := f.verify(t, bad); err == nil {
			t.Fatal("invalid item accepted")
		}
	}
	tooMany := make([]VerifyItem, 1001)
	for i := range tooMany {
		tooMany[i] = item
	}
	if _, err := f.verify(t, tooMany...); err == nil {
		t.Fatal("unbounded batch accepted")
	}
}

type readTrackingStub struct {
	shim.ChaincodeStubInterface
	reads map[string]int
	fail  bool
}

func (s *readTrackingStub) GetState(key string) ([]byte, error) {
	s.reads[key]++
	if s.fail {
		return nil, fmt.Errorf("ledger unavailable")
	}
	return s.ChaincodeStubInterface.GetState(key)
}
func TestVerifyReusesReadsAndPropagatesLedgerFailure(t *testing.T) {
	f := newFixture(t)
	item := verifyItem(f.approved(t, 1), 0)
	tracker := &readTrackingStub{ChaincodeStubInterface: f.stub, reads: map[string]int{}}
	f.ctx.SetStub(tracker)
	if _, err := f.verify(t, item, item, item); err != nil {
		t.Fatal(err)
	}
	if len(tracker.reads) != 2 {
		t.Fatalf("unexpected reads %+v", tracker.reads)
	}
	for key, n := range tracker.reads {
		if n != 1 {
			t.Fatalf("%s read %d times", key, n)
		}
	}
	tracker.fail = true
	if _, err := f.verify(t, item); err == nil {
		t.Fatal("ledger failure treated as verification result")
	}
}
func TestVerificationRuntimeSerialization(t *testing.T) {
	f := newFixture(t)
	rec := f.approved(t, 1)
	good := verifyItem(rec, 0)
	bad := good
	bad.DocID = "missing"
	bad.ChunkID = "missing#v1#0"
	cc, err := contractapi.NewChaincode(&SmartContract{})
	if err != nil {
		t.Fatal(err)
	}
	stub := shimtest.NewMockStub("runtime", cc)
	stub.State = f.stub.State
	stub.Keys = f.stub.Keys
	data, _ := json.Marshal(VerifyInput{Items: []VerifyItem{good, bad}})
	response := stub.MockInvoke("verify-runtime", [][]byte{[]byte("VerifyChunksBatch"), data})
	if response.Status != 200 {
		t.Fatal(response.Message)
	}
	var result VerifyResponse
	if err := json.Unmarshal(response.Payload, &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Results) != 2 || !result.Results[0].Valid || result.Results[1].Valid {
		t.Fatalf("runtime results %+v", result)
	}
}
