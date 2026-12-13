package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/api"
	"github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/cache"
	"github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/ledger"
)

func getenv(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func getenvBool(key string, fallback bool) bool {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	value, err := strconv.ParseBool(raw)
	if err != nil {
		log.Fatalf("[fabric-gateway] %s must be a boolean, got %q: %v", key, raw, err)
	}
	return value
}

func getenvInt(key string, fallback int) int {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	value, err := strconv.Atoi(raw)
	if err != nil {
		log.Fatalf("[fabric-gateway] %s must be an integer, got %q: %v", key, raw, err)
	}
	return value
}

func getenvDuration(key string, fallback time.Duration) time.Duration {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	value, err := time.ParseDuration(raw)
	if err != nil {
		log.Fatalf("[fabric-gateway] %s must be a Go duration (e.g. 5s), got %q: %v", key, raw, err)
	}
	return value
}

func main() {
	mode := strings.ToLower(getenv("FABRIC_MODE", "mock"))
	port := getenv("FABRIC_GATEWAY_PORT", "8080")
	channel := getenv("FABRIC_CHANNEL", "ragchannel")
	chaincode := getenv("FABRIC_CHAINCODE", "trustrag")
	stateFile := strings.TrimSpace(os.Getenv("MOCK_LEDGER_FILE"))

	var backend ledger.Ledger
	var err error

	switch mode {
	case "mock":
		backend, err = ledger.NewMockLedger(channel, chaincode, stateFile)
		if err != nil {
			log.Fatalf("[fabric-gateway] failed to initialize mock ledger: %v", err)
		}
	case "live":
		// live 模式：加载真实 Fabric 2.5 连接配置（连接描述 + 环境变量），
		// 为 Org1/Org2/Org3 分别建立 gRPC 连接与 Gateway 句柄。
		// 任何配置或证书错误都在这里立刻失败（Fail Fast），
		// 不允许带着半份配置提供服务——详见 internal/ledger/fabricconfig.go。
		fabricCfg, cfgErr := ledger.LoadFabricConfig(os.Getenv)
		if cfgErr != nil {
			log.Fatalf("[fabric-gateway] invalid live Fabric config: %v", cfgErr)
		}
		fabric, liveErr := ledger.NewFabricLedger(context.Background(), fabricCfg)
		if liveErr != nil {
			log.Fatalf("[fabric-gateway] failed to connect Hyperledger Fabric: %v", liveErr)
		}
		defer fabric.Close()
		// live 模式下通道/链码以配置加载结果为准（允许通过连接描述覆盖）。
		channel, chaincode = fabricCfg.Channel, fabricCfg.Chaincode
		backend = fabric
		log.Printf("[fabric-gateway] live adapter ready: channel=%s chaincode=%s orgs=%v default_org=%s",
			channel, chaincode, fabricCfg.OrgIDs(), fabricCfg.DefaultOrg)
	default:
		log.Fatalf("[fabric-gateway] unsupported FABRIC_MODE=%q (expected 'mock' or 'live')", mode)
	}

	verifyCacheEnabled := getenvBool("VERIFY_CACHE_ENABLED", false)
	cached, err := cache.NewCachedLedger(backend, cache.Config{
		Enabled:  verifyCacheEnabled,
		Capacity: getenvInt("VERIFY_CACHE_CAPACITY", 256),
		TTL:      getenvDuration("VERIFY_CACHE_TTL", 5*time.Second),
	})
	if err != nil {
		log.Fatalf("[fabric-gateway] failed to initialize verification cache: %v", err)
	}
	backend = cached

	srv := &http.Server{
		Addr:              os.Getenv("FABRIC_GATEWAY_HOST") + ":" + port,
		Handler:           api.NewServer(backend),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Printf("[fabric-gateway] listening on %s (mode=%s, channel=%s, chaincode=%s, verify_cache=%t)",
			srv.Addr, mode, channel, chaincode, verifyCacheEnabled)
		if serveErr := srv.ListenAndServe(); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			log.Fatalf("[fabric-gateway] server error: %v", serveErr)
		}
	}()

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("[fabric-gateway] shutdown error: %v", err)
	}
}
