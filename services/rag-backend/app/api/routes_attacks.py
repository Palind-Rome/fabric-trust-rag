"""Poisoning attack simulation endpoints (API contract §3.3)."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.deps import AttackSimulatorDep
from app.api.schemas import (
    AttackResetResponse,
    AttackSimulateRequest,
    AttackSimulateResponse,
    AttackStatusResponse,
)

router = APIRouter(prefix="/attacks", tags=["一键投毒攻击模拟"])


@router.post(
    "/simulate",
    response_model=AttackSimulateResponse,
    summary="注入指定类型的投毒攻击",
    description=(
        "按 `poison_ratio` 比例向向量库注入 `tamper_text` / `unapproved_inject` / "
        "`stale_version` / `targeted_poison` 四类攻击之一，返回每块被污染切片的"
        "原始文本、篡改文本与前后哈希 Diff。所有污染切片均记录快照，可被 `/reset` 完整还原。"
    ),
)
async def simulate_attack(
    payload: AttackSimulateRequest,
    simulator: AttackSimulatorDep,
) -> AttackSimulateResponse:
    return await simulator.simulate(payload)


@router.get(
    "/status",
    response_model=AttackStatusResponse,
    summary="查看当前向量库污染状态",
    description="返回当前被污染切片清单、实际污染比例与已注入的攻击类型，供前端攻防实验室展示。",
)
async def attack_status(simulator: AttackSimulatorDep) -> AttackStatusResponse:
    return await simulator.status()


@router.post(
    "/reset",
    response_model=AttackResetResponse,
    summary="一键清除模拟投毒并恢复干净知识库",
    description=(
        "按快照逆序还原：被篡改的切片写回原始文本并重算哈希，被注入的切片直接删除，"
        "保证答辩现场可以反复演示。"
    ),
)
async def reset_attacks(simulator: AttackSimulatorDep) -> AttackResetResponse:
    return await simulator.reset()
