"""FastAPI application factory for the Fabric-Trust-RAG RAG backend."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack, asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api.deps import (
    AlertReaderProtocol,
    DocumentService,
    NullOverviewStatsProvider,
    OverviewStatsProvider,
    RagEngineProtocol,
    UnavailableAlertReader,
    UnavailableDocumentService,
    UnavailableRagEngine,
)
from app.api.errors import AppError
from app.api.routes_attacks import router as attacks_router
from app.api.routes_audit import router as audit_router
from app.api.routes_documents import router as documents_router
from app.api.routes_health import router as health_router
from app.api.routes_rag import router as rag_router
from app.attack.chunk_store import ChunkStore
from app.attack.simulator import AttackSimulator, UnavailableAttackSimulator
from app.config import Settings, get_settings
from app.ingestion.live_documents import LiveDocuments
from app.mocks.backend import build_mock_backend
from app.retrieval.rag_engine import open_rag_engine
from app.verifier.fabric_client import FabricAlertReader, open_fabric_client

logger = logging.getLogger(__name__)

_HTTP_ERROR_CODES = {
    400: "INVALID_REQUEST",
    401: "UNAUTHORIZED",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    405: "METHOD_NOT_ALLOWED",
    409: "CONFLICT",
    422: "INVALID_REQUEST",
    429: "TOO_MANY_REQUESTS",
    503: "SERVICE_UNAVAILABLE",
}

API_DESCRIPTION = """
基于 Hyperledger Fabric 许可链的多机构 RAG 知识库可信协同与防投毒后端服务。

* **多机构知识治理**：文档登记、跨机构背书审核、版本演进与吊销；
* **检索期链上验真**：批量哈希/Merkle 校验，命中篡改即硬拦截并告警上链；
* **三模式对比问答**：traditional / basic_blockchain / trusted 同屏对照；
* **攻防实验**：4 类投毒攻击注入、切片 Diff 与一键恢复。

`FABRIC_MODE=mock` 为离线仿真模式，`live` 为真实链上模式；所有统计接口都会通过
`data_source` 字段显式标注数据来源，禁止把 mock 数据伪装成 live 实验结果。
""".strip()

OPENAPI_TAGS = [
    {"name": "系统与联盟总览", "description": "健康检查与联盟运行总览统计。"},
    {"name": "多机构知识治理", "description": "知识文档登记、背书审核、版本历史与吊销。"},
    {"name": "一键投毒攻击模拟", "description": "4 类投毒攻击注入、切片 Diff 对比与一键恢复。"},
    {
        "name": "三模式 RAG 问答",
        "description": "traditional / basic_blockchain / trusted 单模式与同屏对比问答。",
    },
    {"name": "审计告警与实验指标", "description": "链上投毒拦截告警时间线与实验评测指标。"},
]


def _configure_logging(settings: Settings) -> None:
    """Configure root logging once, honouring ``LOG_LEVEL``."""
    level = getattr(logging, settings.log_level, logging.INFO)
    if not logging.getLogger().handlers:
        logging.basicConfig(
            level=level,
            format="%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
        )
    logging.getLogger("app").setLevel(level)


def _register_exception_handlers(app: FastAPI) -> None:
    """Serialise every failure into the uniform ``{"error": {...}}`` envelope."""

    @app.exception_handler(AppError)
    async def _handle_app_error(request: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(status_code=exc.status_code, content=exc.to_payload())

    @app.exception_handler(RequestValidationError)
    async def _handle_validation_error(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        fields = []
        for error in exc.errors():
            location = [str(part) for part in error.get("loc", ()) if part != "body"]
            fields.append(
                {
                    "field": ".".join(location) or "body",
                    "message": str(error.get("msg", "invalid value")),
                }
            )
        return JSONResponse(
            status_code=422,
            content={
                "error": {
                    "code": "INVALID_REQUEST",
                    "message": "请求参数校验失败",
                    "fields": fields,
                }
            },
        )

    @app.exception_handler(StarletteHTTPException)
    async def _handle_http_exception(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = _HTTP_ERROR_CODES.get(exc.status_code, "HTTP_ERROR")
        message = exc.detail if isinstance(exc.detail, str) else "请求失败"
        return JSONResponse(
            status_code=exc.status_code,
            content={"error": {"code": code, "message": message}},
            headers=getattr(exc, "headers", None),
        )

    @app.exception_handler(Exception)
    async def _handle_unexpected_error(request: Request, exc: Exception) -> JSONResponse:
        logger.exception("未处理的异常：%s %s", request.method, request.url.path)
        return JSONResponse(
            status_code=500,
            content={"error": {"code": "INTERNAL_ERROR", "message": "服务器内部错误"}},
        )


def _build_attack_simulator(
    settings: Settings, attack_store: ChunkStore | None
) -> AttackSimulator | UnavailableAttackSimulator:
    """Wire the poisoning attack simulator for the configured runtime mode."""
    if attack_store is not None:
        return AttackSimulator(attack_store, data_source=settings.fabric_mode)
    return UnavailableAttackSimulator(
        reason="真实 Qdrant 向量库与链上治理尚未接入，投毒模拟接口暂不可用",
        required_issue="#16",
    )


def create_app(
    settings: Settings | None = None,
    *,
    document_service: DocumentService | None = None,
    overview_stats_provider: OverviewStatsProvider | None = None,
    attack_store: ChunkStore | None = None,
    rag_engine: RagEngineProtocol | None = None,
    alert_reader: AlertReaderProtocol | None = None,
) -> FastAPI:
    """Build the FastAPI application.

    Mock mode with memory storage keeps the embedded demo backend. Remote
    Qdrant enables Gateway-backed RAG in either mode. Ingestion and governance
    remain injectable when the embedded demo backend is disabled.

    Args:
        settings: Optional settings override, mostly used by tests.
        document_service: Knowledge ingestion/governance implementation.
        overview_stats_provider: Overview counter source.
        attack_store: Chunk store backing the poisoning attack simulator.
        rag_engine: Three-mode RAG engine.
        alert_reader: On-chain tamper alert reader.
    """
    cfg = settings if settings is not None else get_settings()
    _configure_logging(cfg)

    use_embedded_demo = cfg.fabric_mode == "mock" and cfg.qdrant_mode == "memory"
    backend = build_mock_backend() if use_embedded_demo else None
    if backend is not None:
        document_service = document_service or backend.document_service
        overview_stats_provider = overview_stats_provider or backend.overview_stats_provider
        attack_store = attack_store or backend.chunk_store
        rag_engine = rag_engine or backend.rag_engine
        alert_reader = alert_reader or backend.alert_reader

    default_rag_engine = rag_engine or UnavailableRagEngine(
        reason="Gateway 问答需要配置远程 Qdrant 并启动应用",
        required_issue="#15",
    )

    default_alert_reader = alert_reader or UnavailableAlertReader(
        reason="应用尚未启动 Fabric Gateway 审计读取器",
        required_issue="#10",
    )

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        if use_embedded_demo:
            yield
            return

        async with AsyncExitStack() as stack:
            fabric = await stack.enter_async_context(open_fabric_client(cfg))
            application.state.fabric_client = fabric
            if alert_reader is None:
                application.state.alert_reader = FabricAlertReader(
                    fabric, org_id=cfg.default_org_id
                )
            try:
                if rag_engine is None and cfg.qdrant_mode == "remote":
                    application.state.rag_engine = await stack.enter_async_context(
                        open_rag_engine(cfg, fabric=fabric)
                    )
                if (
                    document_service is None
                    and cfg.fabric_mode == "live"
                    and cfg.qdrant_mode == "remote"
                ):
                    gateway = await stack.enter_async_context(
                        httpx.AsyncClient(
                            base_url=cfg.fabric_gateway_url.rstrip("/") + "/api/fabric/",
                            timeout=45,
                            trust_env=False,
                        )
                    )
                    application.state.document_service = LiveDocuments(
                        gateway, getattr(application.state.rag_engine, "vector_store", None)
                    )
                yield
            finally:
                application.state.rag_engine = default_rag_engine
                application.state.alert_reader = default_alert_reader
                application.state.fabric_client = None

    app = FastAPI(
        lifespan=lifespan,
        title=cfg.app_name,
        version=cfg.app_version,
        description=API_DESCRIPTION,
        openapi_tags=OPENAPI_TAGS,
        debug=cfg.debug,
        docs_url="/docs",
        redoc_url="/redoc",
        openapi_url="/openapi.json",
    )

    app.state.settings = cfg
    app.state.document_service = document_service or UnavailableDocumentService(
        reason="知识入库与链上治理管线尚未接入，文档登记/审核接口暂不可用",
        required_issue="#15, #10",
    )
    app.state.overview_stats_provider = overview_stats_provider or NullOverviewStatsProvider()
    app.state.attack_simulator = _build_attack_simulator(cfg, attack_store)
    app.state.rag_engine = default_rag_engine
    app.state.alert_reader = default_alert_reader
    app.state.fabric_client = None

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origin_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["*"],
    )

    _register_exception_handlers(app)

    app.include_router(health_router, prefix=cfg.api_v1_prefix)
    app.include_router(documents_router, prefix=cfg.api_v1_prefix)
    app.include_router(attacks_router, prefix=cfg.api_v1_prefix)
    app.include_router(rag_router, prefix=cfg.api_v1_prefix)
    app.include_router(audit_router, prefix=cfg.api_v1_prefix)

    logger.info(
        "RAG 后端已初始化：mode=%s qdrant=%s ipfs=%s",
        cfg.fabric_mode,
        cfg.qdrant_mode,
        "enabled" if cfg.ipfs_enabled else "disabled",
    )
    return app


app = create_app()
