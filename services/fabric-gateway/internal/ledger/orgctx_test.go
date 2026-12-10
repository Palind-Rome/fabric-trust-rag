package ledger

import (
	"context"
	"errors"
	"testing"
)

// TestWithOrgContextRoundTrip 验证「写入 -> 读取」的完整链路，
// 同时覆盖 org1 别名与 Org1MSP 两种写法都归一化成同一个 OrgInfo。
func TestWithOrgContextRoundTrip(t *testing.T) {
	for _, raw := range []string{"org1", "Org1MSP", "ORG1"} {
		ctx, written, err := WithOrgContext(context.Background(), raw)
		if err != nil {
			t.Fatalf("WithOrgContext(%q) 不应报错: %v", raw, err)
		}
		read, ok := OrgFromContext(ctx)
		if !ok {
			t.Fatalf("OrgFromContext(%q) 应当读到机构信息", raw)
		}
		if read.OrgID != "org1" || read.MSPID != "Org1MSP" {
			t.Fatalf("归一化结果错误: got %+v, want org1/Org1MSP", read)
		}
		if written.OrgID != read.OrgID {
			t.Fatalf("写入与读取的机构不一致: %q vs %q", written.OrgID, read.OrgID)
		}
	}
}

// TestWithOrgContextRejectsUnknownOrg 确认未知机构被快速拒绝，
// 且返回的错误可被 errors.Is 识别为 ErrInvalidRequest（上层据此映射 400）。
func TestWithOrgContextRejectsUnknownOrg(t *testing.T) {
	if _, _, err := WithOrgContext(context.Background(), "org9"); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("未知机构应返回 ErrInvalidRequest, got %v", err)
	}
	if _, _, err := WithOrgContext(context.Background(), "  "); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("空机构应返回 ErrInvalidRequest, got %v", err)
	}
}

// TestOrgFromContextAbsent 覆盖两种「没有设置过」的情况：
// 裸 context、以及 nil context（防御性编程，避免 panic）。
func TestOrgFromContextAbsent(t *testing.T) {
	if _, ok := OrgFromContext(context.Background()); ok {
		t.Fatal("空 context 不应读到机构信息")
	}
	if _, ok := OrgFromContext(nil); ok {
		t.Fatal("nil context 不应读到机构信息")
	}
}

// TestOrgContextIsolation 保证不同请求的 context 互不干扰：
// 这正是 context.WithValue 每次返回新 context 的语义。
func TestOrgContextIsolation(t *testing.T) {
	ctxOrg1, _, err := WithOrgContext(context.Background(), "org1")
	if err != nil {
		t.Fatal(err)
	}
	ctxOrg2, _, err := WithOrgContext(context.Background(), "org2")
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := OrgFromContext(ctxOrg1); got.OrgID != "org1" {
		t.Fatalf("org1 的 context 被污染成 %q", got.OrgID)
	}
	if got, _ := OrgFromContext(ctxOrg2); got.OrgID != "org2" {
		t.Fatalf("org2 的 context 被污染成 %q", got.OrgID)
	}
	if _, ok := OrgFromContext(context.Background()); ok {
		t.Fatal("根 context 不应被任何请求污染")
	}
}
