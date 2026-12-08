package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/api"
	"github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/ledger"
)

func getenv(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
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
		log.Fatalf("[fabric-gateway] FABRIC_MODE=live requires Hyperledger Fabric 2.5 Gateway SDK adapter (see Issue #11); set FABRIC_MODE=mock for offline ledger mode")
	default:
		log.Fatalf("[fabric-gateway] unsupported FABRIC_MODE=%q (expected 'mock' or 'live')", mode)
	}

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           api.NewServer(backend),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Printf("[fabric-gateway] listening on :%s (mode=%s, channel=%s, chaincode=%s)", port, mode, channel, chaincode)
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
