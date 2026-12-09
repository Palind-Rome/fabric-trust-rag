package main

import (
	"github.com/Palind-Rome/fabric-trust-rag/blockchain/chaincode/contract"
	"github.com/hyperledger/fabric-contract-api-go/contractapi"
	"log"
)

func main() {
	cc, err := contractapi.NewChaincode(&contract.SmartContract{})
	if err != nil {
		log.Fatal(err)
	}
	if err := cc.Start(); err != nil {
		log.Fatal(err)
	}
}
