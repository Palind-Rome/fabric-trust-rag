package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/ledger"
)

// ErrorDetail matches docs/api-contract.md §3.6 & api/openapi.yaml ErrorDetail.
type ErrorDetail struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Component string `json:"component,omitempty"`
}

// ErrorResponse wraps errors consistently across all gateway endpoints.
type ErrorResponse struct {
	Error ErrorDetail `json:"error"`
}

// Server exposes the Fabric Gateway REST API over net/http.
type Server struct {
	ledger ledger.Ledger
	mux    *http.ServeMux
}

// NewServer constructs a configured HTTP handler for the given Ledger backend.
func NewServer(l ledger.Ledger) *Server {
	s := &Server{
		ledger: l,
		mux:    http.NewServeMux(),
	}
	s.registerRoutes()
	return s
}

func (s *Server) registerRoutes() {
	s.mux.HandleFunc("GET /api/fabric/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/fabric/documents", s.handleListDocuments)
	s.mux.HandleFunc("POST /api/fabric/documents", s.handleRegisterDocument)
	s.mux.HandleFunc("GET /api/fabric/documents/{doc_id}", s.handleGetDocument)
	s.mux.HandleFunc("GET /api/fabric/documents/{doc_id}/history", s.handleGetDocumentHistory)
	s.mux.HandleFunc("POST /api/fabric/documents/{doc_id}/approve", s.handleApproveDocument)
	s.mux.HandleFunc("POST /api/fabric/documents/{doc_id}/reject", s.handleRejectDocument)
	s.mux.HandleFunc("POST /api/fabric/documents/{doc_id}/revoke", s.handleRevokeDocument)
	s.mux.HandleFunc("POST /api/fabric/verify/batch", s.handleVerifyBatch)
	s.mux.HandleFunc("GET /api/fabric/blocks/status", s.handleBlockStatus)
	s.mux.HandleFunc("GET /api/fabric/alerts", s.handleListAlerts)
	s.mux.HandleFunc("POST /api/fabric/alerts", s.handleCreateAlert)
}

// ServeHTTP adds CORS headers and delegates to the internal ServeMux.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Org-Id")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	// 把 X-Org-Id 请求头翻译成账本层可读的机构身份上下文（Issue #11）：
	// live 模式需要用对应机构的 X.509 私钥签名交易，而 Ledger 接口方法签名保持不变，
	// 因此机构信息通过 context 传递（见 internal/ledger/orgctx.go）。
	// 请求头存在但机构未知时立即返回 400 —— 快速失败，绝不悄悄降级成默认身份。
	if rawOrg := strings.TrimSpace(r.Header.Get("X-Org-Id")); rawOrg != "" {
		orgCtx, _, err := ledger.WithOrgContext(r.Context(), rawOrg)
		if err != nil {
			writeLedgerError(w, err)
			return
		}
		r = r.WithContext(orgCtx)
	}
	s.mux.ServeHTTP(w, r)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, ErrorResponse{
		Error: ErrorDetail{
			Code:      code,
			Message:   msg,
			Component: "fabric-gateway",
		},
	})
}

func writeLedgerError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ledger.ErrInvalidRequest):
		writeError(w, http.StatusBadRequest, "INVALID_REQUEST", err.Error())
	case errors.Is(err, ledger.ErrForbidden):
		writeError(w, http.StatusForbidden, "FORBIDDEN", err.Error())
	case errors.Is(err, ledger.ErrNotFound):
		writeError(w, http.StatusNotFound, "NOT_FOUND", err.Error())
	case errors.Is(err, ledger.ErrConflict):
		writeError(w, http.StatusConflict, "CONFLICT", err.Error())
	case errors.Is(err, ledger.ErrUnavailable):
		writeError(w, http.StatusServiceUnavailable, "DEPENDENCY_UNAVAILABLE", err.Error())
	default:
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", err.Error())
	}
}

func decodeJSON(r *http.Request, dst any) error {
	dec := json.NewDecoder(io.LimitReader(r.Body, 4<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return fmt.Errorf("%w: invalid JSON body: %v", ledger.ErrInvalidRequest, err)
	}
	return nil
}

// resolveActor combines optional X-Org-Id header and body org field,
// rejecting mismatched identities (fail fast).
func resolveActor(r *http.Request, bodyOrg string) (string, error) {
	headerOrg := strings.TrimSpace(r.Header.Get("X-Org-Id"))
	bodyOrg = strings.TrimSpace(bodyOrg)
	if headerOrg != "" && bodyOrg != "" {
		hInfo, err := ledger.ResolveOrg(headerOrg)
		if err != nil {
			return "", err
		}
		bInfo, err := ledger.ResolveOrg(bodyOrg)
		if err != nil {
			return "", err
		}
		if hInfo.OrgID != bInfo.OrgID {
			return "", fmt.Errorf("%w: X-Org-Id (%s) does not match request body org (%s)", ledger.ErrInvalidRequest, headerOrg, bodyOrg)
		}
		return bInfo.MSPID, nil
	}
	if bodyOrg != "" {
		return bodyOrg, nil
	}
	if headerOrg != "" {
		return headerOrg, nil
	}
	return "", fmt.Errorf("%w: organization identity required in body or X-Org-Id header", ledger.ErrInvalidRequest)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	info, err := s.ledger.Health(r.Context())
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func (s *Server) handleListDocuments(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	items, err := s.ledger.ListDocuments(r.Context(), ledger.ListDocumentsFilter{
		Status: q.Get("status"),
		Domain: q.Get("domain"),
	})
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": items,
		"total": len(items),
	})
}

func (s *Server) handleRegisterDocument(w http.ResponseWriter, r *http.Request) {
	var in ledger.RegisterDocumentInput
	if err := decodeJSON(r, &in); err != nil {
		writeLedgerError(w, err)
		return
	}
	actor, err := resolveActor(r, in.AuthorOrg)
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	in.AuthorOrg = actor

	rec, err := s.ledger.RegisterDocument(r.Context(), in)
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, rec)
}

func (s *Server) handleGetDocument(w http.ResponseWriter, r *http.Request) {
	docID := r.PathValue("doc_id")
	var versionPtr *int
	if rawVer := strings.TrimSpace(r.URL.Query().Get("version")); rawVer != "" {
		v, err := strconv.Atoi(rawVer)
		if err != nil || v < 1 {
			writeError(w, http.StatusBadRequest, "INVALID_REQUEST", "version query parameter must be an integer >= 1")
			return
		}
		versionPtr = &v
	}
	rec, err := s.ledger.GetDocument(r.Context(), docID, versionPtr)
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

func (s *Server) handleGetDocumentHistory(w http.ResponseWriter, r *http.Request) {
	docID := r.PathValue("doc_id")
	versions, err := s.ledger.GetDocumentHistory(r.Context(), docID)
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"doc_id":   docID,
		"versions": versions,
	})
}

type approveBody struct {
	Version     int     `json:"version"`
	ReviewerOrg string  `json:"reviewer_org"`
	OrgID       string  `json:"org_id"`
	Comment     *string `json:"comment"`
}

func (s *Server) handleApproveDocument(w http.ResponseWriter, r *http.Request) {
	var body approveBody
	if err := decodeJSON(r, &body); err != nil {
		writeLedgerError(w, err)
		return
	}
	bodyOrg := body.ReviewerOrg
	if bodyOrg == "" {
		bodyOrg = body.OrgID
	}
	actor, err := resolveActor(r, bodyOrg)
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	rec, err := s.ledger.ApproveDocument(r.Context(), ledger.GovernanceActionInput{
		DocID:   r.PathValue("doc_id"),
		Version: body.Version,
		Actor:   actor,
		Comment: body.Comment,
	})
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

type rejectBody struct {
	Version     int     `json:"version"`
	ReviewerOrg string  `json:"reviewer_org"`
	OrgID       string  `json:"org_id"`
	Reason      *string `json:"reason"`
}

func (s *Server) handleRejectDocument(w http.ResponseWriter, r *http.Request) {
	var body rejectBody
	if err := decodeJSON(r, &body); err != nil {
		writeLedgerError(w, err)
		return
	}
	bodyOrg := body.ReviewerOrg
	if bodyOrg == "" {
		bodyOrg = body.OrgID
	}
	actor, err := resolveActor(r, bodyOrg)
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	rec, err := s.ledger.RejectDocument(r.Context(), ledger.GovernanceActionInput{
		DocID:   r.PathValue("doc_id"),
		Version: body.Version,
		Actor:   actor,
		Reason:  body.Reason,
	})
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

type revokeBody struct {
	Version    int     `json:"version"`
	AuditorOrg string  `json:"auditor_org"`
	OrgID      string  `json:"org_id"`
	Reason     *string `json:"reason"`
}

func (s *Server) handleRevokeDocument(w http.ResponseWriter, r *http.Request) {
	var body revokeBody
	if err := decodeJSON(r, &body); err != nil {
		writeLedgerError(w, err)
		return
	}
	bodyOrg := body.AuditorOrg
	if bodyOrg == "" {
		bodyOrg = body.OrgID
	}
	actor, err := resolveActor(r, bodyOrg)
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	rec, err := s.ledger.RevokeDocument(r.Context(), ledger.GovernanceActionInput{
		DocID:   r.PathValue("doc_id"),
		Version: body.Version,
		Actor:   actor,
		Reason:  body.Reason,
	})
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

func (s *Server) handleVerifyBatch(w http.ResponseWriter, r *http.Request) {
	var in ledger.VerifyBatchInput
	if err := decodeJSON(r, &in); err != nil {
		writeLedgerError(w, err)
		return
	}
	resp, err := s.ledger.VerifyBatch(r.Context(), in)
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleBlockStatus(w http.ResponseWriter, r *http.Request) {
	status, err := s.ledger.BlockStatus(r.Context())
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleCreateAlert(w http.ResponseWriter, r *http.Request) {
	var in ledger.CreateAlertInput
	if err := decodeJSON(r, &in); err != nil {
		writeLedgerError(w, err)
		return
	}
	if strings.TrimSpace(in.DetectedByOrg) == "" && strings.TrimSpace(r.Header.Get("X-Org-Id")) != "" {
		in.DetectedByOrg = strings.TrimSpace(r.Header.Get("X-Org-Id"))
	}
	rec, err := s.ledger.RecordAlert(r.Context(), in)
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, rec)
}

func (s *Server) handleListAlerts(w http.ResponseWriter, r *http.Request) {
	items, err := s.ledger.ListAlerts(r.Context())
	if err != nil {
		writeLedgerError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": items,
		"total": len(items),
	})
}
