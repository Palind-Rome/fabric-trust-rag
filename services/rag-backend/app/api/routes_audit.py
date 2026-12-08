"""Audit alerts and experiment metrics endpoints (API contract §3.5)."""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter

from app.api.deps import AlertReaderDep, SettingsDep
from app.api.errors import DataIntegrityError
from app.api.schemas import AlertListResponse, ExperimentMetricsResponse
from app.config import Settings

router = APIRouter(tags=["审计告警与实验指标"])


def resolve_summary_path(settings: Settings) -> Path:
    """Resolve ``experiments/outputs/summary.json`` (configurable via env)."""
    configured = settings.experiments_summary_path.strip()
    if configured:
        return Path(configured).expanduser()
    return Path(__file__).resolve().parents[4] / "experiments" / "outputs" / "summary.json"


def _parse_generated_at(payload: dict[str, object]) -> datetime | None:
    """Best-effort parse of the summary timestamp."""
    for key in ("generated_at", "timestamp", "created_at"):
        raw = payload.get(key)
        if isinstance(raw, str) and raw:
            try:
                return datetime.fromisoformat(raw.replace("Z", "+00:00"))
            except ValueError:
                return None
    return None


@router.get(
    "/alerts",
    response_model=AlertListResponse,
    summary="链上投毒拦截告警记录",
    description="按时间倒序返回链上全部投毒拦截告警，供前端审计时间线展示。",
)
async def list_alerts(settings: SettingsDep, alerts: AlertReaderDep) -> AlertListResponse:
    items, total = await alerts.list_alerts()
    return AlertListResponse(items=items, total=total, data_source=settings.fabric_mode)


@router.get(
    "/metrics/experiments",
    response_model=ExperimentMetricsResponse,
    summary="实验评测指标",
    description=(
        "读取 `experiments/outputs/summary.json`（可用 `EXPERIMENTS_SUMMARY_PATH` 覆盖）"
        "供前端实验大屏渲染图表。文件尚未生成时返回 `available=false` 而不是报错。"
    ),
)
async def experiment_metrics(settings: SettingsDep) -> ExperimentMetricsResponse:
    path = resolve_summary_path(settings)
    if not path.is_file():
        return ExperimentMetricsResponse(available=False, source_path=str(path))

    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise DataIntegrityError(
            f"实验指标文件无法解析：{path}",
            component="experiments",
            detail={"error": str(exc)},
        ) from exc

    if not isinstance(payload, dict):
        raise DataIntegrityError(
            f"实验指标文件顶层必须是 JSON 对象：{path}",
            component="experiments",
        )

    return ExperimentMetricsResponse(
        available=True,
        source_path=str(path),
        generated_at=_parse_generated_at(payload),
        metrics=payload,
    )
