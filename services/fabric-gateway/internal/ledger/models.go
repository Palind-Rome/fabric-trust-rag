package ledger

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

// Domain errors mapped to HTTP status codes in internal/api.
var (
	ErrInvalidRequest = errors.New("invalid request")
	ErrForbidden      = errors.New("forbidden")
	ErrNotFound       = errors.New("not found")
	ErrConflict       = errors.New("conflict")
	ErrUnavailable    = errors.New("unavailable")
)

// Document lifecycle statuses.
const (
	StatusPending  = "PENDING"
	StatusApproved = "APPROVED"
	StatusRejected = "REJECTED"
	StatusRevoked  = "REVOKED"
)

// Retrieval-time verification reason codes.
const (
	ReasonOK                   = "OK"
	ReasonHashMismatch         = "HASH_MISMATCH"
	ReasonUnregistered         = "UNREGISTERED"
	ReasonNotApproved          = "NOT_APPROVED"
	ReasonRevokedOrStale       = "REVOKED_OR_STALE"
	ReasonChunkIndexOutOfRange = "CHUNK_INDEX_OUT_OF_RANGE"
)

// Supported RAG verification modes.
const (
	RagModeTraditional     = "traditional"
	RagModeBasicBlockchain = "basic_blockchain"
	RagModeTrusted         = "trusted"
)

// OrgInfo defines canonical consortium organization metadata and RBAC roles.
type OrgInfo struct {
	OrgID       string
	MSPID       string
	DisplayName string
	Roles       map[string]bool
}

var consortiumOrgs = map[string]OrgInfo{
	"org1": {
		OrgID:       "org1",
		MSPID:       "Org1MSP",
		DisplayName: "协和医疗研究院（医院A）",
		Roles:       map[string]bool{"contributor": true},
	},
	"org2": {
		OrgID:       "org2",
		MSPID:       "Org2MSP",
		DisplayName: "同济教研联盟（高校B）",
		Roles:       map[string]bool{"contributor": true, "reviewer": true},
	},
	"org3": {
		OrgID:       "org3",
		MSPID:       "Org3MSP",
		DisplayName: "联盟监管审计中心（审计C）",
		Roles:       map[string]bool{"reviewer": true, "auditor": true},
	},
}

var orgAliases = map[string]string{
	"org1":    "org1",
	"org1msp": "org1",
	"org2":    "org2",
	"org2msp": "org2",
	"org3":    "org3",
	"org3msp": "org3",
}

// ResolveOrg resolves an org_id or MSP ID (e.g. "org1" or "Org1MSP") into OrgInfo.
func ResolveOrg(raw string) (OrgInfo, error) {
	cleaned := strings.TrimSpace(raw)
	if cleaned == "" {
		return OrgInfo{}, fmt.Errorf("%w: organization identity is required", ErrInvalidRequest)
	}
	key, ok := orgAliases[strings.ToLower(cleaned)]
	if !ok {
		return OrgInfo{}, fmt.Errorf("%w: unknown organization %q", ErrInvalidRequest, raw)
	}
	return consortiumOrgs[key], nil
}

// HasRole reports whether the organization holds the requested role.
func (o OrgInfo) HasRole(role string) bool {
	return o.Roles[role]
}

// HealthInfo represents GET /api/fabric/health response.
type HealthInfo struct {
	Status      string   `json:"status"`
	Mode        string   `json:"mode"`
	Channel     string   `json:"channel"`
	Chaincode   string   `json:"chaincode"`
	BlockHeight int      `json:"block_height"`
	Orgs        []string `json:"orgs"`
}

// VoteRecord stores one approval, rejection, or revocation record on chain.
type VoteRecord struct {
	OrgID     string    `json:"org_id"`
	MSPID     string    `json:"msp_id"`
	Comment   *string   `json:"comment"`
	Reason    *string   `json:"reason"`
	Timestamp time.Time `json:"timestamp"`
}

// DocumentRecord mirrors KnowledgeRecord stored on the ledger.
type DocumentRecord struct {
	DocID             string       `json:"doc_id"`
	Version           int          `json:"version"`
	Title             string       `json:"title"`
	Domain            string       `json:"domain"`
	AuthorOrg         string       `json:"author_org"`
	AuthorMSPID       string       `json:"author_msp_id"`
	AuthorSignature   string       `json:"author_signature"`
	MerkleRoot        string       `json:"merkle_root"`
	ChunkHashes       []string     `json:"chunk_hashes"`
	ChunkCount        int          `json:"chunk_count"`
	IPFSCid           *string      `json:"ipfs_cid"`
	Status            string       `json:"status"`
	RequiredApprovals int          `json:"required_approvals"`
	Approvals         []VoteRecord `json:"approvals"`
	Rejections        []VoteRecord `json:"rejections"`
	TxID              string       `json:"tx_id"`
	BlockNumber       int          `json:"block_number"`
	CreatedAt         time.Time    `json:"created_at"`
	UpdatedAt         time.Time    `json:"updated_at"`
}

// RegisterDocumentInput defines POST /api/fabric/documents payload.
type RegisterDocumentInput struct {
	DocID             string   `json:"doc_id"`
	Version           int      `json:"version"`
	Title             string   `json:"title"`
	Domain            string   `json:"domain"`
	AuthorOrg         string   `json:"author_org"`
	AuthorSignature   string   `json:"author_signature"`
	MerkleRoot        string   `json:"merkle_root"`
	ChunkHashes       []string `json:"chunk_hashes"`
	IPFSCid           *string  `json:"ipfs_cid,omitempty"`
	RequiredApprovals int      `json:"required_approvals,omitempty"`
}

// ListDocumentsFilter holds optional query filters for GET /api/fabric/documents.
type ListDocumentsFilter struct {
	Status string
	Domain string
}

// GovernanceActionInput defines approve/reject/revoke request parameters.
type GovernanceActionInput struct {
	DocID   string
	Version int
	Actor   string
	Comment *string
	Reason  *string
}

// VerifyItem is one candidate chunk checked in POST /api/fabric/verify/batch.
type VerifyItem struct {
	ChunkID      string `json:"chunk_id"`
	DocID        string `json:"doc_id"`
	Version      int    `json:"version"`
	ChunkIndex   int    `json:"chunk_index"`
	ObservedHash string `json:"observed_hash"`
}

// VerifyBatchInput defines POST /api/fabric/verify/batch payload.
type VerifyBatchInput struct {
	Mode  string       `json:"mode"`
	Items []VerifyItem `json:"items"`
}

// TrustProof contains on-chain provenance attached to a verified chunk.
type TrustProof struct {
	TxID        string   `json:"tx_id"`
	BlockNumber int      `json:"block_number"`
	AuthorOrg   string   `json:"author_org"`
	Approvers   []string `json:"approvers"`
	MerkleRoot  string   `json:"merkle_root"`
	ChunkHash   string   `json:"chunk_hash"`
	Version     int      `json:"version"`
}

// VerifyResultItem is the verification result for one candidate chunk.
type VerifyResultItem struct {
	ChunkID         string      `json:"chunk_id"`
	Valid           bool        `json:"valid"`
	Reason          string      `json:"reason"`
	ExpectedHash    *string     `json:"expected_hash"`
	DocStatus       *string     `json:"doc_status"`
	IsLatestVersion bool        `json:"is_latest_version"`
	Proof           *TrustProof `json:"proof"`
}

// VerifyBatchResponse defines POST /api/fabric/verify/batch response.
// CacheHit is true only when every item in the batch was served from cache.
type VerifyBatchResponse struct {
	VerifyLatencyMS float64            `json:"verify_latency_ms"`
	CacheHit        bool               `json:"cache_hit"`
	Results         []VerifyResultItem `json:"results"`
}

// CacheStatus reports the state of the optional verification cache.
type CacheStatus struct {
	Enabled       bool    `json:"enabled"`
	Capacity      int     `json:"capacity"`
	Entries       int     `json:"entries"`
	Hits          uint64  `json:"hits"`
	Misses        uint64  `json:"misses"`
	HitRate       float64 `json:"hit_rate"`
	Invalidations uint64  `json:"invalidations"`
	TTLMs         int64   `json:"ttl_ms"`
}

// BlockStatus represents GET /api/fabric/blocks/status response.
type BlockStatus struct {
	Mode        string      `json:"mode"`
	Channel     string      `json:"channel"`
	Chaincode   string      `json:"chaincode"`
	BlockHeight int         `json:"block_height"`
	TxCount     int         `json:"tx_count"`
	Cache       CacheStatus `json:"cache"`
	Timestamp   time.Time   `json:"timestamp"`
}

// CreateAlertInput defines POST /api/fabric/alerts payload.
type CreateAlertInput struct {
	DocID         string  `json:"doc_id"`
	Version       int     `json:"version"`
	ChunkIndex    int     `json:"chunk_index"`
	Reason        string  `json:"reason"`
	ExpectedHash  string  `json:"expected_hash"`
	ObservedHash  string  `json:"observed_hash"`
	DetectedByOrg string  `json:"detected_by_org"`
	QueryHash     *string `json:"query_hash,omitempty"`
}

// AlertRecord mirrors TamperAlert stored on chain.
type AlertRecord struct {
	AlertID       string    `json:"alert_id"`
	DocID         string    `json:"doc_id"`
	Version       int       `json:"version"`
	ChunkIndex    int       `json:"chunk_index"`
	Reason        string    `json:"reason"`
	ExpectedHash  string    `json:"expected_hash"`
	ObservedHash  string    `json:"observed_hash"`
	DetectedByOrg string    `json:"detected_by_org"`
	QueryHash     *string   `json:"query_hash"`
	Timestamp     time.Time `json:"timestamp"`
	TxID          string    `json:"tx_id"`
	BlockNumber   int       `json:"block_number"`
}
