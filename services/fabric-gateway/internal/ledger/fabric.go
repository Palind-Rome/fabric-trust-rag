package ledger

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync/atomic"
	"time"

	"github.com/hyperledger/fabric-gateway/pkg/client"
	"github.com/hyperledger/fabric-gateway/pkg/identity"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/status"
)

// 本文件实现 Issue #11 的核心目标：FABRIC_MODE=live 模式下，
// 用官方 Hyperledger Fabric Gateway SDK 真正调用链码，并按 X-Org-Id
// 动态切换三家机构的 X.509 签名身份。
//
// ===================== 从零理解这套适配器在做什么 =====================
//
// 一次 HTTP 请求（例如「Org2 审核通过某文档」）在 live 模式下的完整旅程：
//
//  1. HTTP 层解析请求，把 X-Org-Id 写进 context（orgctx.go）；
//  2. 本文件根据 context 里的机构，取出「Org2 的证书 + 私钥 + Peer 地址」；
//  3. 用私钥对交易提案签名，通过 gRPC 发给 Org2 的 Peer；
//  4. Peer 上的链码执行、校验（角色、签名、Merkle 根……），把结果背书；
//  5. 背书结果被提交到排序服务、打块、写入账本，返回交易号（tx_id）；
//  6. 网关把链码返回的 JSON 翻译成统一契约模型（fabric_codec.go）交还给 HTTP 层。
//
// 读与写的区别（本项目最关键的语义分界）：
//   - Evaluate（只读）：提案只发给「一个 Peer」执行后立即返回，不进排序、
//     不打块、不产生任何链上痕迹。查询、批量验真走这条路，快且零副作用；
//   - Submit（写账本）：提案需要足够多的 Peer 背书，再经排序服务达成全网一致，
//     才算成功。登记、审核、吊销、告警必须走这条路，并且只有等到 commit
//     状态确认（交易真的落块）才算数——这就是 submitTx 里等待 Status 的原因。
// =======================================================================

// FabricLedger 通过 gRPC + Fabric Gateway SDK 连接真实 Fabric 2.5 网络，
// 实现 Ledger 接口。它持有的连接按机构一一对应，进程生命周期内复用
// （gRPC 连接是长连接，每次请求新建会付出 TLS 握手的代价）。
type FabricLedger struct {
	cfg FabricConfig
	// orgs 以规范化的 OrgID（org1/org2/org3）为键。
	orgs map[string]*fabricOrgHandle
	// defaultOrg 是未携带 X-Org-Id 时读操作使用的机构。
	defaultOrg string
	// blockHeight 观测到的「最新已提交交易所在区块号」。
	// 说明：Gateway SDK 不提供查询任意区块高度的接口（那属于 Peer 的
	// ledger query API），所以我们用「成功提交交易的区块号」做水位线——
	// 它单调递增，能如实反映「至少已经出到第几块」，绝不伪造数值。
	blockHeight atomic.Uint64
	// txCount 是本进程启动以来成功提交的交易数（对应契约里的 tx_count 语义）。
	txCount atomic.Uint64
}

// fabricOrgHandle 封装「一家机构的连接」：gRPC 连接、Gateway 句柄与合约对象。
// 三者一一对应：Gateway 对象在创建时就绑定了签名身份（id + sign），
// 想换身份就必须换 Gateway 对象——这正是「多机构身份切换」的实现基础。
type fabricOrgHandle struct {
	org      *FabricOrgConfig
	conn     *grpc.ClientConn
	gateway  *client.Gateway
	contract *client.Contract
}

// 编译期断言：确保 FabricLedger 永远满足 Ledger 接口。
// 一旦接口新增方法而这里没实现，编译立刻失败，而不是等到线上类型断言 panic。
var _ Ledger = (*FabricLedger)(nil)

// NewFabricLedger 加载并校验配置，为每家机构建立 gRPC 连接与 Gateway 句柄。
//
// 设计取舍：构造阶段就完成「证书可读、私钥可解析、TLS CA 有效」的检查，
// 让 FABRIC_MODE=live 的配置错误在启动瞬间暴露（Fail Fast），
// 而不是等第一个用户请求进来才在半路失败。
//
// grpc.NewClient 是「懒连接」：它只创建句柄，不真正拨号；
// 网络问题会在第一次 RPC 时以明确的 gRPC 错误呈现（由 classifyFabricError 归类）。
func NewFabricLedger(ctx context.Context, cfg FabricConfig) (*FabricLedger, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	f := &FabricLedger{
		cfg:        cfg,
		orgs:       make(map[string]*fabricOrgHandle, len(cfg.Orgs)),
		defaultOrg: cfg.DefaultOrg,
	}
	for _, orgID := range cfg.OrgIDs() {
		handle, err := newFabricOrgHandle(ctx, cfg, cfg.Orgs[orgID])
		if err != nil {
			// 任何一家机构初始化失败都要整体失败：
			// 留着半个可用的联盟（比如缺 Org3 身份），会让「审核/吊销」
			// 这类操作在运行期突然 403/500，排查成本远高于启动期报错。
			f.Close()
			return nil, fmt.Errorf("init Fabric identity for %s: %w", orgID, err)
		}
		f.orgs[orgID] = handle
	}
	return f, nil
}

// newFabricOrgHandle 为单家机构建立连接，流程严格遵循
// 「读材料 -> 解析身份 -> 建立 TLS 信道 -> 挂载 Gateway 合约」的顺序，
// 每一步失败都带上下文返回（不吞错）。
func newFabricOrgHandle(ctx context.Context, cfg FabricConfig, org *FabricOrgConfig) (*fabricOrgHandle, error) {
	certPEM, err := os.ReadFile(org.CertPath)
	if err != nil {
		return nil, fmt.Errorf("read signing certificate %s: %w", org.CertPath, err)
	}
	cert, err := identity.CertificateFromPEM(certPEM)
	if err != nil {
		return nil, fmt.Errorf("parse signing certificate %s: %w", org.CertPath, err)
	}
	keyPEM, err := os.ReadFile(org.KeyPath)
	if err != nil {
		return nil, fmt.Errorf("read private key %s: %w", org.KeyPath, err)
	}
	key, err := identity.PrivateKeyFromPEM(keyPEM)
	if err != nil {
		return nil, fmt.Errorf("parse private key %s: %w", org.KeyPath, err)
	}
	// X.509 身份 = MSP ID + 证书，会被 Fabric 随交易携带并校验；
	// 签名器 = 私钥，用来对提案/交易摘要签名。二者缺一不可。
	id, err := identity.NewX509Identity(org.MSPID, cert)
	if err != nil {
		return nil, fmt.Errorf("build X.509 identity for %s: %w", org.MSPID, err)
	}
	sign, err := identity.NewPrivateKeySign(key)
	if err != nil {
		return nil, fmt.Errorf("build signer for %s: %w", org.MSPID, err)
	}

	tlsConfig, err := buildTLSConfig(org)
	if err != nil {
		return nil, err
	}
	conn, err := grpc.NewClient(org.PeerEndpoint, grpc.WithTransportCredentials(credentials.NewTLS(tlsConfig)))
	if err != nil {
		return nil, fmt.Errorf("dial peer %s: %w", org.PeerEndpoint, err)
	}

	gw, err := client.Connect(id,
		client.WithSign(sign),
		client.WithClientConnection(conn),
		// 四个阶段的超时来自配置：读交易只有 evaluate；
		// 写交易依次经历 endorse -> submit -> commit status。
		client.WithEvaluateTimeout(cfg.Timeouts.Evaluate),
		client.WithEndorseTimeout(cfg.Timeouts.Endorse),
		client.WithSubmitTimeout(cfg.Timeouts.Submit),
		client.WithCommitStatusTimeout(cfg.Timeouts.CommitStatus),
	)
	if err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("connect Fabric Gateway for %s: %w", org.MSPID, err)
	}
	contract := gw.GetNetwork(cfg.Channel).GetContract(cfg.Chaincode)
	return &fabricOrgHandle{org: org, conn: conn, gateway: gw, contract: contract}, nil
}

// buildTLSConfig 组装 gRPC 的 TLS 参数：
//   - RootCAs：只有由该 Peer 的 TLS 根证书签发的证书才会被信任（防中间人）；
//   - ServerName：按连接描述里的主机别名校验（IP:Port 拨号时必须显式指定，
//     否则证书上的 "peer0.org1.trustrag.com" 与目标名对不上）；
//   - MinVersion TLS1.2：禁止过时的握手版本。
func buildTLSConfig(org *FabricOrgConfig) (*tls.Config, error) {
	caPEM, err := os.ReadFile(org.TLSCACertPath)
	if err != nil {
		return nil, fmt.Errorf("read peer TLS CA %s: %w", org.TLSCACertPath, err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(caPEM) {
		// 没有任何证书被成功解析 = 文件内容不是合法 PEM，
		// 若继续下去 TLS 会「莫名」失败，这里直接指出根因。
		return nil, fmt.Errorf("peer TLS CA %s contains no valid PEM certificate", org.TLSCACertPath)
	}
	return &tls.Config{
		RootCAs:    pool,
		ServerName: org.TLSServerName,
		MinVersion: tls.VersionTLS12,
	}, nil
}

// Close 释放全部机构的 Gateway 与 gRPC 连接。幂等：重复调用安全。
func (f *FabricLedger) Close() {
	if f == nil {
		return
	}
	for _, handle := range f.orgs {
		if handle.gateway != nil {
			_ = handle.gateway.Close()
		}
		if handle.conn != nil {
			_ = handle.conn.Close()
		}
	}
	f.orgs = map[string]*fabricOrgHandle{}
}

// pickContract 决定本次调用用哪家机构的身份。优先级：
//
//	explicitOrg（请求体/路径里明确的机构，例如登记时的 author_org）
//	  > context 里的 X-Org-Id
//	    > 配置的默认机构
//
// 这个优先级保证「业务字段说了算」：链码本身要求
// author_org 必须等于调用者 MSP，若用错身份，链码会以 FORBIDDEN 拒绝，
// 网关提前选对身份可以直接避免一次注定失败的往返。
func (f *FabricLedger) pickContract(ctx context.Context, explicitOrg string) (*client.Contract, OrgInfo, error) {
	raw := strings.TrimSpace(explicitOrg)
	if raw == "" {
		if org, ok := OrgFromContext(ctx); ok {
			raw = org.OrgID
		}
	}
	if raw == "" {
		raw = f.defaultOrg
	}
	org, err := ResolveOrg(raw)
	if err != nil {
		return nil, OrgInfo{}, err
	}
	handle, ok := f.orgs[org.OrgID]
	if !ok {
		// 配置里没这家机构的证书：这是配置缺失，不是调用方的错，
		// 但对调用方而言结果一样——无法以该身份执行，明确告知缺什么。
		return nil, OrgInfo{}, fmt.Errorf("%w: FABRIC_MODE=live has no signing identity configured for %s (missing connection profile or FABRIC_%s_* env vars)",
			ErrInvalidRequest, org.MSPID, strings.ToUpper(org.OrgID))
	}
	return handle.contract, org, nil
}

// evaluate 执行只读交易（EvaluateTransaction 语义）：
// 单 Peer 执行、立即返回、不写账本。任何错误统一交给 classifyFabricError 归类。
func evaluate(ctx context.Context, contract *client.Contract, fn string, args ...string) ([]byte, error) {
	payload, err := contract.EvaluateWithContext(ctx, fn, client.WithArguments(args...))
	if err != nil {
		return nil, classifyFabricError(err, "evaluate "+fn)
	}
	return payload, nil
}

// submit 执行写账本交易（SubmitTransaction 语义）并等待提交确认，返回
// （链码返回值, 真实交易号 tx_id）。
//
// 为什么要等 commit.Status？
// SubmitAsync 只代表「交易已被排序服务接收」，此刻它可能：
// 被背书策略拒绝、被 MVCC 冲突丢弃、被其它并发交易挤掉……
// 只有 Status 返回 Successful，交易才真正写进了区块。
// 本项目要求「返回真实 tx_id」且绝不静默放行失败写入，
// 因此这里必须等待确认，并在失败时显式报错。
func submit(ctx context.Context, f *FabricLedger, contract *client.Contract, fn string, args ...string) ([]byte, string, error) {
	payload, commit, err := contract.SubmitAsyncWithContext(ctx, fn, client.WithArguments(args...))
	if err != nil {
		return nil, "", classifyFabricError(err, "submit "+fn)
	}
	txID := commit.TransactionID()
	statusInfo, err := commit.StatusWithContext(ctx)
	if err != nil {
		return nil, txID, classifyFabricError(err, "commit status "+fn)
	}
	if !statusInfo.Successful {
		// 交易被验证阶段拒绝（MVCC 冲突、背书策略不符等）。
		// 映射为 Conflict：调用方通常应当重试或检查并发写。
		return nil, statusInfo.TransactionID, fmt.Errorf("%w: transaction %s rejected by validation: %s",
			ErrConflict, statusInfo.TransactionID, statusInfo.Code.String())
	}
	f.observeCommit(statusInfo.BlockNumber)
	return payload, statusInfo.TransactionID, nil
}

// observeCommit 记录提交水位与交易计数（并发安全，由 atomic 保证）。
func (f *FabricLedger) observeCommit(blockNumber uint64) {
	f.txCount.Add(1)
	for {
		cur := f.blockHeight.Load()
		if blockNumber <= cur {
			return
		}
		if f.blockHeight.CompareAndSwap(cur, blockNumber) {
			return
		}
	}
}

// classifyFabricError 把 SDK/gRPC/链码的五花八门的错误，
// 翻译成本项目统一的五个领域错误（见 models.go），HTTP 层据此映射状态码：
//
//	400 INVALID_REQUEST  <- 链码 "INVALID_REQUEST: ..."（参数/哈希/签名不合法）
//	403 FORBIDDEN        <- 链码 "FORBIDDEN: ..."（角色不足、身份不符）
//	404 NOT_FOUND        <- 链码 "NOT_FOUND: ..."
//	409 CONFLICT         <- 链码 "CONFLICT: ..."（重复登记、已投过票、MVCC 冲突）
//	503 UNAVAILABLE      <- 网络不可达、超时、Peer 掉线等依赖问题
//
// 识别顺序很重要：先匹配链码业务前缀（Fabric 会把链码错误原样放进
// gRPC 错误消息里），再看 gRPC 状态码，最后兜底——避免把业务错误
// 误判成 503，让调用方以为「系统坏了」而其实是「请求不合法」。
func classifyFabricError(err error, op string) error {
	if err == nil {
		return nil
	}
	for _, m := range []struct {
		token  string
		domain error
	}{
		{"INVALID_REQUEST", ErrInvalidRequest},
		{"FORBIDDEN", ErrForbidden},
		{"NOT_FOUND", ErrNotFound},
		{"CONFLICT", ErrConflict},
	} {
		if strings.Contains(err.Error(), m.token) {
			return fmt.Errorf("%w: %s: %v", m.domain, op, err)
		}
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return fmt.Errorf("%w: %s: %v", ErrUnavailable, op, err)
	}
	if st, ok := status.FromError(err); ok {
		switch st.Code() {
		case codes.Unavailable, codes.DeadlineExceeded, codes.Canceled, codes.ResourceExhausted:
			return fmt.Errorf("%w: %s: %v", ErrUnavailable, op, err)
		}
	}
	lower := strings.ToLower(err.Error())
	if strings.Contains(lower, "endorsement policy") {
		// 背书策略未满足：本质是「这份提案没有拿到足够多组织的认可」，
		// 属于授权维度的问题，按 403 处理比 503 更利于调用方决策。
		return fmt.Errorf("%w: %s: %v", ErrForbidden, op, err)
	}
	// 兜底：与 Fabric 网络交互失败，绝大多数是连接/环境问题。
	return fmt.Errorf("%w: %s: %v", ErrUnavailable, op, err)
}

// ============================ Health / BlockStatus ============================

// Health 探测 live 网络是否可用：用一次链码只读调用做「探针」。
// 成功说明「身份有效 + Peer 可达 + 通道/链码存在」三件事同时成立；
// 失败返回 ErrUnavailable，HTTP 层映射 503，前端据此显示「链上不可用」。
func (f *FabricLedger) Health(ctx context.Context) (HealthInfo, error) {
	contract, _, err := f.pickContract(ctx, "")
	if err != nil {
		return HealthInfo{}, err
	}
	if _, err := evaluate(ctx, contract, "ListDocuments", "", ""); err != nil {
		return HealthInfo{Status: "degraded", Mode: "live", Channel: f.cfg.Channel, Chaincode: f.cfg.Chaincode}, err
	}
	return HealthInfo{
		Status:      "ok",
		Mode:        "live",
		Channel:     f.cfg.Channel,
		Chaincode:   f.cfg.Chaincode,
		BlockHeight: int(f.blockHeight.Load()),
		Orgs:        f.mspIDs(),
	}, nil
}

// BlockStatus 返回区块/交易计数与缓存统计。
// 数据来源：水位来自真实提交观测（observeCommit），不伪造高度；
// 缓存统计由外层 cache 包装器补充，这里如实上报「本层无缓存」。
func (f *FabricLedger) BlockStatus(_ context.Context) (BlockStatus, error) {
	return BlockStatus{
		Mode:        "live",
		Channel:     f.cfg.Channel,
		Chaincode:   f.cfg.Chaincode,
		BlockHeight: int(f.blockHeight.Load()),
		TxCount:     int(f.txCount.Load()),
		Cache:       CacheStatus{Enabled: false},
		Timestamp:   time.Now().UTC(),
	}, nil
}

// mspIDs 按 org1->org3 顺序返回已配置机构的 MSP ID（供健康检查展示）。
func (f *FabricLedger) mspIDs() []string {
	ids := make([]string, 0, len(f.orgs))
	for _, orgID := range f.cfg.OrgIDs() {
		if handle, ok := f.orgs[orgID]; ok {
			ids = append(ids, handle.org.MSPID)
		}
	}
	return ids
}

// ================================ 文档：写 ================================

// RegisterDocument 提交新文档版本（写账本，Submit）。
//
// 与 mock 的一致性要求：入参校验口径、字段归一化必须与 MockLedger 相同，
// 否则同一份请求在 mock 下通过、在 live 下失败（或反之），
// 开发环境与答辩演示的行为会对不上。
func (f *FabricLedger) RegisterDocument(ctx context.Context, in RegisterDocumentInput) (DocumentRecord, error) {
	if err := validateRegisterInput(&in); err != nil {
		return DocumentRecord{}, err
	}
	// author_org 允许是 org1 或 Org1MSP，链码要求它必须等于调用者 MSP，
	// 因此先归一化成 MSP ID，再据此挑选签名身份——两个环节用同一个值，
	// 从根上杜绝「请求体写 org1、签名用 Org2MSP」这类错配。
	org, err := ResolveOrg(in.AuthorOrg)
	if err != nil {
		return DocumentRecord{}, err
	}
	in.AuthorOrg = org.MSPID

	contract, _, err := f.pickContract(ctx, org.MSPID)
	if err != nil {
		return DocumentRecord{}, err
	}
	body, err := json.Marshal(in)
	if err != nil {
		return DocumentRecord{}, fmt.Errorf("encode register payload: %w", err)
	}
	payload, txID, err := submit(ctx, f, contract, "RegisterDocument", string(body))
	if err != nil {
		return DocumentRecord{}, err
	}
	rec, err := decodeWireDocument(payload)
	if err != nil {
		return DocumentRecord{}, err
	}
	if rec.TxID == "" {
		// 链码正常会写入 tx_id；万一缺失，用提交阶段观测到的真实交易号兜底，
		// 保证响应里永远有可追溯的 tx_id（契约要求）。
		rec.TxID = txID
	}
	return rec, nil
}

// validateRegisterInput 复刻 MockLedger 的入口校验（快速失败）：
// 必填字段、版本号、切片哈希非空。Merkle 根与签名的密码学校验
// 由链码执行（它掌握调用者证书公钥），网关不重复实现以免口径漂移。
func validateRegisterInput(in *RegisterDocumentInput) error {
	in.DocID = strings.TrimSpace(in.DocID)
	in.Title = strings.TrimSpace(in.Title)
	in.Domain = strings.TrimSpace(in.Domain)
	in.AuthorSignature = strings.TrimSpace(in.AuthorSignature)
	if in.DocID == "" || in.Title == "" || in.Domain == "" || in.AuthorSignature == "" {
		return fmt.Errorf("%w: doc_id, title, domain, and author_signature are required", ErrInvalidRequest)
	}
	if in.Version < 1 {
		return fmt.Errorf("%w: version must be >= 1", ErrInvalidRequest)
	}
	if len(in.ChunkHashes) == 0 {
		return fmt.Errorf("%w: chunk_hashes must not be empty", ErrInvalidRequest)
	}
	if in.RequiredApprovals < 0 || in.RequiredApprovals > 3 {
		return fmt.Errorf("%w: required_approvals must be between 1 and 3", ErrInvalidRequest)
	}
	return nil
}

// ApproveDocument 提交一票「同意」（写账本）。投票机构必须是 reviewer
// （Org2MSP/Org3MSP），且不能是文档的贡献机构——两条规则都在链码里强制执行，
// 网关只负责用对机构的私钥签名，让链码看到正确的调用者身份。
func (f *FabricLedger) ApproveDocument(ctx context.Context, in GovernanceActionInput) (DocumentRecord, error) {
	return f.govern(ctx, in, "ApproveDocument", func(in GovernanceActionInput) string {
		if in.Comment != nil {
			return strings.TrimSpace(*in.Comment)
		}
		return ""
	})
}

// RejectDocument 提交一票「拒绝」（写账本），必须附带 reason。
func (f *FabricLedger) RejectDocument(ctx context.Context, in GovernanceActionInput) (DocumentRecord, error) {
	return f.govern(ctx, in, "RejectDocument", func(in GovernanceActionInput) string {
		if in.Reason != nil {
			return strings.TrimSpace(*in.Reason)
		}
		return ""
	})
}

// RevokeDocument 吊销一份已批准文档（写账本），必须附带 reason，
// 且仅 Org3MSP（审计机构）有权执行——链码强制校验。
func (f *FabricLedger) RevokeDocument(ctx context.Context, in GovernanceActionInput) (DocumentRecord, error) {
	return f.govern(ctx, in, "RevokeDocument", func(in GovernanceActionInput) string {
		if in.Reason != nil {
			return strings.TrimSpace(*in.Reason)
		}
		return ""
	})
}

// govern 是审核/拒绝/吊销三个写操作的公共实现：
// 校验入参 -> 解析操作机构 -> 用该机构身份提交 -> 解码返回的最新文档。
// noteFn 负责提取各动作要求的附言（approve 用 comment，reject/revoke 用 reason）。
func (f *FabricLedger) govern(ctx context.Context, in GovernanceActionInput, fn string, noteFn func(GovernanceActionInput) string) (DocumentRecord, error) {
	in.DocID = strings.TrimSpace(in.DocID)
	if in.DocID == "" {
		return DocumentRecord{}, fmt.Errorf("%w: doc_id is required", ErrInvalidRequest)
	}
	if in.Version < 1 {
		return DocumentRecord{}, fmt.Errorf("%w: version must be >= 1", ErrInvalidRequest)
	}
	org, err := ResolveOrg(in.Actor)
	if err != nil {
		return DocumentRecord{}, err
	}
	note := noteFn(in)
	// 拒绝/吊销必须说明理由：这是一条治理留痕，链码会以
	// INVALID_REQUEST 拒绝空理由；网关提前拦截能给出更短的错误路径。
	if fn != "ApproveDocument" && note == "" {
		return DocumentRecord{}, fmt.Errorf("%w: reason is required for %s", ErrInvalidRequest, fn)
	}

	contract, _, err := f.pickContract(ctx, org.MSPID)
	if err != nil {
		return DocumentRecord{}, err
	}
	payload, txID, err := submit(ctx, f, contract, fn, in.DocID, fmt.Sprintf("%d", in.Version), note)
	if err != nil {
		return DocumentRecord{}, err
	}
	rec, err := decodeWireDocument(payload)
	if err != nil {
		return DocumentRecord{}, err
	}
	if rec.TxID == "" {
		rec.TxID = txID
	}
	return rec, nil
}

// ================================ 文档：读 ================================

// ListDocuments 拉取文档列表（只读，Evaluate）。
// 状态过滤统一转大写：链码只接受 PENDING/APPROVED/REJECTED/REVOKED
// （或空串表示不过滤），传小写会触发链码的 INVALID_REQUEST。
func (f *FabricLedger) ListDocuments(ctx context.Context, filter ListDocumentsFilter) ([]DocumentRecord, error) {
	contract, _, err := f.pickContract(ctx, "")
	if err != nil {
		return nil, err
	}
	status := strings.ToUpper(strings.TrimSpace(filter.Status))
	domain := strings.TrimSpace(filter.Domain)
	payload, err := evaluate(ctx, contract, "ListDocuments", status, domain)
	if err != nil {
		return nil, err
	}
	return decodeWireDocumentList(payload)
}

// GetDocument 查询单个版本（只读）。version 为 nil 时传 0，
// 链码约定 version=0 表示「最新登记版本」。
func (f *FabricLedger) GetDocument(ctx context.Context, docID string, version *int) (DocumentRecord, error) {
	docID = strings.TrimSpace(docID)
	if docID == "" {
		return DocumentRecord{}, fmt.Errorf("%w: doc_id is required", ErrInvalidRequest)
	}
	rawVersion := 0
	if version != nil {
		if *version < 1 {
			return DocumentRecord{}, fmt.Errorf("%w: version must be >= 1", ErrInvalidRequest)
		}
		rawVersion = *version
	}
	contract, _, err := f.pickContract(ctx, "")
	if err != nil {
		return DocumentRecord{}, err
	}
	payload, err := evaluate(ctx, contract, "GetDocument", docID, fmt.Sprintf("%d", rawVersion))
	if err != nil {
		return DocumentRecord{}, err
	}
	return decodeWireDocument(payload)
}

// GetDocumentHistory 拉取某文档全部历史版本（只读），链码按版本升序返回。
func (f *FabricLedger) GetDocumentHistory(ctx context.Context, docID string) ([]DocumentRecord, error) {
	docID = strings.TrimSpace(docID)
	if docID == "" {
		return nil, fmt.Errorf("%w: doc_id is required", ErrInvalidRequest)
	}
	contract, _, err := f.pickContract(ctx, "")
	if err != nil {
		return nil, err
	}
	payload, err := evaluate(ctx, contract, "GetDocumentHistory", docID)
	if err != nil {
		return nil, err
	}
	return decodeWireDocumentList(payload)
}

// ================================ 验真与告警 ================================

// wireVerifyRequest 是发给链码 VerifyChunksBatch 的入参形状，
// 字段名与链码 contract.VerifyInput 完全一致。
type wireVerifyRequest struct {
	Mode  string       `json:"mode"`
	Items []VerifyItem `json:"items"`
}

// VerifyBatch 批量验真（只读，Evaluate）。
//
// 三种验真模式在 live 下如何落地？
//   - trusted：完整可信校验（状态 + 最新版本 + 哈希），链码原生实现，
//     直接把结果透传给调用方；
//   - basic_blockchain：只看「哈希是否一致」。链码不提供这种弱校验
//     （合约作者刻意不给绕过审核的开关），因此网关先取链码的权威结论，
//     再按 basic_blockchain 的语义本地覆盖 valid —— 与 MockLedger 的
//     「expected == observed 即通过」完全一致；
//   - traditional：在 MockLedger 中与 trusted 同口径（reason==OK 才算通过），
//     live 下同样直接透传链码结论。
//
// 之所以「让链码算、网关只做模式裁剪」，是为了避免两套验真逻辑：
// 期望哈希、最新批准版本这些事实只有账本知道，网关若自己去拉数据推断，
// 就会出现第三套口径，三种模式之间的比较实验也就失去意义。
func (f *FabricLedger) VerifyBatch(ctx context.Context, in VerifyBatchInput) (VerifyBatchResponse, error) {
	mode := strings.TrimSpace(in.Mode)
	if mode == "" {
		mode = RagModeTrusted
	}
	switch mode {
	case RagModeTraditional, RagModeBasicBlockchain, RagModeTrusted:
	default:
		return VerifyBatchResponse{}, fmt.Errorf("%w: unsupported verification mode %q", ErrInvalidRequest, mode)
	}
	if len(in.Items) == 0 {
		return VerifyBatchResponse{}, fmt.Errorf("%w: items must not be empty", ErrInvalidRequest)
	}
	for i, item := range in.Items {
		// chunk_id 是「文档#版本#切片下标」的坐标串，链码会严格校验它
		// 与三项坐标一致（防止请求体自相矛盾）。这里提前校验并给出
		// 带下标的清晰报错，而不是转发后换回一条链码内部错误。
		canonical := fmt.Sprintf("%s#v%d#%d", item.DocID, item.Version, item.ChunkIndex)
		if item.ChunkID != canonical {
			return VerifyBatchResponse{}, fmt.Errorf("%w: items[%d].chunk_id %q does not match coordinates %q",
				ErrInvalidRequest, i, item.ChunkID, canonical)
		}
		if strings.TrimSpace(item.ObservedHash) == "" {
			return VerifyBatchResponse{}, fmt.Errorf("%w: items[%d].observed_hash is required", ErrInvalidRequest, i)
		}
	}

	contract, _, err := f.pickContract(ctx, "")
	if err != nil {
		return VerifyBatchResponse{}, err
	}
	// 链码只接受空串或 "trusted"：验真的事实判定始终走完整可信路径，
	// 模式差异由网关在结果层裁剪（见函数注释）。
	req := wireVerifyRequest{Mode: RagModeTrusted, Items: in.Items}
	body, err := json.Marshal(req)
	if err != nil {
		return VerifyBatchResponse{}, fmt.Errorf("encode verify payload: %w", err)
	}

	start := time.Now()
	payload, err := evaluate(ctx, contract, "VerifyChunksBatch", string(body))
	if err != nil {
		return VerifyBatchResponse{}, err
	}
	resp, err := decodeWireVerify(payload)
	if err != nil {
		return VerifyBatchResponse{}, err
	}
	resp.VerifyLatencyMS = float64(time.Since(start).Microseconds()) / 1000.0
	resp.CacheHit = false // 缓存命中与否由外层 cache 封装器统计

	if mode == RagModeBasicBlockchain {
		applyBasicBlockchainValidity(in.Items, resp.Results)
	}
	return resp, nil
}

// applyBasicBlockchainValidity 按「只比哈希」的口径重写 valid：
// 链码给出的 expected_hash 存在且与观测哈希一致即通过，其余字段原样保留，
// 让调用方同时看到「事实（reason/status）」与「该模式下的结论（valid）」。
func applyBasicBlockchainValidity(items []VerifyItem, results []VerifyResultItem) {
	for i := range results {
		if i >= len(items) {
			return
		}
		if results[i].ExpectedHash == nil {
			// 文档未登记：没有期望哈希可比，任何模式都只能判失败。
			results[i].Valid = false
			continue
		}
		observed := strings.ToLower(strings.TrimSpace(items[i].ObservedHash))
		expected := strings.ToLower(strings.TrimSpace(*results[i].ExpectedHash))
		results[i].Valid = observed == expected
	}
}

// wireAlertRequest 是发给链码 RecordTamperAlert 的入参形状
// （链码 contract.AlertInput，query_hash 用字符串、空串表示无）。
type wireAlertRequest struct {
	DocID         string `json:"doc_id"`
	Version       int    `json:"version"`
	ChunkIndex    int    `json:"chunk_index"`
	Reason        string `json:"reason"`
	ExpectedHash  string `json:"expected_hash"`
	ObservedHash  string `json:"observed_hash"`
	DetectedByOrg string `json:"detected_by_org"`
	QueryHash     string `json:"query_hash"`
}

// RecordAlert 把一次投毒告警写上链（写账本，Submit）。
//
// 两道前置校验不可省：
//  1. reason 必须是契约定义的验真原因码（防止把任意文本写进审计链）；
//  2. detected_by_org 必须等于实际签名身份的 MSP —— 链码会重新校验这一点，
//     网关在此先归一化（org1 -> Org1MSP），避免「用 Org1 签名却声称 Org3 检出」。
//     未显式指定时，取 context 的 X-Org-Id，再退回默认机构。
func (f *FabricLedger) RecordAlert(ctx context.Context, in CreateAlertInput) (AlertRecord, error) {
	in.DocID = strings.TrimSpace(in.DocID)
	if in.DocID == "" {
		return AlertRecord{}, fmt.Errorf("%w: doc_id is required", ErrInvalidRequest)
	}
	if in.Version < 0 || in.ChunkIndex < 0 {
		return AlertRecord{}, fmt.Errorf("%w: version and chunk_index must be >= 0", ErrInvalidRequest)
	}
	if !isValidVerifyReason(in.Reason) {
		return AlertRecord{}, fmt.Errorf("%w: invalid alert reason %q", ErrInvalidRequest, in.Reason)
	}
	detectorRaw := strings.TrimSpace(in.DetectedByOrg)
	if detectorRaw == "" {
		if org, ok := OrgFromContext(ctx); ok {
			detectorRaw = org.OrgID
		} else {
			detectorRaw = f.defaultOrg
		}
	}
	detector, err := ResolveOrg(detectorRaw)
	if err != nil {
		return AlertRecord{}, err
	}
	in.DetectedByOrg = detector.MSPID

	contract, _, err := f.pickContract(ctx, detector.MSPID)
	if err != nil {
		return AlertRecord{}, err
	}
	req := wireAlertRequest{
		DocID:         in.DocID,
		Version:       in.Version,
		ChunkIndex:    in.ChunkIndex,
		Reason:        in.Reason,
		ExpectedHash:  strings.TrimSpace(in.ExpectedHash),
		ObservedHash:  strings.TrimSpace(in.ObservedHash),
		DetectedByOrg: detector.MSPID,
	}
	if in.QueryHash != nil {
		req.QueryHash = strings.TrimSpace(*in.QueryHash)
	}
	body, err := json.Marshal(req)
	if err != nil {
		return AlertRecord{}, fmt.Errorf("encode alert payload: %w", err)
	}
	payload, txID, err := submit(ctx, f, contract, "RecordTamperAlert", string(body))
	if err != nil {
		return AlertRecord{}, err
	}
	rec, err := decodeWireAlert(payload)
	if err != nil {
		return AlertRecord{}, err
	}
	if rec.TxID == "" {
		rec.TxID = txID
	}
	return rec, nil
}

// ListAlerts 拉取全部告警（只读，Evaluate），链码按时间倒序返回。
func (f *FabricLedger) ListAlerts(ctx context.Context) ([]AlertRecord, error) {
	contract, _, err := f.pickContract(ctx, "")
	if err != nil {
		return nil, err
	}
	payload, err := evaluate(ctx, contract, "ListTamperAlerts")
	if err != nil {
		return nil, err
	}
	return decodeWireAlertList(payload)
}
