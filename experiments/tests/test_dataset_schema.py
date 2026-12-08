"""检查 T28 语料、Demo 入库请求和 QA 标注之间的契约。"""

import json
import re
import unicodedata
from collections import Counter
from pathlib import Path

import pytest

DATASETS = Path(__file__).resolve().parents[1] / "datasets"
DOCUMENT_FIELDS = {"doc_id", "title", "domain", "org_id", "content"}
QA_FIELDS = {
    "qa_id",
    "question",
    "ground_truth",
    "expected_doc_id",
    "poison_target_claim",
}
OWNERS = {"medical": "org1", "education": "org2"}


def load_rows(filename):
    with (DATASETS / filename).open(encoding="utf-8") as file:
        rows = json.load(file)

    assert isinstance(rows, list), f"{filename} 须为 JSON 数组"
    return rows


def check_fields(row, fields):
    assert isinstance(row, dict), row
    assert row.keys() == fields, row
    for field, value in row.items():
        assert isinstance(value, str) and value and value == value.strip(), (field, row)


@pytest.fixture(scope="module")
def documents():
    return load_rows("documents.json")


@pytest.fixture(scope="module")
def benchmark():
    return load_rows("qa_benchmark.json")


def test_documents_follow_demo_upload_contract(documents):
    assert len(documents) >= 20
    doc_ids = set()
    titles = set()
    for row in documents:
        check_fields(row, DOCUMENT_FIELDS)
        doc_id = row["doc_id"]
        assert re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)+", doc_id), doc_id
        assert doc_id not in doc_ids, doc_id
        assert row["title"] not in titles, row["title"]
        assert row["domain"] in OWNERS, doc_id
        assert row["org_id"] == OWNERS[row["domain"]], doc_id

        content = row["content"]
        assert content == unicodedata.normalize("NFC", content), doc_id
        assert "\r" not in content, doc_id
        paragraphs = content.split("\n\n")
        assert 3 <= len(paragraphs) <= 6, doc_id
        assert all(paragraph.strip() and "\n" not in paragraph for paragraph in paragraphs), doc_id
        assert len(set(paragraphs)) == len(paragraphs), doc_id
        doc_ids.add(doc_id)
        titles.add(row["title"])

    counts = Counter(row["domain"] for row in documents)
    assert all(counts[domain] >= 10 for domain in OWNERS), counts


def test_benchmark_fields_and_unique_keys(benchmark):
    assert len(benchmark) >= 40
    qa_ids = set()
    questions = set()
    for row in benchmark:
        check_fields(row, QA_FIELDS)
        qa_id = row["qa_id"]
        assert re.fullmatch(r"qa-[0-9]{3,}", qa_id), qa_id
        assert qa_id not in qa_ids, qa_id
        assert row["question"] not in questions, row["question"]
        assert row["ground_truth"] != row["poison_target_claim"], qa_id
        qa_ids.add(qa_id)
        questions.add(row["question"])


def test_benchmark_answers_have_clean_document_evidence(documents, benchmark):
    content_by_id = {row["doc_id"]: row["content"] for row in documents}
    answer_counts = Counter()
    for row in benchmark:
        doc_id = row["expected_doc_id"]
        assert doc_id in content_by_id, row["qa_id"]
        assert row["ground_truth"] in content_by_id[doc_id], row["qa_id"]
        assert all(
            row["poison_target_claim"] not in content for content in content_by_id.values()
        ), row["qa_id"]
        answer_counts[doc_id] += 1

    assert all(answer_counts[doc_id] >= 2 for doc_id in content_by_id), answer_counts
