package ledger

import (
	"context"
)

// 本文件解决一个非常具体的问题：把「这次 HTTP 请求代表哪家机构」从 HTTP 层
// 一路带到账本层（Ledger 实现），中间不改动 Ledger 接口的任何方法签名。
//
// 为什么需要它？
// ------------
// 我们的网关同时服务三个机构（Org1MSP / Org2MSP / Org3MSP）。在 live 模式下，
// 每一笔上链交易都必须用「正确的那把私钥」签名——Fabric 会把交易里携带的
// X.509 证书与 MSP ID 作为交易的身份来源，链码通过 ctx.GetClientIdentity()
// 读到的正是签名者身份。如果网关用错机构的私钥签名，链码会直接拒绝
// （例如 Org1 的贡献者身份却声称 author_org=Org2MSP）。
//
// HTTP 请求头 X-Org-Id 表示调用方想以哪家机构的身份操作。HTTP 层拿到请求头后，
// 需要把它传给 internal/ledger 里的 FabricLedger。传递方式有三种常见做法：
//
//  1. 给 Ledger 接口的每个方法都加一个 org 参数 —— 会改动接口，
//     mock 实现、缓存封装器、所有路由处理函数都得跟着改，牵一发动全身；
//  2. 每次调用都显式传 *http.Request —— 让账本层依赖 HTTP 类型，分层被打破；
//  3. 把机构信息放进 context.Context —— Go 标准做法。
//
// context.Context 是 Go 里贯穿「一次请求生命周期」的携带值的载体：
// 它从 HTTP handler 出发，经过中间件、账本层，一路带着走，
// 期间任何一层都可以读取，但只有写入的那一层知道键是什么。
//
// 键为什么必须是私有类型？
// ----------------------
// context 的键是 interface{}，如果用 string（比如 "org"）当键，
// 别的包万一也用同一个字符串写入了完全不同的值，就会互相覆盖，
// 这类 bug 极难排查。Go 官方的建议是：定义一个「只有本包能声明」的
// 未导出结构体类型作为键（type orgCtxKey struct{}），因为类型名未导出，
// 其他包根本无法构造出相同的类型，从类型系统层面杜绝了键冲突。
type orgCtxKey struct{}

// WithOrgContext 把「本次请求代表的机构」写入 ctx，并返回写入后的 ctx。
//
// 入参 rawOrg 允许是别名（"org1"）或 MSP ID（"Org1MSP"），内部统一通过
// ResolveOrg 归一化，因此下游读取到的永远是规范化的 OrgInfo。
// 若机构未知，立即返回 ErrInvalidRequest —— 这符合本项目「快速失败」原则：
// 身份不认识就不该继续往下走，而不是悄悄换成默认机构。
//
// 返回值 (newCtx, OrgInfo, error) 中：
//   - newCtx 只有在 error == nil 时才有效；
//   - OrgInfo 让调用方能顺手拿到 MSP ID 等信息，避免二次解析。
func WithOrgContext(ctx context.Context, rawOrg string) (context.Context, OrgInfo, error) {
	org, err := ResolveOrg(rawOrg)
	if err != nil {
		return nil, OrgInfo{}, err
	}
	return context.WithValue(ctx, orgCtxKey{}, org), org, nil
}

// OrgFromContext 读取之前写入的机构信息。
//
// 第二个返回值 bool 表示「有没有设置过」：
//   - false：本次请求没有携带 X-Org-Id（或调用方在非 HTTP 场景下直接调用账本），
//     此时账本层应使用配置文件里的默认机构身份，而不是报错——
//     查询类接口（如列出文档）并不强制指定身份；
//   - true：使用读到的机构；如果该机构在 live 配置里没有登记证书，
//     账本层会显式报错（见 fabric.go），不会静默借用别的机构身份。
func OrgFromContext(ctx context.Context) (OrgInfo, bool) {
	if ctx == nil {
		return OrgInfo{}, false
	}
	org, ok := ctx.Value(orgCtxKey{}).(OrgInfo)
	if !ok {
		return OrgInfo{}, false
	}
	return org, true
}
