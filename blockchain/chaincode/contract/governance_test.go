package contract

import (
	"fmt"
	"testing"
)

func (f *fixture) as(msp string) {
	f.stub.MockTransactionEnd(f.stub.TxID)
	f.stub.MockTransactionStart(fmt.Sprintf("tx-%d", len(f.stub.State)))
	f.identity.msp = msp
}
func (f *fixture) approved(t *testing.T, version int) *KnowledgeRecord {
	t.Helper()
	f.as("Org1MSP")
	in := f.input()
	in.Version = version
	if _, err := f.register(t, in); err != nil {
		t.Fatal(err)
	}
	f.as("Org2MSP")
	rec, err := f.sc.ApproveDocument(f.ctx, in.DocID, version, "复核通过")
	if err != nil {
		t.Fatal(err)
	}
	if rec.Status != "PENDING" {
		t.Fatal("single reviewer approved")
	}
	f.as("Org3MSP")
	rec, err = f.sc.ApproveDocument(f.ctx, in.DocID, version, "审计通过")
	if err != nil {
		t.Fatal(err)
	}
	if rec.Status != "APPROVED" || len(rec.Approvals) != 2 {
		t.Fatalf("approval: %+v", rec)
	}
	return rec
}
func TestGovernanceQuorumVersionsAndRevocation(t *testing.T) {
	f := newFixture(t)
	f.approved(t, 1)
	f.as("Org1MSP")
	in := f.input()
	in.Version = 2
	if _, err := f.register(t, in); err != nil {
		t.Fatal(err)
	}
	latest, err := latestApproved(f.ctx, in.DocID)
	if err != nil || latest != 1 {
		t.Fatalf("pending version invalidates approved: %d %v", latest, err)
	}
	f.as("Org2MSP")
	if _, err := f.sc.ApproveDocument(f.ctx, in.DocID, 2, ""); err != nil {
		t.Fatal(err)
	}
	f.as("Org3MSP")
	if _, err := f.sc.ApproveDocument(f.ctx, in.DocID, 2, ""); err != nil {
		t.Fatal(err)
	}
	latest, err = latestApproved(f.ctx, in.DocID)
	if err != nil || latest != 2 {
		t.Fatalf("latest: %d %v", latest, err)
	}
	f.as("Org2MSP")
	if _, err := f.sc.RevokeDocument(f.ctx, in.DocID, 2, "错误内容"); err == nil {
		t.Fatal("non-auditor revoked document")
	}
	f.as("Org3MSP")
	rec, err := f.sc.RevokeDocument(f.ctx, in.DocID, 2, "错误内容")
	if err != nil || rec.Status != "REVOKED" {
		t.Fatalf("revoke: %+v %v", rec, err)
	}
	latest, err = latestApproved(f.ctx, in.DocID)
	if err != nil || latest != 2 {
		t.Fatal("revocation rolled back watermark")
	}
	history, err := f.sc.GetDocumentHistory(f.ctx, in.DocID)
	if err != nil {
		t.Fatal(err)
	}
	if len(history) != 7 {
		t.Fatalf("want 7 history snapshots, got %d", len(history))
	}
	if history[0].Status != "PENDING" || history[len(history)-1].Status != "REVOKED" {
		t.Fatal("history snapshots lost")
	}
}
func TestGovernanceRejectsUnauthorizedAndDuplicateVotes(t *testing.T) {
	f := newFixture(t)
	in := f.input()
	if _, err := f.register(t, in); err != nil {
		t.Fatal(err)
	}
	if _, err := f.sc.ApproveDocument(f.ctx, in.DocID, 1, ""); err == nil {
		t.Fatal("contributor self-approved")
	}
	f.as("Org2MSP")
	if _, err := f.sc.ApproveDocument(f.ctx, in.DocID, 1, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := f.sc.ApproveDocument(f.ctx, in.DocID, 1, ""); err == nil {
		t.Fatal("duplicate vote accepted")
	}
	if _, err := f.sc.RejectDocument(f.ctx, in.DocID, 1, "反对"); err == nil {
		t.Fatal("reviewer voted twice")
	}
	f.as("Org3MSP")
	if _, err := f.sc.RejectDocument(f.ctx, in.DocID, 1, ""); err == nil {
		t.Fatal("empty rejection reason accepted")
	}
	rec, err := f.sc.RejectDocument(f.ctx, in.DocID, 1, "引用过期")
	if err != nil || rec.Status != "REJECTED" {
		t.Fatalf("reject %+v %v", rec, err)
	}
	if _, err := f.sc.ApproveDocument(f.ctx, in.DocID, 1, ""); err == nil {
		t.Fatal("rejected document approved")
	}
	if _, err := f.sc.RevokeDocument(f.ctx, in.DocID, 1, "原因"); err == nil {
		t.Fatal("pending/rejected document revoked")
	}
}
func TestReviewerCannotReviewOwnSubmission(t *testing.T) {
	f := newFixture(t)
	f.as("Org2MSP")
	in := f.input()
	in.RequiredApprovals = 1
	if _, err := f.register(t, in); err != nil {
		t.Fatal(err)
	}
	if _, err := f.sc.ApproveDocument(f.ctx, in.DocID, 1, ""); err == nil {
		t.Fatal("self-approval accepted")
	}
	if _, err := f.sc.RejectDocument(f.ctx, in.DocID, 1, "原因"); err == nil {
		t.Fatal("self-review accepted")
	}
	f.as("Org3MSP")
	rec, err := f.sc.ApproveDocument(f.ctx, in.DocID, 1, "")
	if err != nil || rec.Status != "APPROVED" {
		t.Fatalf("independent review %+v %v", rec, err)
	}
}
func TestOlderPendingVersionCannotReplaceNewerApproval(t *testing.T) {
	f := newFixture(t)
	in := f.input()
	if _, err := f.register(t, in); err != nil {
		t.Fatal(err)
	}
	f.approved(t, 2)
	f.as("Org2MSP")
	if _, err := f.sc.ApproveDocument(f.ctx, in.DocID, 1, ""); err != nil {
		t.Fatal(err)
	}
	f.as("Org3MSP")
	if _, err := f.sc.ApproveDocument(f.ctx, in.DocID, 1, ""); err == nil {
		t.Fatal("approved version rollback accepted")
	}
	latest, err := latestApproved(f.ctx, in.DocID)
	if err != nil || latest != 2 {
		t.Fatal("watermark changed")
	}
}
