package contract

import "github.com/hyperledger/fabric-contract-api-go/contractapi"

type SmartContract struct{ contractapi.Contract }

type RegisterInput struct {
	DocID             string   `json:"doc_id"`
	Version           int      `json:"version"`
	Title             string   `json:"title"`
	Domain            string   `json:"domain"`
	AuthorOrg         string   `json:"author_org"`
	AuthorSignature   string   `json:"author_signature"`
	MerkleRoot        string   `json:"merkle_root"`
	ChunkHashes       []string `json:"chunk_hashes"`
	IPFSCid           string   `json:"ipfs_cid"`
	RequiredApprovals int      `json:"required_approvals"`
}

type Vote struct {
	OrgID     string `json:"org_id"`
	MSPID     string `json:"msp_id"`
	Comment   string `json:"comment"`
	Reason    string `json:"reason"`
	Timestamp string `json:"timestamp"`
}

type KnowledgeRecord struct {
	RegisterInput
	AuthorCertID string `json:"author_cert_id"`
	ChunkCount   int    `json:"chunk_count"`
	Status       string `json:"status"`
	Approvals    []Vote `json:"approvals"`
	Rejections   []Vote `json:"rejections"`
	TxID         string `json:"tx_id"`
	CreatedAt    string `json:"created_at"`
	UpdatedAt    string `json:"updated_at"`
}
