FROM golang:1.22-alpine AS builder

WORKDIR /src
COPY go.mod go.sum ./
COPY cmd ./cmd
COPY internal ./internal

RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/fabric-gateway ./cmd/server

FROM alpine:3.20

RUN apk add --no-cache ca-certificates wget
WORKDIR /app
COPY --from=builder /out/fabric-gateway /app/fabric-gateway

ENV FABRIC_MODE=mock \
    FABRIC_GATEWAY_PORT=8080 \
    FABRIC_CHANNEL=ragchannel \
    FABRIC_CHAINCODE=trustrag

EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8080/api/fabric/health >/dev/null || exit 1

ENTRYPOINT ["/app/fabric-gateway"]
