package ledger

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	gwcrypto "github.com/Palind-Rome/fabric-trust-rag/services/fabric-gateway/internal/crypto"
)

type docKey struct {
	DocID   string
	Version int
}

type persistedState struct {
	BlockHeight int              `json:"block_height"`
	TxCounter   int              `json:"tx_counter"`
	Documents   []DocumentRecord `json:"documents"`
	Alerts      []AlertRecord    `json:"alerts"`
}

// MockLedger is a thread-safe in-memory (with optional JSON file persistence)
// ledger mirroring the Hyperledger Fabric chaincode state machine.
type MockLedger struct {
	mu          sync.RWMutex
	channel     string
	chaincode   string
	stateFile   string
	blockHeight int
	txCounter   int
	documents   map[docKey]DocumentRecord
	alerts      []AlertRecord
}

// NewMockLedger creates a MockLedger. If stateFile is non-empty and exists,
// previous state is loaded from disk.
func NewMockLedger(channel, chaincode, stateFile string) (*MockLedger, error) {
	if channel == "" {
		channel = "ragchannel"
	}
	if chaincode == "" {
		chaincode = "trustrag"
	}
	m := &MockLedger{
		channel:   channel,
		chaincode: chaincode,
		stateFile: strings.TrimSpace(stateFile),
		documents: make(map[docKey]DocumentRecord),
		alerts:    make([]AlertRecord, 0),
	}
	if m.stateFile != "" {
		if err := m.loadFromDisk(); err != nil {
			return nil, err
		}
	}
	return m, nil
}

func (m *MockLedger) loadFromDisk() error {
	raw, err := os.ReadFile(m.stateFile)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("read mock ledger state %s: %w", m.stateFile, err)
	}
	var st persistedState
	if err := json.Unmarshal(raw, &st); err != nil {
		return fmt.Errorf("decode mock ledger state %s: %w", m.stateFile, err)
	}
	m.blockHeight = st.BlockHeight
	m.txCounter = st.TxCounter
	for _, doc := range st.Documents {
		m.documents[docKey{DocID: doc.DocID, Version: doc.Version}] = cloneDoc(doc)
	}
	m.alerts = append(m.alerts[:0], st.Alerts...)
	return nil
}

func (m *MockLedger) persistLocked() error {
	if m.stateFile == "" {
		return nil
	}
	docs := make([]DocumentRecord, 0, len(m.documents))
	for _, doc := range m.documents {
		docs = append(docs, cloneDoc(doc))
	}
	sort.Slice(docs, func(i, j int) bool {
		if docs[i].DocID == docs[j].DocID {
			return docs[i].Version < docs[j].Version
		}
		return docs[i].DocID < docs[j].DocID
	})
	st := persistedState{
		BlockHeight: m.blockHeight,
		TxCounter:   m.txCounter,
		Documents:   docs,
		Alerts:      append([]AlertRecord(nil), m.alerts...),
	}
	if err := os.MkdirAll(filepath.Dir(m.stateFile), 0o755); err != nil {
		return fmt.Errorf("create state dir: %w", err)
	}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return fmt.Errorf("encode state: %w", err)
	}
	tmp := m.stateFile + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return fmt.Errorf("write tmp state: %w", err)
	}
	return os.Rename(tmp, m.stateFile)
}

func (m *MockLedger) nextTxLocked(parts ...any) (string, int) {
	m.txCounter++
	m.blockHeight++
	var b strings.Builder
	fmt.Fprintf(&b, "%d", m.txCounter)
	for _, p := range parts {
		fmt.Fprintf(&b, "|%v", p)
	}
	sum := sha256.Sum256([]byte(b.String()))
	return hex.EncodeToString(sum[:])[:16], m.blockHeight
}

func cloneDoc(d DocumentRecord) DocumentRecord {
	cp := d
	cp.ChunkHashes = append([]string(nil), d.ChunkHashes...)
	cp.Approvals = append([]VoteRecord(nil), d.Approvals...)
	cp.Rejections = append([]VoteRecord(nil), d.Rejections...)
	if d.IPFSCid != nil {
		s := *d.IPFSCid
		cp.IPFSCid = &s
	}
	return cp
}

// Health returns gateway and mock ledger metadata.
func (m *MockLedger) Health(_ context.Context) (HealthInfo, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return HealthInfo{
		Status:      "ok",
		Mode:        "mock",
		Channel:     m.channel,
		Chaincode:   m.chaincode,
		BlockHeight: m.blockHeight,
		Orgs:        []string{"Org1MSP", "Org2MSP", "Org3MSP"},
	}, nil
}

// BlockStatus returns current block/tx counters; the plain mock ledger has no cache.
func (m *MockLedger) BlockStatus(_ context.Context) (BlockStatus, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return BlockStatus{
		Mode:        "mock",
		Channel:     m.channel,
		Chaincode:   m.chaincode,
		BlockHeight: m.blockHeight,
		TxCount:     m.txCounter,
		Cache:       CacheStatus{Enabled: false},
		Timestamp:   time.Now().UTC(),
	}, nil
}

// RegisterDocument validates and commits a new document version in PENDING status.
func (m *MockLedger) RegisterDocument(_ context.Context, in RegisterDocumentInput) (DocumentRecord, error) {
	docID := strings.TrimSpace(in.DocID)
	title := strings.TrimSpace(in.Title)
	domain := strings.TrimSpace(in.Domain)
	sig := strings.TrimSpace(in.AuthorSignature)

	if docID == "" || title == "" || domain == "" || sig == "" {
		return DocumentRecord{}, fmt.Errorf("%w: doc_id, title, domain, and author_signature are required", ErrInvalidRequest)
	}
	if in.Version < 1 {
		return DocumentRecord{}, fmt.Errorf("%w: version must be >= 1", ErrInvalidRequest)
	}
	reqApprovals := in.RequiredApprovals
	if reqApprovals == 0 {
		reqApprovals = 2
	}
	if reqApprovals < 1 || reqApprovals > 3 {
		return DocumentRecord{}, fmt.Errorf("%w: required_approvals must be between 1 and 3", ErrInvalidRequest)
	}

	org, err := ResolveOrg(in.AuthorOrg)
	if err != nil {
		return DocumentRecord{}, err
	}
	if !org.HasRole("contributor") {
		return DocumentRecord{}, fmt.Errorf("%w: %s lacks contributor role", ErrForbidden, org.MSPID)
	}

	if len(in.ChunkHashes) == 0 {
		return DocumentRecord{}, fmt.Errorf("%w: chunk_hashes must not be empty", ErrInvalidRequest)
	}
	normHashes := make([]string, len(in.ChunkHashes))
	for i, h := range in.ChunkHashes {
		nh, err := gwcrypto.ValidateSHA256Hex(h)
		if err != nil {
			return DocumentRecord{}, fmt.Errorf("%w: chunk_hashes[%d]: %v", ErrInvalidRequest, i, err)
		}
		normHashes[i] = nh
	}
	normRoot, err := gwcrypto.ValidateSHA256Hex(in.MerkleRoot)
	if err != nil {
		return DocumentRecord{}, fmt.Errorf("%w: merkle_root: %v", ErrInvalidRequest, err)
	}
	computedRoot, err := gwcrypto.ComputeMerkleRoot(normHashes)
	if err != nil {
		return DocumentRecord{}, fmt.Errorf("%w: %v", ErrInvalidRequest, err)
	}
	if computedRoot != normRoot {
		return DocumentRecord{}, fmt.Errorf("%w: merkle_root does not match chunk_hashes (got %s, computed %s)", ErrInvalidRequest, normRoot, computedRoot)
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	key := docKey{DocID: docID, Version: in.Version}
	if _, exists := m.documents[key]; exists {
		return DocumentRecord{}, fmt.Errorf("%w: document %s v%d already registered", ErrConflict, docID, in.Version)
	}

	now := time.Now().UTC()
	txID, blockNum := m.nextTxLocked("register", docID, in.Version, normRoot)
	var ipfsCopy *string
	if in.IPFSCid != nil && strings.TrimSpace(*in.IPFSCid) != "" {
		s := strings.TrimSpace(*in.IPFSCid)
		ipfsCopy = &s
	}

	rec := DocumentRecord{
		DocID:             docID,
		Version:           in.Version,
		Title:             title,
		Domain:            domain,
		AuthorOrg:         org.MSPID,
		AuthorMSPID:       org.MSPID,
		AuthorSignature:   sig,
		MerkleRoot:        normRoot,
		ChunkHashes:       normHashes,
		ChunkCount:        len(normHashes),
		IPFSCid:           ipfsCopy,
		Status:            StatusPending,
		RequiredApprovals: reqApprovals,
		Approvals:         make([]VoteRecord, 0),
		Rejections:        make([]VoteRecord, 0),
		TxID:              txID,
		BlockNumber:       blockNum,
		CreatedAt:         now,
		UpdatedAt:         now,
	}
	m.documents[key] = rec
	if err := m.persistLocked(); err != nil {
		return DocumentRecord{}, err
	}
	return cloneDoc(rec), nil
}

// ListDocuments returns the latest version of each document matching the optional filters.
func (m *MockLedger) ListDocuments(_ context.Context, filter ListDocumentsFilter) ([]DocumentRecord, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	latestByID := make(map[string]DocumentRecord)
	for _, doc := range m.documents {
		cur, exists := latestByID[doc.DocID]
		if !exists || doc.Version > cur.Version {
			latestByID[doc.DocID] = doc
		}
	}

	out := make([]DocumentRecord, 0, len(latestByID))
	statusFilter := strings.ToUpper(strings.TrimSpace(filter.Status))
	domainFilter := strings.TrimSpace(filter.Domain)
	for _, doc := range latestByID {
		if statusFilter != "" && doc.Status != statusFilter {
			continue
		}
		if domainFilter != "" && doc.Domain != domainFilter {
			continue
		}
		out = append(out, cloneDoc(doc))
	}

	sort.Slice(out, func(i, j int) bool {
		if !out[i].UpdatedAt.Equal(out[j].UpdatedAt) {
			return out[i].UpdatedAt.After(out[j].UpdatedAt)
		}
		return out[i].DocID < out[j].DocID
	})
	return out, nil
}

// GetDocument fetches one version (or the latest version if version is nil).
func (m *MockLedger) GetDocument(_ context.Context, docID string, version *int) (DocumentRecord, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	if version != nil {
		rec, ok := m.documents[docKey{DocID: docID, Version: *version}]
		if !ok {
			return DocumentRecord{}, fmt.Errorf("%w: document %s v%d not found", ErrNotFound, docID, *version)
		}
		return cloneDoc(rec), nil
	}

	var found bool
	var latest DocumentRecord
	for _, doc := range m.documents {
		if doc.DocID == docID && (!found || doc.Version > latest.Version) {
			latest = doc
			found = true
		}
	}
	if !found {
		return DocumentRecord{}, fmt.Errorf("%w: document %s not found", ErrNotFound, docID)
	}
	return cloneDoc(latest), nil
}

// GetDocumentHistory returns all versions of docID ordered ascending by version.
func (m *MockLedger) GetDocumentHistory(_ context.Context, docID string) ([]DocumentRecord, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	out := make([]DocumentRecord, 0)
	for _, doc := range m.documents {
		if doc.DocID == docID {
			out = append(out, cloneDoc(doc))
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%w: document %s not found", ErrNotFound, docID)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Version < out[j].Version
	})
	return out, nil
}

// ApproveDocument casts one cross-org endorsement vote and auto-approves at k-of-n.
func (m *MockLedger) ApproveDocument(_ context.Context, in GovernanceActionInput) (DocumentRecord, error) {
	org, err := ResolveOrg(in.Actor)
	if err != nil {
		return DocumentRecord{}, err
	}
	if !org.HasRole("reviewer") {
		return DocumentRecord{}, fmt.Errorf("%w: %s lacks reviewer role", ErrForbidden, org.MSPID)
	}
	if in.Version < 1 {
		return DocumentRecord{}, fmt.Errorf("%w: version must be >= 1", ErrInvalidRequest)
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	key := docKey{DocID: in.DocID, Version: in.Version}
	doc, ok := m.documents[key]
	if !ok {
		return DocumentRecord{}, fmt.Errorf("%w: document %s v%d not found", ErrNotFound, in.DocID, in.Version)
	}
	if doc.Status != StatusPending {
		return DocumentRecord{}, fmt.Errorf("%w: document %s v%d is %s and cannot be approved", ErrConflict, in.DocID, in.Version, doc.Status)
	}
	if org.MSPID == doc.AuthorMSPID {
		return DocumentRecord{}, fmt.Errorf("%w: author org %s cannot self-approve its own document", ErrForbidden, org.MSPID)
	}
	for _, v := range doc.Approvals {
		if v.MSPID == org.MSPID {
			return DocumentRecord{}, fmt.Errorf("%w: %s has already approved %s v%d", ErrConflict, org.MSPID, in.DocID, in.Version)
		}
	}

	now := time.Now().UTC()
	txID, blockNum := m.nextTxLocked("approve", in.DocID, in.Version, org.MSPID)
	doc.Approvals = append(doc.Approvals, VoteRecord{
		OrgID:     org.OrgID,
		MSPID:     org.MSPID,
		Comment:   in.Comment,
		Timestamp: now,
	})
	if len(doc.Approvals) >= doc.RequiredApprovals {
		doc.Status = StatusApproved
	}
	doc.TxID = txID
	doc.BlockNumber = blockNum
	doc.UpdatedAt = now
	m.documents[key] = doc
	if err := m.persistLocked(); err != nil {
		return DocumentRecord{}, err
	}
	return cloneDoc(doc), nil
}

// RejectDocument rejects a pending document version.
func (m *MockLedger) RejectDocument(_ context.Context, in GovernanceActionInput) (DocumentRecord, error) {
	org, err := ResolveOrg(in.Actor)
	if err != nil {
		return DocumentRecord{}, err
	}
	if !org.HasRole("reviewer") {
		return DocumentRecord{}, fmt.Errorf("%w: %s lacks reviewer role", ErrForbidden, org.MSPID)
	}
	if in.Version < 1 {
		return DocumentRecord{}, fmt.Errorf("%w: version must be >= 1", ErrInvalidRequest)
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	key := docKey{DocID: in.DocID, Version: in.Version}
	doc, ok := m.documents[key]
	if !ok {
		return DocumentRecord{}, fmt.Errorf("%w: document %s v%d not found", ErrNotFound, in.DocID, in.Version)
	}
	if doc.Status != StatusPending {
		return DocumentRecord{}, fmt.Errorf("%w: document %s v%d is %s and cannot be rejected", ErrConflict, in.DocID, in.Version, doc.Status)
	}

	now := time.Now().UTC()
	txID, blockNum := m.nextTxLocked("reject", in.DocID, in.Version, org.MSPID)
	doc.Rejections = append(doc.Rejections, VoteRecord{
		OrgID:     org.OrgID,
		MSPID:     org.MSPID,
		Reason:    in.Reason,
		Timestamp: now,
	})
	doc.Status = StatusRejected
	doc.TxID = txID
	doc.BlockNumber = blockNum
	doc.UpdatedAt = now
	m.documents[key] = doc
	if err := m.persistLocked(); err != nil {
		return DocumentRecord{}, err
	}
	return cloneDoc(doc), nil
}

// RevokeDocument revokes an approved document version (auditor role required).
func (m *MockLedger) RevokeDocument(_ context.Context, in GovernanceActionInput) (DocumentRecord, error) {
	org, err := ResolveOrg(in.Actor)
	if err != nil {
		return DocumentRecord{}, err
	}
	if !org.HasRole("auditor") {
		return DocumentRecord{}, fmt.Errorf("%w: %s lacks auditor role", ErrForbidden, org.MSPID)
	}
	if in.Version < 1 {
		return DocumentRecord{}, fmt.Errorf("%w: version must be >= 1", ErrInvalidRequest)
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	key := docKey{DocID: in.DocID, Version: in.Version}
	doc, ok := m.documents[key]
	if !ok {
		return DocumentRecord{}, fmt.Errorf("%w: document %s v%d not found", ErrNotFound, in.DocID, in.Version)
	}
	if doc.Status != StatusApproved {
		return DocumentRecord{}, fmt.Errorf("%w: only APPROVED documents can be revoked (current: %s)", ErrConflict, doc.Status)
	}

	now := time.Now().UTC()
	txID, blockNum := m.nextTxLocked("revoke", in.DocID, in.Version, org.MSPID)
	doc.Rejections = append(doc.Rejections, VoteRecord{
		OrgID:     org.OrgID,
		MSPID:     org.MSPID,
		Reason:    in.Reason,
		Timestamp: now,
	})
	doc.Status = StatusRevoked
	doc.TxID = txID
	doc.BlockNumber = blockNum
	doc.UpdatedAt = now
	m.documents[key] = doc
	if err := m.persistLocked(); err != nil {
		return DocumentRecord{}, err
	}
	return cloneDoc(doc), nil
}

func (m *MockLedger) latestApprovedVersionLocked(docID string) (int, bool) {
	var best int
	var found bool
	for _, doc := range m.documents {
		if doc.DocID == docID && doc.Status == StatusApproved && (!found || doc.Version > best) {
			best = doc.Version
			found = true
		}
	}
	return best, found
}

// VerifyBatch validates candidate chunks against on-chain records in a single call.
func (m *MockLedger) VerifyBatch(_ context.Context, in VerifyBatchInput) (VerifyBatchResponse, error) {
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

	start := time.Now()
	m.mu.RLock()
	defer m.mu.RUnlock()

	results := make([]VerifyResultItem, 0, len(in.Items))
	for _, item := range in.Items {
		observed := strings.ToLower(strings.TrimSpace(item.ObservedHash))
		doc, exists := m.documents[docKey{DocID: item.DocID, Version: item.Version}]
		latestApproved, hasApproved := m.latestApprovedVersionLocked(item.DocID)

		if !exists {
			reason := ReasonUnregistered
			if hasApproved && item.Version < latestApproved {
				reason = ReasonRevokedOrStale
			}
			results = append(results, VerifyResultItem{
				ChunkID:         item.ChunkID,
				Valid:           false,
				Reason:          reason,
				ExpectedHash:    nil,
				DocStatus:       nil,
				IsLatestVersion: false,
				Proof:           nil,
			})
			continue
		}

		statusCopy := doc.Status
		isLatest := hasApproved && latestApproved == item.Version

		if item.ChunkIndex < 0 || item.ChunkIndex >= doc.ChunkCount {
			results = append(results, VerifyResultItem{
				ChunkID:         item.ChunkID,
				Valid:           false,
				Reason:          ReasonChunkIndexOutOfRange,
				ExpectedHash:    nil,
				DocStatus:       &statusCopy,
				IsLatestVersion: isLatest,
				Proof:           nil,
			})
			continue
		}

		expected := doc.ChunkHashes[item.ChunkIndex]
		expectedCopy := expected

		var reason string
		switch {
		case doc.Status == StatusPending:
			reason = ReasonNotApproved
		case doc.Status == StatusRejected || doc.Status == StatusRevoked || !isLatest:
			reason = ReasonRevokedOrStale
		case expected != observed:
			reason = ReasonHashMismatch
		default:
			reason = ReasonOK
		}

		var valid bool
		if mode == RagModeBasicBlockchain {
			valid = expected == observed
		} else {
			valid = reason == ReasonOK
		}

		var proof *TrustProof
		if valid {
			approvers := make([]string, 0, len(doc.Approvals))
			for _, v := range doc.Approvals {
				approvers = append(approvers, v.MSPID)
			}
			proof = &TrustProof{
				TxID:        doc.TxID,
				BlockNumber: doc.BlockNumber,
				AuthorOrg:   doc.AuthorMSPID,
				Approvers:   approvers,
				MerkleRoot:  doc.MerkleRoot,
				ChunkHash:   expected,
				Version:     doc.Version,
			}
		}

		results = append(results, VerifyResultItem{
			ChunkID:         item.ChunkID,
			Valid:           valid,
			Reason:          reason,
			ExpectedHash:    &expectedCopy,
			DocStatus:       &statusCopy,
			IsLatestVersion: isLatest,
			Proof:           proof,
		})
	}

	elapsedMS := float64(time.Since(start).Microseconds()) / 1000.0
	return VerifyBatchResponse{
		VerifyLatencyMS: elapsedMS,
		CacheHit:        false,
		Results:         results,
	}, nil
}

func isValidVerifyReason(r string) bool {
	switch r {
	case ReasonOK, ReasonHashMismatch, ReasonUnregistered, ReasonNotApproved, ReasonRevokedOrStale, ReasonChunkIndexOutOfRange:
		return true
	default:
		return false
	}
}

// RecordAlert stores an immutable tamper alert on chain, deduplicating identical incidents.
func (m *MockLedger) RecordAlert(_ context.Context, in CreateAlertInput) (AlertRecord, error) {
	docID := strings.TrimSpace(in.DocID)
	if docID == "" {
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
		detectorRaw = "Org3MSP"
	}
	detector, err := ResolveOrg(detectorRaw)
	if err != nil {
		return AlertRecord{}, err
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	for _, existing := range m.alerts {
		if existing.DocID == docID &&
			existing.Version == in.Version &&
			existing.ChunkIndex == in.ChunkIndex &&
			existing.Reason == in.Reason &&
			existing.ObservedHash == in.ObservedHash {
			return existing, nil
		}
	}

	txID, blockNum := m.nextTxLocked("alert", docID, in.Version, in.ChunkIndex, in.Reason)
	var queryHashCopy *string
	if in.QueryHash != nil && strings.TrimSpace(*in.QueryHash) != "" {
		s := strings.TrimSpace(*in.QueryHash)
		queryHashCopy = &s
	}

	rec := AlertRecord{
		AlertID:       fmt.Sprintf("alert-%06d", len(m.alerts)+1),
		DocID:         docID,
		Version:       in.Version,
		ChunkIndex:    in.ChunkIndex,
		Reason:        in.Reason,
		ExpectedHash:  in.ExpectedHash,
		ObservedHash:  in.ObservedHash,
		DetectedByOrg: detector.MSPID,
		QueryHash:     queryHashCopy,
		Timestamp:     time.Now().UTC(),
		TxID:          txID,
		BlockNumber:   blockNum,
	}
	m.alerts = append(m.alerts, rec)
	if err := m.persistLocked(); err != nil {
		return AlertRecord{}, err
	}
	return rec, nil
}

// ListAlerts returns all recorded tamper alerts, newest first.
func (m *MockLedger) ListAlerts(_ context.Context) ([]AlertRecord, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	n := len(m.alerts)
	out := make([]AlertRecord, n)
	for i := 0; i < n; i++ {
		out[i] = m.alerts[n-1-i]
	}
	return out, nil
}
