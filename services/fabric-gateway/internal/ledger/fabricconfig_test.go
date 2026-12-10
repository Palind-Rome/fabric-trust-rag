package ledger

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// newProfileTree 在临时目录里搭建一套最小的「网络根目录 + 连接描述」结构，
// 模拟 Issue #5 生成的布局：
//
//	<root>/connection-profiles/org1.json
//	<root>/organizations/peerOrganizations/org1.../tls/ca.crt
//	<root>/organizations/peerOrganizations/org1.../users/contributor/msp/signcerts/cert.pem
//	<root>/organizations/peerOrganizations/org1.../users/contributor/msp/keystore/key.pem
func newProfileTree(t *testing.T) (root, profilesDir string) {
	t.Helper()
	root = t.TempDir()
	profilesDir = filepath.Join(root, "connection-profiles")
	mustMkdir(t, profilesDir)

	orgDir := filepath.Join(root, "organizations", "peerOrganizations", "org1.trustrag.com")
	tlsCA := filepath.Join(orgDir, "peers", "peer0.org1.trustrag.com", "tls", "ca.crt")
	mspDir := filepath.Join(orgDir, "users", "contributor@org1.trustrag.com", "msp")
	writeFile(t, tlsCA, "-----BEGIN CERTIFICATE-----\nTLS-CA\n-----END CERTIFICATE-----\n")
	writeFile(t, filepath.Join(mspDir, "signcerts", "cert.pem"), "-----BEGIN CERTIFICATE-----\nCERT\n-----END CERTIFICATE-----\n")
	writeFile(t, filepath.Join(mspDir, "keystore", "1234_sk"), "PRIVATE-KEY-PLACEHOLDER")

	profile := `{
  "name": "org1",
  "mspId": "Org1MSP",
  "domain": "org1.trustrag.com",
  "peer": {
    "endpoint": "localhost:7051",
    "hostAlias": "peer0.org1.trustrag.com",
    "tlsRootCert": "organizations/peerOrganizations/org1.trustrag.com/peers/peer0.org1.trustrag.com/tls/ca.crt"
  },
  "identities": [
    {
      "name": "contributor",
      "role": "contributor",
      "mspDir": "organizations/peerOrganizations/org1.trustrag.com/users/contributor@org1.trustrag.com/msp"
    }
  ]
}`
	writeFile(t, filepath.Join(profilesDir, "org1.json"), profile)
	return root, profilesDir
}

func mustMkdir(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("创建目录 %s 失败: %v", dir, err)
	}
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	mustMkdir(t, filepath.Dir(path))
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatalf("写文件 %s 失败: %v", path, err)
	}
}

// envMap 把 map 包装成 LoadFabricConfig 需要的 getenv 回调，
// 测试因此无需真的改进程环境变量，用例之间天然隔离。
func envMap(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

// TestLoadFabricConfigFromProfile 验证从连接描述加载的完整链路：
// 相对路径按网络根目录解析、MSP 目录里的证书/私钥被找齐、默认机构自动选定。
func TestLoadFabricConfigFromProfile(t *testing.T) {
	root, profilesDir := newProfileTree(t)
	cfg, err := LoadFabricConfig(envMap(map[string]string{
		"FABRIC_CONNECTION_PROFILES": profilesDir,
	}))
	if err != nil {
		t.Fatalf("加载配置不应失败: %v", err)
	}
	oc, ok := cfg.Org("org1")
	if !ok {
		t.Fatal("应当解析出 org1")
	}
	if oc.MSPID != "Org1MSP" || oc.PeerEndpoint != "localhost:7051" {
		t.Fatalf("机构基本信息错误: %+v", oc)
	}
	if oc.TLSServerName != "peer0.org1.trustrag.com" {
		t.Fatalf("TLS server name 应取 hostAlias, got %q", oc.TLSServerName)
	}
	wantCA := filepath.Join(root, "organizations", "peerOrganizations", "org1.trustrag.com",
		"peers", "peer0.org1.trustrag.com", "tls", "ca.crt")
	if oc.TLSCACertPath != wantCA {
		t.Fatalf("TLS CA 路径解析错误: got %q, want %q", oc.TLSCACertPath, wantCA)
	}
	if !strings.HasSuffix(oc.CertPath, filepath.Join("signcerts", "cert.pem")) {
		t.Fatalf("签名证书路径错误: %q", oc.CertPath)
	}
	if !strings.HasSuffix(oc.KeyPath, "1234_sk") {
		t.Fatalf("私钥路径错误: %q", oc.KeyPath)
	}
	if cfg.DefaultOrg != "org1" {
		t.Fatalf("默认机构应为 org1, got %q", cfg.DefaultOrg)
	}
	if cfg.Channel != "ragchannel" || cfg.Chaincode != "trustrag" {
		t.Fatalf("通道/链码默认值错误: %+v", cfg)
	}
	if cfg.Timeouts.Evaluate != 5*time.Second || cfg.Timeouts.CommitStatus != time.Minute {
		t.Fatalf("超时默认值错误: %+v", cfg.Timeouts)
	}
	if len(cfg.OrgIDs()) != 1 {
		t.Fatalf("应只解析出 1 家机构, got %v", cfg.OrgIDs())
	}
}

// TestLoadFabricConfigCryptoRootRewrite 验证 Docker 场景：
// 连接描述里的 "organizations/..." 前缀被替换成 FABRIC_CRYPTO_ROOT。
func TestLoadFabricConfigCryptoRootRewrite(t *testing.T) {
	root, profilesDir := newProfileTree(t)
	// Docker 里 /fabric/organizations 挂载的正是 blockchain/network/organizations，
	// 所以这里把 cryptoRoot 指向树里的 organizations 目录本身。
	cryptoRoot := filepath.Join(root, "organizations")
	cfg, err := LoadFabricConfig(envMap(map[string]string{
		"FABRIC_CONNECTION_PROFILES": profilesDir,
		"FABRIC_CRYPTO_ROOT":         cryptoRoot,
	}))
	if err != nil {
		t.Fatalf("加载配置不应失败: %v", err)
	}
	oc, _ := cfg.Org("org1")
	if !strings.HasPrefix(oc.TLSCACertPath, cryptoRoot) {
		t.Fatalf("TLS CA 应落在 FABRIC_CRYPTO_ROOT 下: %q", oc.TLSCACertPath)
	}
	if !strings.HasPrefix(oc.CertPath, cryptoRoot) {
		t.Fatalf("签名证书应落在 FABRIC_CRYPTO_ROOT 下: %q", oc.CertPath)
	}
}

// TestLoadFabricConfigEnvOnly 验证完全不提供连接描述、
// 纯靠环境变量配置的路径（CI 或临时联调场景）。
func TestLoadFabricConfigEnvOnly(t *testing.T) {
	tmp := t.TempDir()
	cert := filepath.Join(tmp, "cert.pem")
	key := filepath.Join(tmp, "key.pem")
	ca := filepath.Join(tmp, "ca.crt")
	writeFile(t, cert, "CERT")
	writeFile(t, key, "KEY")
	writeFile(t, ca, "CA")

	cfg, err := LoadFabricConfig(envMap(map[string]string{
		// 指向不存在的目录，模拟「没有连接描述」的情况。
		"FABRIC_CONNECTION_PROFILES":  filepath.Join(tmp, "no-such-dir"),
		"FABRIC_ORG2_MSP_ID":          "Org2MSP",
		"FABRIC_ORG2_PEER_ENDPOINT":   "peer0.org2.trustrag.com:9051",
		"FABRIC_ORG2_TLS_SERVER_NAME": "peer0.org2.trustrag.com",
		"FABRIC_ORG2_TLS_CA_CERT":     ca,
		"FABRIC_ORG2_CERT":            cert,
		"FABRIC_ORG2_KEY":             key,
		"FABRIC_DEFAULT_ORG":          "org2",
		"FABRIC_CHANNEL":              "testchannel",
		"FABRIC_EVALUATE_TIMEOUT":     "2s",
	}))
	if err != nil {
		t.Fatalf("纯环境变量配置不应失败: %v", err)
	}
	if cfg.DefaultOrg != "org2" || cfg.Channel != "testchannel" {
		t.Fatalf("配置内容错误: %+v", cfg)
	}
	if cfg.Timeouts.Evaluate != 2*time.Second {
		t.Fatalf("超时覆盖未生效: %v", cfg.Timeouts.Evaluate)
	}
	if _, ok := cfg.Org("org1"); ok {
		t.Fatal("org1 未配置时不应出现在 Orgs 中")
	}
}

// TestLoadFabricConfigRejectsMissingOrg 确认一家机构都没配置时快速失败，
// 错误可被 errors.Is 识别为 ErrInvalidRequest（上层映射 400/启动日志）。
func TestLoadFabricConfigRejectsMissingOrg(t *testing.T) {
	tmp := t.TempDir()
	_, err := LoadFabricConfig(envMap(map[string]string{
		"FABRIC_CONNECTION_PROFILES": filepath.Join(tmp, "no-such-dir"),
	}))
	if !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("应返回 ErrInvalidRequest, got %v", err)
	}
	if !strings.Contains(err.Error(), "no Fabric organization configured") {
		t.Fatalf("错误信息应指出缺少机构: %v", err)
	}
}

// TestLoadFabricConfigRejectsUnknownMSP 确认不在联盟登记表里的 MSP 被拒绝：
// 链码只认 Org1MSP/Org2MSP/Org3MSP，提前拦截比链码里报错更清晰。
func TestLoadFabricConfigRejectsUnknownMSP(t *testing.T) {
	_, profilesDir := newProfileTree(t)
	_, err := LoadFabricConfig(envMap(map[string]string{
		"FABRIC_CONNECTION_PROFILES": profilesDir,
		// 覆盖成一个联盟之外的 MSP。
		"FABRIC_ORG1_MSP_ID": "EvilMSP",
	}))
	if !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("应返回 ErrInvalidRequest, got %v", err)
	}
	if !strings.Contains(err.Error(), "not a known consortium organization") {
		t.Fatalf("错误信息应指出 MSP 未知: %v", err)
	}
}

// TestLoadFabricConfigRejectsCrossOrgMSP 确认 org1 的槽位里放 Org2MSP 会被识破，
// 避免「配置文件写串行」导致身份与机构错位。
func TestLoadFabricConfigRejectsCrossOrgMSP(t *testing.T) {
	_, profilesDir := newProfileTree(t)
	_, err := LoadFabricConfig(envMap(map[string]string{
		"FABRIC_CONNECTION_PROFILES": profilesDir,
		"FABRIC_ORG1_MSP_ID":         "Org2MSP",
	}))
	if !errors.Is(err, ErrInvalidRequest) || !strings.Contains(err.Error(), "belongs to org2") {
		t.Fatalf("应识别出机构错位, got %v", err)
	}
}

// TestLoadFabricConfigRejectsMissingFile 验证「文件路径写了但不存在」会在
// 启动期被拦下，而不是等到签名时才报错。
func TestLoadFabricConfigRejectsMissingFile(t *testing.T) {
	tmp := t.TempDir()
	_, err := LoadFabricConfig(envMap(map[string]string{
		"FABRIC_CONNECTION_PROFILES": filepath.Join(tmp, "no-such-dir"),
		"FABRIC_ORG1_MSP_ID":         "Org1MSP",
		"FABRIC_ORG1_PEER_ENDPOINT":  "localhost:7051",
		"FABRIC_ORG1_TLS_CA_CERT":    filepath.Join(tmp, "missing-ca.crt"),
		"FABRIC_ORG1_CERT":           filepath.Join(tmp, "missing-cert.pem"),
		"FABRIC_ORG1_KEY":            filepath.Join(tmp, "missing-key.pem"),
	}))
	if !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("应返回 ErrInvalidRequest, got %v", err)
	}
	if !strings.Contains(err.Error(), "not accessible") {
		t.Fatalf("错误信息应指出文件不可访问: %v", err)
	}
}

// TestLoadFabricConfigRejectsBadTimeout 验证非法超时值（非 Go duration 语法）
// 导致启动失败，而不是静默使用默认值。
func TestLoadFabricConfigRejectsBadTimeout(t *testing.T) {
	_, profilesDir := newProfileTree(t)
	_, err := LoadFabricConfig(envMap(map[string]string{
		"FABRIC_CONNECTION_PROFILES": profilesDir,
		"FABRIC_EVALUATE_TIMEOUT":    "not-a-duration",
	}))
	if !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("应返回 ErrInvalidRequest, got %v", err)
	}
	if !strings.Contains(err.Error(), "FABRIC_EVALUATE_TIMEOUT") {
		t.Fatalf("错误信息应指向出错的变量: %v", err)
	}
}

// TestLoadFabricConfigRejectsBadDefaultOrg 确认默认机构必须在已配置机构中。
func TestLoadFabricConfigRejectsBadDefaultOrg(t *testing.T) {
	_, profilesDir := newProfileTree(t)
	_, err := LoadFabricConfig(envMap(map[string]string{
		"FABRIC_CONNECTION_PROFILES": profilesDir,
		"FABRIC_DEFAULT_ORG":         "org3",
	}))
	if !errors.Is(err, ErrInvalidRequest) || !strings.Contains(err.Error(), "FABRIC_DEFAULT_ORG") {
		t.Fatalf("应拒绝未配置的默认机构, got %v", err)
	}
}

// TestLoadFabricConfigNilGetenv 防御空回调导致的 panic。
func TestLoadFabricConfigNilGetenv(t *testing.T) {
	if _, err := LoadFabricConfig(nil); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("应返回 ErrInvalidRequest, got %v", err)
	}
}

// TestResolveProfilePath 逐条覆盖路径映射的三分支规则。
func TestResolveProfilePath(t *testing.T) {
	if got := resolveProfilePath("/net", "", "/abs/path.pem"); got != "/abs/path.pem" {
		t.Fatalf("绝对路径应原样返回, got %q", got)
	}
	if got := resolveProfilePath("/net", "/crypto", "organizations/peer/ca.crt"); got != filepath.Join("/crypto", "peer/ca.crt") {
		t.Fatalf("organizations 前缀应改拼 FABRIC_CRYPTO_ROOT, got %q", got)
	}
	if got := resolveProfilePath("/net", "", "organizations/peer/ca.crt"); got != filepath.Join("/net", "organizations/peer/ca.crt") {
		t.Fatalf("未设置 cryptoRoot 时应按网络根目录拼接, got %q", got)
	}
	if got := resolveProfilePath("/net", "", "  "); got != "" {
		t.Fatalf("空路径应保持为空, got %q", got)
	}
}
