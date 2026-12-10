package ledger

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// 本文件定义 live 模式（FABRIC_MODE=live）所需的全部连接配置及其加载逻辑。
//
// 什么是「连接配置」？先建立一个最小心智模型
// --------------------------------------
// Hyperledger Fabric 是一套许可制联盟链：网络里有多个组织（Org1MSP、Org2MSP、
// Org3MSP），每个组织有自己的 Peer 节点、自己的 CA（证书颁发机构）签发的证书。
// 一个客户端想要「以某家机构的身份」调用链码，必须凑齐四样东西：
//
//  1. 签名证书（signcerts/*.pem）—— 相当于「工作证」，写明我是谁、属于哪个 MSP；
//  2. 私钥（keystore/*）—— 相当于「印章」，交易必须用它签名，Fabric 才能用
//     工作证上的公钥验签，确认这笔交易确实出自你手；
//  3. Peer 节点的 gRPC 地址（如 localhost:7051）—— 交易要送到哪里去；
//  4. Peer 的 TLS 根证书 —— 用于验证「我连的这个端点真的是那个 Peer」，
//     防止中间人把交易内容看得一清二楚。
//
// 这四样在本项目里有两个来源，配置加载按「连接描述文件优先、环境变量覆盖」
// 的顺序合并，原因见 LoadFabricConfig 的注释。
const (
	// DefaultConnectionProfilesDir 是仓库内连接描述文件的默认目录。
	// 由 Issue #5 生成，内含 org1.json / org2.json / org3.json。
	DefaultConnectionProfilesDir = "blockchain/network/connection-profiles"

	// FabricOrgCount 是联盟内固定参与机构的数量（与 consortiumOrgs 保持一致）。
	FabricOrgCount = 3
)

// FabricOrgConfig 描述「以某机构身份连接其 Peer」所需的全部参数。
// 字段全部是字符串路径/地址，真正的证书解析与 gRPC 连接在 fabric.go 中完成——
// 配置层只负责「找齐并校验材料」，两层职责分离便于分别测试。
type FabricOrgConfig struct {
	// OrgID 是规范化的机构编号（org1/org2/org3），由 LoadFabricConfig 填充，
	// 与 consortiumOrgs 的键一致，是账本层选择身份时的查找键。
	OrgID string
	// MSPID 是 Fabric 的成员服务提供方标识（如 Org1MSP），
	// 它会写进 X.509 身份对象，链码用 ctx.GetClientIdentity().GetMSPID() 读取它。
	MSPID string
	// PeerEndpoint 是该机构 Peer 的 gRPC 地址，例如 "localhost:7051"。
	// 注意：在 Docker 容器里 localhost 指向容器自身，因此 compose.live 环境
	// 通常会用 FABRIC_ORG1_PEER_ENDPOINT 覆盖成服务名。
	PeerEndpoint string
	// TLSServerName 是 TLS 握手时用于校验的服务器名（SNI）。
	// Peer 证书的 CN/SAN 一般是 "peer0.org1.trustrag.com" 这样的主机别名，
	// 而我们拨号用的是 IP 或服务名，两者对不上会导致证书校验失败，
	// 所以这里显式指定「按哪个名字验」（来自连接描述的 hostAlias 字段）。
	TLSServerName string
	// TLSCACertPath 是 Peer TLS 根证书（PEM）的文件路径。
	TLSCACertPath string
	// CertPath 是本机构签名证书（PEM）的文件路径。
	CertPath string
	// KeyPath 是本机构私钥（PEM）的文件路径。
	KeyPath string
}

// FabricTimeoutConfig 汇总一次链码调用各阶段的超时时间。
// Fabric 的一次写交易分四个阶段：背书（endorse）-> 提交（submit）->
// 等待提交结果（commit status）；读交易只有求值（evaluate）一个阶段。
// 每个阶段单独设超时，是为了避免「一个慢阶段拖死整个请求、
// 而你分不清慢在哪」的排查困境。
type FabricTimeoutConfig struct {
	Evaluate     time.Duration // 只读查询（EvaluateTransaction）
	Endorse      time.Duration // 生成背书提案
	Submit       time.Duration // 把背书后的交易发给排序服务
	CommitStatus time.Duration // 等待交易落块并返回区块号
}

// FabricConfig 是 live 模式的完整配置：通道、链码、三家机构的连接材料、
// 默认机构与各阶段超时。它在进程启动时加载一次，之后只读共享。
type FabricConfig struct {
	Channel   string
	Chaincode string
	// DefaultOrg 是未携带 X-Org-Id 时使用的机构（读操作的默认签名身份）。
	DefaultOrg string
	// Orgs 以规范化的 OrgID（org1/org2/org3）为键。
	Orgs     map[string]*FabricOrgConfig
	Timeouts FabricTimeoutConfig
}

// connectionProfile 对应仓库内 blockchain/network/connection-profiles/orgN.json
// 的结构。只声明本项目实际用到的字段：Go 的 json 解码遇到未声明的字段会忽略，
// 因此连接描述里其余的 orderer、roles 等字段不会导致解析失败。
type connectionProfile struct {
	Name  string `json:"name"`
	MSPID string `json:"mspId"`
	Peer  struct {
		Endpoint  string `json:"endpoint"`
		HostAlias string `json:"hostAlias"`
		TLSCARoot string `json:"tlsRootCert"`
	} `json:"peer"`
	Identities []struct {
		Name   string `json:"name"`
		Role   string `json:"role"`
		MSPDir string `json:"mspDir"`
	} `json:"identities"`
}

// LoadFabricConfig 从环境变量（可注入，便于测试）与连接描述文件合并出 live 配置。
//
// 为什么「文件优先、环境变量覆盖」？
//   - 连接描述是 Issue #5 产出的、与网络拓扑一致的事实来源，日常开发直接用它；
//   - 但部署环境千变万化（容器网络里 Peer 的地址不是 localhost，
//     证书可能挂载到别的路径），环境变量是最细粒度的逃生舱口。
//     所以先读文件打底，再用非空的环境变量逐项覆盖。
//
// 出错一律返回带 ErrInvalidRequest 的错误（快速失败）：配置不全宁可起不来，
// 也绝不能带着半份配置启动，等到用户发请求时才在半路崩掉。
func LoadFabricConfig(getenv func(string) string) (FabricConfig, error) {
	if getenv == nil {
		return FabricConfig{}, fmt.Errorf("%w: getenv callback is required", ErrInvalidRequest)
	}

	cfg := FabricConfig{
		Channel:   defaultString(getenv("FABRIC_CHANNEL"), "ragchannel"),
		Chaincode: defaultString(getenv("FABRIC_CHAINCODE"), "trustrag"),
		Orgs:      make(map[string]*FabricOrgConfig),
		Timeouts: FabricTimeoutConfig{
			Evaluate:     parseTimeout(getenv, "FABRIC_EVALUATE_TIMEOUT", 5*time.Second),
			Endorse:      parseTimeout(getenv, "FABRIC_ENDORSE_TIMEOUT", 15*time.Second),
			Submit:       parseTimeout(getenv, "FABRIC_SUBMIT_TIMEOUT", 15*time.Second),
			CommitStatus: parseTimeout(getenv, "FABRIC_COMMIT_STATUS_TIMEOUT", 1*time.Minute),
		},
	}
	// parseTimeout 对非法值返回 0，这里统一在出口处报错，
	// 保证「配置写错立刻失败」而不是悄悄退回默认值（那会掩盖问题）。
	for _, item := range []struct {
		key string
		val time.Duration
	}{
		{"FABRIC_EVALUATE_TIMEOUT", cfg.Timeouts.Evaluate},
		{"FABRIC_ENDORSE_TIMEOUT", cfg.Timeouts.Endorse},
		{"FABRIC_SUBMIT_TIMEOUT", cfg.Timeouts.Submit},
		{"FABRIC_COMMIT_STATUS_TIMEOUT", cfg.Timeouts.CommitStatus},
	} {
		if item.val <= 0 {
			return FabricConfig{}, fmt.Errorf("%w: %s must be a positive Go duration (e.g. 5s), got %q",
				ErrInvalidRequest, item.key, getenv(item.key))
		}
	}

	profilesDir := defaultString(getenv("FABRIC_CONNECTION_PROFILES"), DefaultConnectionProfilesDir)
	cryptoRoot := strings.TrimSpace(getenv("FABRIC_CRYPTO_ROOT"))
	// 连接描述里的相对路径（如 "organizations/peerOrganizations/..."）
	// 是相对「网络根目录」写的，即 connection-profiles 目录的上一级。
	networkRoot := filepath.Dir(profilesDir)

	for n := 1; n <= FabricOrgCount; n++ {
		orgID := fmt.Sprintf("org%d", n)
		oc, err := loadOrgFromProfile(filepath.Join(profilesDir, orgID+".json"), networkRoot, cryptoRoot)
		if err != nil {
			return FabricConfig{}, err
		}
		if oc == nil {
			oc = &FabricOrgConfig{}
		}
		applyOrgEnvOverrides(oc, orgID, getenv)
		if oc.isEmpty() {
			// 该机构既没有连接描述也没有环境变量：允许整体缺失，
			// 只要最后至少配置了一家机构即可（见 Validate）。
			continue
		}
		oc.OrgID = orgID
		cfg.Orgs[orgID] = oc
	}

	defaultOrg := strings.ToLower(strings.TrimSpace(getenv("FABRIC_DEFAULT_ORG")))
	if defaultOrg == "" {
		defaultOrg = firstConfiguredOrg(cfg.Orgs)
	}
	cfg.DefaultOrg = defaultOrg

	if err := cfg.Validate(); err != nil {
		return FabricConfig{}, err
	}
	return cfg, nil
}

// Validate 对合并后的配置做快速校验：结构完整、机构合法、文件确实存在。
// 放在「加载」这一步而不是「第一次请求」，是为了让运维在启动瞬间就看到
// 清晰明确的错误（缺哪个文件、哪个机构对不上），而不是等业务流量进来才炸。
func (c FabricConfig) Validate() error {
	if strings.TrimSpace(c.Channel) == "" {
		return fmt.Errorf("%w: FABRIC_CHANNEL must not be empty", ErrInvalidRequest)
	}
	if strings.TrimSpace(c.Chaincode) == "" {
		return fmt.Errorf("%w: FABRIC_CHAINCODE must not be empty", ErrInvalidRequest)
	}
	if len(c.Orgs) == 0 {
		return fmt.Errorf("%w: no Fabric organization configured: provide "+
			"%s/org1.json (or set FABRIC_ORG1_PEER_ENDPOINT etc.) before enabling FABRIC_MODE=live",
			ErrInvalidRequest, DefaultConnectionProfilesDir)
	}
	if c.Timeouts.Evaluate <= 0 || c.Timeouts.Endorse <= 0 || c.Timeouts.Submit <= 0 || c.Timeouts.CommitStatus <= 0 {
		return fmt.Errorf("%w: all Fabric timeouts must be positive", ErrInvalidRequest)
	}

	if _, ok := c.Orgs[c.DefaultOrg]; !ok {
		return fmt.Errorf("%w: FABRIC_DEFAULT_ORG=%q is not among configured organizations %v",
			ErrInvalidRequest, c.DefaultOrg, c.orgIDs())
	}

	for _, orgID := range c.orgIDs() {
		oc := c.Orgs[orgID]
		// MSP ID 必须属于本项目登记的三家机构之一：链码硬编码了 Org1MSP/Org2MSP/
		// Org3MSP 的角色规则，放进来路不明的 MSP 只会在链码里以更隐晦的方式失败。
		orgInfo, err := ResolveOrg(oc.MSPID)
		if err != nil {
			return fmt.Errorf("%w: %s.mspId %q is not a known consortium organization: %v",
				ErrInvalidRequest, orgID, oc.MSPID, err)
		}
		if orgInfo.OrgID != orgID {
			return fmt.Errorf("%w: %s.mspId %q belongs to %s, refusing to mix identities",
				ErrInvalidRequest, orgID, oc.MSPID, orgInfo.OrgID)
		}
		if strings.TrimSpace(oc.PeerEndpoint) == "" {
			return fmt.Errorf("%w: %s.peer endpoint is empty (set FABRIC_%s_PEER_ENDPOINT)",
				ErrInvalidRequest, orgID, strings.ToUpper(orgID))
		}
		for _, f := range []struct{ name, path string }{
			{"tls CA cert", oc.TLSCACertPath},
			{"signing cert", oc.CertPath},
			{"private key", oc.KeyPath},
		} {
			if strings.TrimSpace(f.path) == "" {
				return fmt.Errorf("%w: %s %s path is empty", ErrInvalidRequest, orgID, f.name)
			}
			info, err := os.Stat(f.path)
			if err != nil {
				return fmt.Errorf("%w: %s %s file %q is not accessible: %v", ErrInvalidRequest, orgID, f.name, f.path, err)
			}
			if info.IsDir() {
				return fmt.Errorf("%w: %s %s path %q is a directory, want a PEM file", ErrInvalidRequest, orgID, f.name, f.path)
			}
		}
	}
	return nil
}

// OrgIDs 返回已配置机构的有序列表（org1 -> org2 -> org3），供日志与健康检查使用。
func (c FabricConfig) OrgIDs() []string { return c.orgIDs() }

func (c FabricConfig) orgIDs() []string {
	ids := make([]string, 0, len(c.Orgs))
	for id := range c.Orgs {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// Org 返回指定机构的配置；找不到时返回 false。
func (c FabricConfig) Org(orgID string) (*FabricOrgConfig, bool) {
	oc, ok := c.Orgs[orgID]
	return oc, ok
}

// loadOrgFromProfile 读取一份连接描述文件：
//   - 文件不存在 -> (nil, nil)，交给环境变量兜底；
//   - 文件存在但格式错误 / 材料缺失 -> 立即报错（快速失败）。
func loadOrgFromProfile(path, networkRoot, cryptoRoot string) (*FabricOrgConfig, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("%w: read connection profile %s: %v", ErrInvalidRequest, path, err)
	}
	var profile connectionProfile
	if err := json.Unmarshal(raw, &profile); err != nil {
		return nil, fmt.Errorf("%w: parse connection profile %s: %v", ErrInvalidRequest, path, err)
	}
	if strings.TrimSpace(profile.MSPID) == "" {
		return nil, fmt.Errorf("%w: connection profile %s missing mspId", ErrInvalidRequest, path)
	}
	if strings.TrimSpace(profile.Peer.Endpoint) == "" {
		return nil, fmt.Errorf("%w: connection profile %s missing peer.endpoint", ErrInvalidRequest, path)
	}
	if len(profile.Identities) == 0 {
		return nil, fmt.Errorf("%w: connection profile %s has no identities[] entry", ErrInvalidRequest, path)
	}

	oc := &FabricOrgConfig{
		MSPID:         strings.TrimSpace(profile.MSPID),
		PeerEndpoint:  strings.TrimSpace(profile.Peer.Endpoint),
		TLSServerName: strings.TrimSpace(profile.Peer.HostAlias),
	}
	certPath, keyPath, err := resolveMSPDir(resolveProfilePath(networkRoot, cryptoRoot, profile.Identities[0].MSPDir))
	if err != nil {
		return nil, fmt.Errorf("%w: %s: %v", ErrInvalidRequest, path, err)
	}
	oc.CertPath, oc.KeyPath = certPath, keyPath
	if tlsRoot := strings.TrimSpace(profile.Peer.TLSCARoot); tlsRoot != "" {
		oc.TLSCACertPath = resolveProfilePath(networkRoot, cryptoRoot, tlsRoot)
	}
	return oc, nil
}

// applyOrgEnvOverrides 用非空环境变量逐项覆盖单个机构的配置。
// 环境变量命名规则统一为 FABRIC_ORG<N>_<字段>，便于在 compose 里批量覆盖。
func applyOrgEnvOverrides(oc *FabricOrgConfig, orgID string, getenv func(string) string) {
	prefix := "FABRIC_" + strings.ToUpper(orgID) + "_"
	for _, item := range []struct {
		env string
		dst *string
	}{
		{prefix + "MSP_ID", &oc.MSPID},
		{prefix + "PEER_ENDPOINT", &oc.PeerEndpoint},
		{prefix + "TLS_SERVER_NAME", &oc.TLSServerName},
		{prefix + "TLS_CA_CERT", &oc.TLSCACertPath},
		{prefix + "CERT", &oc.CertPath},
		{prefix + "KEY", &oc.KeyPath},
	} {
		if v := strings.TrimSpace(getenv(item.env)); v != "" {
			*item.dst = v
		}
	}
}

// isEmpty 判断该机构是否完全未配置（既无文件也无环境变量）。
func (o *FabricOrgConfig) isEmpty() bool {
	return o.MSPID == "" && o.PeerEndpoint == "" && o.TLSServerName == "" &&
		o.TLSCACertPath == "" && o.CertPath == "" && o.KeyPath == ""
}

// resolveProfilePath 把连接描述里的相对路径映射成当前进程可访问的路径：
//   - 绝对路径原样返回（部署时最常见的写法）；
//   - 以 "organizations/" 开头时，优先拼在 FABRIC_CRYPTO_ROOT 之后——
//     Docker compose 正是把 blockchain/network/organizations 挂载到
//     /fabric/organizations，路径前缀必须被替换掉；
//   - 其余相对路径按「网络根目录」（connection-profiles 的上一级）拼接，
//     与仓库内的目录布局保持一致。
func resolveProfilePath(networkRoot, cryptoRoot, p string) string {
	p = strings.TrimSpace(p)
	if p == "" || filepath.IsAbs(p) {
		return p
	}
	const orgPrefix = "organizations/"
	if cryptoRoot != "" && strings.HasPrefix(p, orgPrefix) {
		return filepath.Join(cryptoRoot, strings.TrimPrefix(p, orgPrefix))
	}
	return filepath.Join(networkRoot, p)
}

// resolveMSPDir 在一个 Fabric MSP 目录中找出证书与私钥文件。
// 标准布局来自 Fabric 的 MSP 规范：
//
//	<msp>/
//	  signcerts/  <- 一个或多个 X.509 证书（.pem）
//	  keystore/   <- 与证书配对的私钥（历史原因文件名常是 *_sk）
//
// 目录里可能有多个文件（例如证书链），这里取字典序第一个，
// 保证「多次启动选中同一把钥匙」的确定性（Deterministic）。
func resolveMSPDir(mspDir string) (certPath, keyPath string, err error) {
	if strings.TrimSpace(mspDir) == "" {
		return "", "", fmt.Errorf("mspDir is empty")
	}
	certPath, err = firstMatchingFile(filepath.Join(mspDir, "signcerts"), ".pem")
	if err != nil {
		return "", "", fmt.Errorf("signing cert under %s: %w", mspDir, err)
	}
	keyPath, err = firstMatchingFile(filepath.Join(mspDir, "keystore"), "")
	if err != nil {
		return "", "", fmt.Errorf("private key under %s: %w", mspDir, err)
	}
	return certPath, keyPath, nil
}

// firstMatchingFile 返回目录下第一个满足后缀条件（后缀为空表示任意）
// 的普通文件的完整路径。
func firstMatchingFile(dir, suffix string) (string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", err
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		if suffix == "" || strings.HasSuffix(e.Name(), suffix) {
			names = append(names, e.Name())
		}
	}
	if len(names) == 0 {
		return "", fmt.Errorf("no %s file found in %s", orSuffix(suffix), dir)
	}
	sort.Strings(names)
	return filepath.Join(dir, names[0]), nil
}

func orSuffix(suffix string) string {
	if suffix == "" {
		return "matching"
	}
	return suffix + " file"
}

func defaultString(v, fallback string) string {
	if strings.TrimSpace(v) == "" {
		return fallback
	}
	return strings.TrimSpace(v)
}

// parseTimeout 解析超时环境变量；未设置时用 fallback。
// 非法值（例如 "abc"）会被解析成 0，随后由 Validate 统一报错——
// 这样「配置写错」只有一个出口，错误信息一致且可预测。
func parseTimeout(getenv func(string) string, key string, fallback time.Duration) time.Duration {
	raw := strings.TrimSpace(getenv(key))
	if raw == "" {
		return fallback
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d <= 0 {
		return 0
	}
	return d
}

func firstConfiguredOrg(orgs map[string]*FabricOrgConfig) string {
	for _, id := range []string{"org1", "org2", "org3"} {
		if _, ok := orgs[id]; ok {
			return id
		}
	}
	return ""
}
