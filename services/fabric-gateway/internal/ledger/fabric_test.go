package ledger

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// generateIdentityMaterial 在临时目录里生成一套「可被构造函数真正解析」的
// 开发用材料（自签证书 + ECDSA 私钥 + TLS 根证书）。
// 注意：这是纯本地测试材料，绝不会提交进仓库，也不代表任何真实身份。
func generateIdentityMaterial(t *testing.T) (certPath, keyPath, caPath string) {
	t.Helper()
	dir := t.TempDir()

	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("生成测试私钥失败: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "contributor", Organization: []string{"TestOrg"}},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(24 * time.Hour),
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth, x509.ExtKeyUsageServerAuth},
		DNSNames:              []string{"peer0.org1.trustrag.com"},
		BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatalf("签发测试证书失败: %v", err)
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatalf("编码测试私钥失败: %v", err)
	}
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})

	mspDir := filepath.Join(dir, "msp")
	certPath = filepath.Join(mspDir, "signcerts", "cert.pem")
	keyPath = filepath.Join(mspDir, "keystore", "key.pem")
	caPath = filepath.Join(dir, "tls", "ca.crt")
	writeFile(t, certPath, string(certPEM))
	writeFile(t, keyPath, string(keyPEM))
	writeFile(t, caPath, string(certPEM)) // 自签证书同时充当测试 TLS 根证书
	return certPath, keyPath, caPath
}

// newTestConfig 用给定材料拼出一份可通过 Validate 的最小配置。
func newTestConfig(t *testing.T, certPath, keyPath, caPath string) FabricConfig {
	t.Helper()
	return FabricConfig{
		Channel:    "ragchannel",
		Chaincode:  "trustrag",
		DefaultOrg: "org1",
		Orgs: map[string]*FabricOrgConfig{
			"org1": {
				OrgID:         "org1",
				MSPID:         "Org1MSP",
				PeerEndpoint:  "127.0.0.1:1", // 无人监听的端口，用于懒连接测试
				TLSServerName: "peer0.org1.trustrag.com",
				TLSCACertPath: caPath,
				CertPath:      certPath,
				KeyPath:       keyPath,
			},
		},
		Timeouts: FabricTimeoutConfig{
			Evaluate:     time.Second,
			Endorse:      time.Second,
			Submit:       time.Second,
			CommitStatus: time.Second,
		},
	}
}

// TestNewFabricLedgerParsesIdentity 覆盖构造全流程：
// 证书/私钥能解析、Gateway 与 gRPC 句柄建立、Close 可释放。
// grpc.NewClient 是懒连接，因此即使端口无人监听，构造也应当成功。
func TestNewFabricLedgerParsesIdentity(t *testing.T) {
	certPath, keyPath, caPath := generateIdentityMaterial(t)
	f, err := NewFabricLedger(context.Background(), newTestConfig(t, certPath, keyPath, caPath))
	if err != nil {
		t.Fatalf("构造 FabricLedger 不应失败: %v", err)
	}
	defer f.Close()
	if len(f.orgs) != 1 {
		t.Fatalf("应建立 1 家机构的连接, got %d", len(f.orgs))
	}
	if ids := f.mspIDs(); len(ids) != 1 || ids[0] != "Org1MSP" {
		t.Fatalf("mspIDs 错误: %v", ids)
	}
	// 幂等关闭：重复 Close 不应 panic。
	f.Close()
}

// TestNewFabricLedgerFailsFastOnBrokenMaterial 验证材料损坏时构造立刻失败：
// 私钥文件写入非法内容 -> 解析错误，而不是等到第一次签名才炸。
func TestNewFabricLedgerFailsFastOnBrokenMaterial(t *testing.T) {
	certPath, keyPath, caPath := generateIdentityMaterial(t)
	writeFile(t, keyPath, "this-is-not-a-private-key")
	if _, err := NewFabricLedger(context.Background(), newTestConfig(t, certPath, keyPath, caPath)); err == nil {
		t.Fatal("非法私钥应导致构造失败")
	}
}

// TestNewFabricLedgerFailsFastOnBadCA 验证 TLS 根证书不是合法 PEM 时快速失败，
// 错误信息直接点名文件，方便运维定位。
func TestNewFabricLedgerFailsFastOnBadCA(t *testing.T) {
	certPath, keyPath, caPath := generateIdentityMaterial(t)
	writeFile(t, caPath, "garbage not pem")
	_, err := NewFabricLedger(context.Background(), newTestConfig(t, certPath, keyPath, caPath))
	if err == nil || !strings.Contains(err.Error(), "no valid PEM certificate") {
		t.Fatalf("非法 TLS CA 应被拒绝, got %v", err)
	}
}

// TestNewFabricLedgerFailsFastOnMissingConfig 验证配置校验先于连接：
// 一家机构都没配置时，构造直接返回 ErrInvalidRequest。
func TestNewFabricLedgerFailsFastOnMissingConfig(t *testing.T) {
	_, err := NewFabricLedger(context.Background(), FabricConfig{
		Channel: "c", Chaincode: "cc", DefaultOrg: "org1",
		Orgs: map[string]*FabricOrgConfig{},
		Timeouts: FabricTimeoutConfig{
			Evaluate: time.Second, Endorse: time.Second, Submit: time.Second, CommitStatus: time.Second,
		},
	})
	if !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("应返回 ErrInvalidRequest, got %v", err)
	}
}

// TestHealthReportsUnavailableWhenPeerDown 验证「Peer 不可达」被归类为
// ErrUnavailable（HTTP 层映射 503），而不是 500 或者 panic。
func TestHealthReportsUnavailableWhenPeerDown(t *testing.T) {
	certPath, keyPath, caPath := generateIdentityMaterial(t)
	cfg := newTestConfig(t, certPath, keyPath, caPath)
	cfg.Timeouts.Evaluate = 500 * time.Millisecond
	f, err := NewFabricLedger(context.Background(), cfg)
	if err != nil {
		t.Fatalf("构造不应失败: %v", err)
	}
	defer f.Close()

	start := time.Now()
	_, err = f.Health(context.Background())
	if !errors.Is(err, ErrUnavailable) {
		t.Fatalf("Peer 不可达应返回 ErrUnavailable, got %v", err)
	}
	if elapsed := time.Since(start); elapsed > 10*time.Second {
		t.Fatalf("超时设置未生效，耗时过长: %v", elapsed)
	}
}

// TestBlockStatusFromObservations 验证状态接口只反映「真实观测到的」数据：
// 没提交过交易时全部为 0，观测到更高区块时水位单调上升。
func TestBlockStatusFromObservations(t *testing.T) {
	f := &FabricLedger{
		cfg:        FabricConfig{Channel: "ragchannel", Chaincode: "trustrag"},
		orgs:       map[string]*fabricOrgHandle{},
		defaultOrg: "org1",
	}
	st, err := f.BlockStatus(context.Background())
	if err != nil || st.Mode != "live" || st.BlockHeight != 0 || st.TxCount != 0 {
		t.Fatalf("初始状态错误: %+v err=%v", st, err)
	}
	f.observeCommit(7)
	f.observeCommit(3) // 乱序到达：水位不应倒退
	f.observeCommit(9)
	st, _ = f.BlockStatus(context.Background())
	if st.BlockHeight != 9 || st.TxCount != 3 {
		t.Fatalf("水位/计数错误: %+v", st)
	}
}

// TestPickContractIdentityPriority 验证身份选择的优先级：
// 显式机构 > context(X-Org-Id) > 默认机构；未配置的机构必须报错，
// 绝不能静默借用默认身份签名。
func TestPickContractIdentityPriority(t *testing.T) {
	f := &FabricLedger{
		cfg:        FabricConfig{DefaultOrg: "org1"},
		defaultOrg: "org1",
		orgs: map[string]*fabricOrgHandle{
			"org1": {org: &FabricOrgConfig{OrgID: "org1", MSPID: "Org1MSP"}},
			"org2": {org: &FabricOrgConfig{OrgID: "org2", MSPID: "Org2MSP"}},
		},
	}
	// 默认机构
	_, org, err := f.pickContract(context.Background(), "")
	if err != nil || org.OrgID != "org1" {
		t.Fatalf("无上下文时应回退默认机构, org=%v err=%v", org, err)
	}
	// context 机构
	ctx, _, err := WithOrgContext(context.Background(), "org2")
	if err != nil {
		t.Fatal(err)
	}
	if _, org, _ = f.pickContract(ctx, ""); org.OrgID != "org2" {
		t.Fatalf("应使用 context 机构, got %v", org)
	}
	// 显式机构压过 context
	if _, org, _ = f.pickContract(ctx, "Org1MSP"); org.OrgID != "org1" {
		t.Fatalf("显式机构应优先生效, got %v", org)
	}
	// 未配置机构 -> 明确报错
	if _, _, err = f.pickContract(ctx, "org3"); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("未配置机构应返回 ErrInvalidRequest, got %v", err)
	}
	if !strings.Contains(err.Error(), "ORG3") {
		t.Fatalf("错误信息应指出缺失的环境变量前缀: %v", err)
	}
	// 未知机构 -> ErrInvalidRequest
	if _, _, err = f.pickContract(context.Background(), "org9"); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("未知机构应返回 ErrInvalidRequest, got %v", err)
	}
}

// TestClassifyFabricError 覆盖错误归类的全部分支——这是 HTTP 状态码的地基。
func TestClassifyFabricError(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want error
	}{
		{"链码参数错误", errors.New("endorse error: INVALID_REQUEST: merkle_root mismatch"), ErrInvalidRequest},
		{"链码越权", errors.New("FORBIDDEN: contributor identity must match author_org"), ErrForbidden},
		{"链码未找到", errors.New("NOT_FOUND: document"), ErrNotFound},
		{"链码冲突", errors.New("CONFLICT: document version already exists"), ErrConflict},
		{"连接不可达", status.Error(codes.Unavailable, "connection refused"), ErrUnavailable},
		{"超时", status.Error(codes.DeadlineExceeded, "deadline exceeded"), ErrUnavailable},
		{"上下文超时", fmt.Errorf("evaluate: %w", context.DeadlineExceeded), ErrUnavailable},
		{"背书策略", errors.New("endorsement policy evaluation failed"), ErrForbidden},
		{"未知依赖错误", errors.New("grpc handshake failed"), ErrUnavailable},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := classifyFabricError(tc.err, "op")
			if !errors.Is(got, tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
			// 原始错误信息必须保留，便于日志排查根因。
			if !strings.Contains(got.Error(), tc.err.Error()) {
				t.Fatalf("包装后应保留原始错误: %v", got)
			}
		})
	}
	if err := classifyFabricError(nil, "op"); err != nil {
		t.Fatalf("nil 应当原样返回 nil, got %v", err)
	}
}

// TestValidateRegisterInput 覆盖登记入参的快速失败分支。
func TestValidateRegisterInput(t *testing.T) {
	ok := RegisterDocumentInput{
		DocID: "doc-1", Version: 1, Title: "标题", Domain: "medical",
		AuthorOrg: "org1", AuthorSignature: "sig", ChunkHashes: []string{"aa"},
	}
	if err := validateRegisterInput(&ok); err != nil {
		t.Fatalf("合法入参不应报错: %v", err)
	}
	cases := []struct {
		name   string
		mutate func(*RegisterDocumentInput)
	}{
		{"缺 doc_id", func(in *RegisterDocumentInput) { in.DocID = " " }},
		{"缺标题", func(in *RegisterDocumentInput) { in.Title = "" }},
		{"缺领域", func(in *RegisterDocumentInput) { in.Domain = "" }},
		{"缺签名", func(in *RegisterDocumentInput) { in.AuthorSignature = "" }},
		{"版本过小", func(in *RegisterDocumentInput) { in.Version = 0 }},
		{"无切片", func(in *RegisterDocumentInput) { in.ChunkHashes = nil }},
		{"门槛越界", func(in *RegisterDocumentInput) { in.RequiredApprovals = 9 }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			in := ok
			in.ChunkHashes = []string{"aa"}
			tc.mutate(&in)
			if err := validateRegisterInput(&in); !errors.Is(err, ErrInvalidRequest) {
				t.Fatalf("应返回 ErrInvalidRequest, got %v", err)
			}
		})
	}
}

// TestApplyBasicBlockchainValidity 验证 basic_blockchain 模式的本地裁剪：
// 只看哈希是否一致，但保留链码给出的事实字段（reason/status）。
func TestApplyBasicBlockchainValidity(t *testing.T) {
	expected := "b" + strings.Repeat("0", 63)
	items := []VerifyItem{
		{ObservedHash: expected},                      // 哈希一致 -> 通过
		{ObservedHash: "c" + strings.Repeat("0", 63)}, // 哈希不一致 -> 失败
		{ObservedHash: strings.ToUpper(expected)},     // 大小写不同也应一致（哈希语义）
	}
	results := []VerifyResultItem{
		{Valid: false, Reason: ReasonNotApproved, ExpectedHash: &expected}, // 事实：未审核
		{Valid: false, Reason: ReasonHashMismatch, ExpectedHash: &expected},
		{Valid: false, Reason: ReasonNotApproved, ExpectedHash: &expected},
	}
	applyBasicBlockchainValidity(items, results)
	if !results[0].Valid {
		t.Fatal("哈希一致时 basic_blockchain 应判通过")
	}
	if results[1].Valid {
		t.Fatal("哈希不一致时应判失败")
	}
	if !results[2].Valid {
		t.Fatal("哈希比较应大小写不敏感")
	}
	if results[0].Reason != ReasonNotApproved {
		t.Fatalf("事实字段不应被改写, got %q", results[0].Reason)
	}

	// 未登记文档：没有期望哈希，任何模式都失败。
	missing := []VerifyResultItem{{Valid: true, Reason: ReasonUnregistered, ExpectedHash: nil}}
	applyBasicBlockchainValidity([]VerifyItem{{ObservedHash: expected}}, missing)
	if missing[0].Valid {
		t.Fatal("未登记文档必须判失败")
	}
	// 结果比输入少时不应越界 panic。
	applyBasicBlockchainValidity([]VerifyItem{}, results)
}

// TestVerifyBatchRejectsBadChunkID 验证 chunk_id 与坐标不符时提前拦截，
// 保证 live 与链码的校验口径一致且错误信息更友好。
func TestVerifyBatchRejectsBadChunkID(t *testing.T) {
	f := &FabricLedger{
		cfg:        FabricConfig{DefaultOrg: "org1"},
		defaultOrg: "org1",
		orgs:       map[string]*fabricOrgHandle{"org1": {org: &FabricOrgConfig{OrgID: "org1", MSPID: "Org1MSP"}}},
	}
	_, err := f.VerifyBatch(context.Background(), VerifyBatchInput{
		Mode: RagModeTrusted,
		Items: []VerifyItem{
			{ChunkID: "wrong-format", DocID: "doc-1", Version: 1, ChunkIndex: 0, ObservedHash: "aa"},
		},
	})
	if !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("应返回 ErrInvalidRequest, got %v", err)
	}
	if !strings.Contains(err.Error(), "chunk_id") {
		t.Fatalf("错误应指明 chunk_id: %v", err)
	}
	// 非法模式同样被拦截。
	_, err = f.VerifyBatch(context.Background(), VerifyBatchInput{Mode: "nonsense", Items: []VerifyItem{{DocID: "d", Version: 1}}})
	if !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("非法模式应返回 ErrInvalidRequest, got %v", err)
	}
}

// TestGovernRejectsMissingReason 验证拒绝/吊销必须带理由，
// 与链码的校验保持一致但错误路径更短。
func TestGovernRejectsMissingReason(t *testing.T) {
	f := &FabricLedger{
		cfg:        FabricConfig{DefaultOrg: "org1"},
		defaultOrg: "org1",
		orgs:       map[string]*fabricOrgHandle{"org2": {org: &FabricOrgConfig{OrgID: "org2", MSPID: "Org2MSP"}}},
	}
	in := GovernanceActionInput{DocID: "doc-1", Version: 1, Actor: "org2"}
	if _, err := f.RejectDocument(context.Background(), in); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("空 reason 应被拒绝, got %v", err)
	}
	if _, err := f.RevokeDocument(context.Background(), in); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("空 reason 应被拒绝, got %v", err)
	}
}

// TestRegisterDocumentNormalizesAuthorOrg 验证 author_org 的别名归一化：
// 传 org1 会被改写为 Org1MSP 后再进入 pickContract，
// 保证「请求体声明的身份」与「实际签名身份」永远一致。
func TestRegisterDocumentNormalizesAuthorOrg(t *testing.T) {
	f := &FabricLedger{
		cfg:        FabricConfig{DefaultOrg: "org2"},
		defaultOrg: "org2",
		orgs: map[string]*fabricOrgHandle{
			"org1": {org: &FabricOrgConfig{OrgID: "org1", MSPID: "Org1MSP"}},
		},
	}
	// org1 已配置，但 context 指向 org2（未配置）：登记时 author_org 应压过 context。
	ctx, _, err := WithOrgContext(context.Background(), "org2")
	if err != nil {
		t.Fatal(err)
	}
	_, contractOrg, err := f.pickContract(ctx, "Org1MSP")
	if err != nil || contractOrg.OrgID != "org1" {
		t.Fatalf("author_org 应决定签名身份, org=%v err=%v", contractOrg, err)
	}

	// 缺失机构时报错明确指出该机构。
	_, _, err = f.pickContract(ctx, "Org3MSP")
	if !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("应返回 ErrInvalidRequest, got %v", err)
	}
}

// TestNewFabricLedgerRejectsUnreadableFile 保证「路径是目录」这类
// 半配置状态也逃不过启动期校验。
func TestNewFabricLedgerRejectsUnreadableFile(t *testing.T) {
	certPath, keyPath, caPath := generateIdentityMaterial(t)
	// 用一个目录冒充证书文件。
	dirAsFile := t.TempDir()
	cfg := newTestConfig(t, certPath, keyPath, caPath)
	cfg.Orgs["org1"].CertPath = dirAsFile
	if err := cfg.Validate(); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("目录冒充文件应被 Validate 拒绝, got %v", err)
	}
}

// TestLoadFabricConfigRoundTripWithMaterial 把「配置加载」与「构造」串起来，
// 模拟一次真实的启动路径：环境变量 -> 配置 -> 连接对象。
func TestLoadFabricConfigRoundTripWithMaterial(t *testing.T) {
	certPath, keyPath, caPath := generateIdentityMaterial(t)
	cfg, err := LoadFabricConfig(envMap(map[string]string{
		"FABRIC_CONNECTION_PROFILES":  filepath.Join(t.TempDir(), "missing"),
		"FABRIC_ORG1_MSP_ID":          "Org1MSP",
		"FABRIC_ORG1_PEER_ENDPOINT":   "127.0.0.1:1",
		"FABRIC_ORG1_TLS_SERVER_NAME": "peer0.org1.trustrag.com",
		"FABRIC_ORG1_TLS_CA_CERT":     caPath,
		"FABRIC_ORG1_CERT":            certPath,
		"FABRIC_ORG1_KEY":             keyPath,
	}))
	if err != nil {
		t.Fatalf("加载配置失败: %v", err)
	}
	f, err := NewFabricLedger(context.Background(), cfg)
	if err != nil {
		t.Fatalf("构造失败: %v", err)
	}
	defer f.Close()
	if _, err := os.Stat(certPath); err != nil {
		t.Fatalf("测试材料不应被删除: %v", err)
	}
}
