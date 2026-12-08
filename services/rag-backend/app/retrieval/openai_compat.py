"""调用 OpenAI 兼容接口并统一转换上游错误。"""

from typing import Any, TypeVar

import httpx
from pydantic import BaseModel, ValidationError

from app.api.errors import DependencyUnavailableError

Response = TypeVar("Response", bound=BaseModel)
PROVIDERS = frozenset({"api", "local", "openai", "deepseek", "qwen", "ollama"})


class OpenAIEndpoint:
    def __init__(
        self, client: httpx.AsyncClient, *, base_url: str, api_key: str | None, component: str
    ) -> None:
        url = httpx.URL(base_url)
        if url.scheme not in {"http", "https"} or not url.host or url.query or url.fragment:
            raise ValueError(f"{component} 需要有效的 HTTP API 地址")
        self._client = client
        self._base_url = str(url).rstrip("/")
        self._headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        self._component = component

    async def post(
        self, path: str, payload: dict[str, Any], response_model: type[Response]
    ) -> Response:
        try:
            response = await self._client.post(
                f"{self._base_url}/{path}", json=payload, headers=self._headers
            )
            response.raise_for_status()
            return response_model.model_validate_json(response.content)
        except (httpx.HTTPError, ValidationError) as exc:
            raise DependencyUnavailableError(
                "模型服务不可用或返回了无效响应", component=self._component
            ) from exc
