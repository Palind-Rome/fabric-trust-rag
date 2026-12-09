package contract

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"os"
	"strconv"
	"strings"
	"testing"

	"github.com/hyperledger/fabric-chaincode-go/pkg/cid"
	"github.com/hyperledger/fabric-chaincode-go/shimtest"
	"github.com/hyperledger/fabric-contract-api-go/contractapi"
)

type testIdentity struct {
	cid.ClientIdentity
	msp  string
	cert *x509.Certificate
}

func (i *testIdentity) GetMSPID() (string, error)                      { return i.msp, nil }
func (i *testIdentity) GetID() (string, error)                         { return "test-certificate-id", nil }
func (i *testIdentity) GetX509Certificate() (*x509.Certificate, error) { return i.cert, nil }

type fixture struct {
	ctx      *contractapi.TransactionContext
	stub     *shimtest.MockStub
	identity *testIdentity
	key      *ecdsa.PrivateKey
	sc       *SmartContract
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identity := &testIdentity{msp: "Org1MSP", cert: &x509.Certificate{PublicKey: &key.PublicKey}}
	stub := shimtest.NewMockStub("trustrag", nil)
	ctx := new(contractapi.TransactionContext)
	ctx.SetStub(stub)
	ctx.SetClientIdentity(identity)
	stub.MockTransactionStart("register-tx")
	t.Cleanup(func() { stub.MockTransactionEnd(stub.TxID) })
	return &fixture{ctx: ctx, stub: stub, identity: identity, key: key, sc: &SmartContract{}}
}
func (f *fixture) input() RegisterInput {
	h := sha256.Sum256([]byte("测试切片"))
	hash := fmtHex(h[:])
	return RegisterInput{DocID: "doc-1", Version: 1, Title: "测试知识", Domain: "medical", AuthorOrg: f.identity.msp, MerkleRoot: hash, ChunkHashes: []string{hash}}
}
func fmtHex(b []byte) string {
	const digits = "0123456789abcdef"
	out := make([]byte, len(b)*2)
	for i, v := range b {
		out[2*i] = digits[v>>4]
		out[2*i+1] = digits[v&15]
	}
	return string(out)
}
func (f *fixture) register(t *testing.T, in RegisterInput) (*KnowledgeRecord, error) {
	t.Helper()
	payload := []byte(in.DocID + ":" + strconv.Itoa(in.Version) + ":" + in.MerkleRoot)
	digest := sha256.Sum256(payload)
	sig, err := ecdsa.SignASN1(rand.Reader, f.key, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	in.AuthorSignature = base64.StdEncoding.EncodeToString(sig)
	data, err := json.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	return f.sc.RegisterDocument(f.ctx, string(data))
}
func TestRegisterAndQueries(t *testing.T) {
	f := newFixture(t)
	in := f.input()
	rec, err := f.register(t, in)
	if err != nil {
		t.Fatal(err)
	}
	if rec.Status != "PENDING" || rec.RequiredApprovals != 2 || rec.TxID != "register-tx" || rec.ChunkCount != 1 || rec.AuthorCertID == "" || rec.CreatedAt == "" {
		t.Fatalf("incomplete record: %+v", rec)
	}
	if _, err := f.register(t, in); err == nil {
		t.Fatal("duplicate accepted")
	}
	in.Version = 2
	if _, err := f.register(t, in); err != nil {
		t.Fatal(err)
	}
	got, err := f.sc.GetDocument(f.ctx, in.DocID, 0)
	if err != nil || got.Version != 2 {
		t.Fatalf("latest: %+v %v", got, err)
	}
	got, err = f.sc.GetDocument(f.ctx, in.DocID, 1)
	if err != nil || got.Version != 1 {
		t.Fatalf("version: %+v %v", got, err)
	}
	for _, tc := range []struct {
		status, domain string
		count          int
	}{{"PENDING", "medical", 1}, {"APPROVED", "", 0}, {"", "education", 0}} {
		list, err := f.sc.ListDocuments(f.ctx, tc.status, tc.domain)
		if err != nil || len(list) != tc.count {
			t.Fatalf("filter %+v: %v %v", tc, list, err)
		}
	}
	if _, err := f.sc.GetDocument(f.ctx, "missing", 1); err == nil {
		t.Fatal("missing document accepted")
	}
	if _, err := f.sc.ListDocuments(f.ctx, "BOGUS", ""); err == nil {
		t.Fatal("invalid filter accepted")
	}
}
func TestRegisterRejectsInvalidInput(t *testing.T) {
	cases := map[string]func(*RegisterInput){
		"empty id": func(i *RegisterInput) { i.DocID = "" }, "zero version": func(i *RegisterInput) { i.Version = 0 },
		"empty title": func(i *RegisterInput) { i.Title = " " }, "empty domain": func(i *RegisterInput) { i.Domain = "" },
		"no chunks": func(i *RegisterInput) { i.ChunkHashes = nil }, "short hash": func(i *RegisterInput) { i.ChunkHashes[0] = "aa" },
		"invalid hex":    func(i *RegisterInput) { i.ChunkHashes[0] = strings.Repeat("z", 64) },
		"uppercase hash": func(i *RegisterInput) { i.ChunkHashes[0] = strings.ToUpper(i.ChunkHashes[0]) },
		"wrong root":     func(i *RegisterInput) { i.MerkleRoot = strings.Repeat("0", 64) },
		"wrong author":   func(i *RegisterInput) { i.AuthorOrg = "Org2MSP" },
		"invalid quorum": func(i *RegisterInput) { i.RequiredApprovals = 3 },
	}
	for name, change := range cases {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			in := f.input()
			change(&in)
			if _, err := f.register(t, in); err == nil {
				t.Fatal("invalid input accepted")
			}
			if len(f.stub.State) != 0 {
				t.Fatal("failed registration changed ledger")
			}
		})
	}
}
func TestSignatureAndIdentity(t *testing.T) {
	f := newFixture(t)
	in := f.input()
	in.AuthorSignature = base64.StdEncoding.EncodeToString([]byte("forged"))
	data, _ := json.Marshal(in)
	if _, err := f.sc.RegisterDocument(f.ctx, string(data)); err == nil {
		t.Fatal("forged signature accepted")
	}
	f.identity.msp = "Org3MSP"
	in = f.input()
	if _, err := f.register(t, in); err == nil {
		t.Fatal("auditor registration accepted")
	}
	f.identity.msp = "Org1MSP"
	f.identity.cert = nil
	in = f.input()
	if _, err := f.register(t, in); err == nil {
		t.Fatal("missing certificate accepted")
	}
}
func TestOwnershipAndMonotonicVersion(t *testing.T) {
	f := newFixture(t)
	in := f.input()
	in.Version = 3
	if _, err := f.register(t, in); err != nil {
		t.Fatal(err)
	}
	in.Version = 2
	if _, err := f.register(t, in); err == nil {
		t.Fatal("version rollback accepted")
	}
	in.Version = 4
	in.AuthorOrg = "Org2MSP"
	in.RequiredApprovals = 1
	f.identity.msp = "Org2MSP"
	if _, err := f.register(t, in); err == nil {
		t.Fatal("document takeover accepted")
	}
}
func TestMerkleSharedVectors(t *testing.T) {
	data, err := os.ReadFile("../../../docs/test-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Vectors []struct {
			Name   string `json:"name"`
			Root   string `json:"merkle_root"`
			Chunks []struct {
				Hash string `json:"sha256"`
			} `json:"chunks"`
		} `json:"vectors"`
	}
	if err := json.Unmarshal(data, &vectors); err != nil {
		t.Fatal(err)
	}
	if len(vectors.Vectors) == 0 {
		t.Fatal("no shared vectors")
	}
	for _, v := range vectors.Vectors {
		t.Run(v.Name, func(t *testing.T) {
			hashes := []string{}
			for _, c := range v.Chunks {
				hashes = append(hashes, c.Hash)
			}
			got, err := merkleRoot(hashes)
			if err != nil || got != v.Root {
				t.Fatalf("root %s want %s: %v", got, v.Root, err)
			}
		})
	}
}
func TestContractMetadata(t *testing.T) {
	cc, err := contractapi.NewChaincode(&SmartContract{})
	if err != nil {
		t.Fatal(err)
	}
	f := newFixture(t)
	if _, err := f.register(t, f.input()); err != nil {
		t.Fatal(err)
	}
	stub := shimtest.NewMockStub("runtime", cc)
	stub.State = f.stub.State
	for _, args := range [][][]byte{
		{[]byte("GetDocument"), []byte("doc-1"), []byte("1")},
		{[]byte("ListDocuments"), []byte("PENDING"), []byte("medical")},
	} {
		response := stub.MockInvoke("query-tx", args)
		if response.Status != 200 {
			t.Fatalf("runtime %s: %s", args[0], response.Message)
		}
	}
}
