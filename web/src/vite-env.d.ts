interface ImportMetaEnv {
  /** RAG 后端根地址，默认 `http://localhost:8000`。 */
  readonly VITE_API_BASE_URL?: string;
  /** 数据源模式：`auto`（默认）| `live` | `mock`。 */
  readonly VITE_API_MODE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
