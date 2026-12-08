package ledger

import "context"

// Ledger abstracts chaincode operations behind a clean interface so that
// mock-ledger (#10), live Hyperledger Fabric 2.5 SDK (#11), and LRU cache (#12)
// can plug into the same HTTP server without changing any route handler.
type Ledger interface {
	Health(ctx context.Context) (HealthInfo, error)
	RegisterDocument(ctx context.Context, in RegisterDocumentInput) (DocumentRecord, error)
	ListDocuments(ctx context.Context, filter ListDocumentsFilter) ([]DocumentRecord, error)
	GetDocument(ctx context.Context, docID string, version *int) (DocumentRecord, error)
	GetDocumentHistory(ctx context.Context, docID string) ([]DocumentRecord, error)
	ApproveDocument(ctx context.Context, in GovernanceActionInput) (DocumentRecord, error)
	RejectDocument(ctx context.Context, in GovernanceActionInput) (DocumentRecord, error)
	RevokeDocument(ctx context.Context, in GovernanceActionInput) (DocumentRecord, error)
	VerifyBatch(ctx context.Context, in VerifyBatchInput) (VerifyBatchResponse, error)
	// BlockStatus exposes current block/tx counters and verification cache stats.
	BlockStatus(ctx context.Context) (BlockStatus, error)
	RecordAlert(ctx context.Context, in CreateAlertInput) (AlertRecord, error)
	ListAlerts(ctx context.Context) ([]AlertRecord, error)
}
