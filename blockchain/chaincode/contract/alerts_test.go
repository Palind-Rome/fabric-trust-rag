package contract

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/golang/protobuf/ptypes/timestamp"
	"github.com/hyperledger/fabric-chaincode-go/shimtest"
	"github.com/hyperledger/fabric-contract-api-go/contractapi"
)

func (f *fixture) alert(t *testing.T, in AlertInput) (*TamperAlert, error) {
	t.Helper()
	data, err := json.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	return f.sc.RecordTamperAlert(f.ctx, string(data))
}
func TestTamperAlertPersistenceDedupOrderAndEvent(t *testing.T) {
	f := newFixture(t)
	rec := f.approved(t, 1)
	f.as("Org3MSP")
	f.stub.TxTimestamp = &timestamp.Timestamp{Seconds: 100, Nanos: 900000000}
	in := AlertInput{DocID: rec.DocID, Version: 1, ChunkIndex: 0, Reason: "HASH_MISMATCH", ExpectedHash: rec.ChunkHashes[0], ObservedHash: strings.Repeat("a", 64), DetectedByOrg: "Org3MSP"}
	first, err := f.alert(t, in)
	if err != nil {
		t.Fatal(err)
	}
	if first.AlertID == "" || first.TxID == "" || first.Timestamp == "" {
		t.Fatalf("incomplete alert %+v", first)
	}
	event := <-f.stub.ChaincodeEventsChannel
	if event.EventName != "TamperAlertRecorded" {
		t.Fatal("missing alert event")
	}
	f.as("Org3MSP")
	again, err := f.alert(t, in)
	if err != nil || again.AlertID != first.AlertID || again.TxID != first.TxID {
		t.Fatalf("dedup %+v %v", again, err)
	}
	f.as("Org3MSP")
	f.stub.TxTimestamp = &timestamp.Timestamp{Seconds: 101}
	in.ObservedHash = strings.Repeat("b", 64)
	second, err := f.alert(t, in)
	if err != nil {
		t.Fatal(err)
	}
	list, err := f.sc.ListTamperAlerts(f.ctx)
	if err != nil || len(list) != 2 || list[0].AlertID != second.AlertID {
		t.Fatalf("order/dedup %+v %v", list, err)
	}
	// 通过真实 contractapi 分派验证嵌套记录的输出模式。
	cc, err := contractapi.NewChaincode(&SmartContract{})
	if err != nil {
		t.Fatal(err)
	}
	stub := shimtest.NewMockStub("runtime", cc)
	stub.State = f.stub.State
	stub.Keys = f.stub.Keys
	response := stub.MockInvoke("list-alerts", [][]byte{[]byte("ListTamperAlerts")})
	if response.Status != 200 {
		t.Fatal(response.Message)
	}
}
func TestAlertRejectsForgedClaims(t *testing.T) {
	f := newFixture(t)
	rec := f.approved(t, 1)
	f.as("Org3MSP")
	base := AlertInput{DocID: rec.DocID, Version: 1, ChunkIndex: 0, Reason: "HASH_MISMATCH", ExpectedHash: rec.ChunkHashes[0], ObservedHash: strings.Repeat("a", 64), DetectedByOrg: "Org3MSP"}
	for _, change := range []func(*AlertInput){
		func(a *AlertInput) { a.DetectedByOrg = "Org1MSP" }, func(a *AlertInput) { a.ExpectedHash = strings.Repeat("b", 64) },
		func(a *AlertInput) { a.Reason = "NOT_APPROVED" }, func(a *AlertInput) { a.ObservedHash = rec.ChunkHashes[0] },
		func(a *AlertInput) { a.QueryHash = "invalid" }, func(a *AlertInput) { a.ObservedHash = "invalid" },
	} {
		in := base
		change(&in)
		if _, err := f.alert(t, in); err == nil {
			t.Fatal("forged alert accepted")
		}
	}
	list, err := f.sc.ListTamperAlerts(f.ctx)
	if err != nil || len(list) != 0 {
		t.Fatal("invalid alert changed ledger")
	}
}
func TestAlertForEveryBlockedReason(t *testing.T) {
	f := newFixture(t)
	approved := f.approved(t, 1)
	f.as("Org1MSP")
	in := f.input()
	in.Version = 2
	pending, err := f.register(t, in)
	if err != nil {
		t.Fatal(err)
	}
	missing := verifyItem(approved, 0)
	missing.DocID = "unknown"
	missing.ChunkID = "unknown#v1#0"
	items := []VerifyItem{verifyItem(pending, 0), missing, verifyItem(approved, 10)}
	f.as("Org3MSP")
	if _, err := f.sc.RevokeDocument(f.ctx, approved.DocID, 1, "有误"); err != nil {
		t.Fatal(err)
	}
	items = append(items, verifyItem(approved, 0))
	for _, item := range items {
		f.as("Org3MSP")
		response, err := f.verify(t, item)
		if err != nil {
			t.Fatal(err)
		}
		result := response.Results[0]
		expected := ""
		if result.ExpectedHash != nil {
			expected = *result.ExpectedHash
		}
		alert, err := f.alert(t, AlertInput{DocID: item.DocID, Version: item.Version, ChunkIndex: item.ChunkIndex, Reason: result.Reason, ExpectedHash: expected, ObservedHash: item.ObservedHash, DetectedByOrg: "Org3MSP"})
		if err != nil || alert.Reason != result.Reason {
			t.Fatalf("alert %s %+v %v", result.Reason, alert, err)
		}
	}
}
