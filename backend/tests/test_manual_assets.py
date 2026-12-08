from io import BytesIO

import httpx
from PIL import Image
from fastapi.testclient import TestClient

from .conftest import auth_headers
from app.main import app


def png(color):
    output = BytesIO()
    Image.new("RGB", (24, 32), color).save(output, "PNG")
    return output.getvalue()


def test_prompt_only_can_be_found_attached_and_deleted_without_analysis(monkeypatch):
    import app.main as main

    queued = []
    monkeypatch.setattr(main, "queue_job", queued.append)
    with TestClient(app) as client:
        queued.clear()  # 启动时可能恢复其他测试遗留的待处理任务。
        headers = auth_headers(client)
        category = client.post("/api/v1/categories", headers=headers, json={"name": "纯提示词测试"}).json()
        response = client.post("/api/v1/assets/upload", headers=headers, data={
            "mode": "manual", "category_id": category["id"], "prompt_text": "纯文本提示词\n保留换行"
        })
        assert response.status_code == 200, response.text
        asset = response.json()["items"][0]
        asset_id = asset["id"]
        assert asset["status"] == "saved"
        assert asset["prompt_text"] == "纯文本提示词\n保留换行"
        assert asset["image_url"] == asset["thumbnail_url"] == asset["ai_original_text"] == ""
        assert not [job for job in client.get('/api/v1/jobs', headers=headers).json() if job['asset_id'] == asset_id]
        assert not queued
        assert client.post(f"/api/v1/assets/{asset_id}/reanalyze", headers=headers).status_code == 400
        assert client.post(f"/api/v1/assets/{asset_id}/restore", headers=headers).status_code == 400
        result = client.post("/api/v1/random", headers=headers, json={"category_ids": [category["id"]]}).json()["items"]
        assert result[0]["prompt"] == asset["prompt_text"] and result[0]["thumbnail_url"] == ""
        assert client.get("/api/v1/assets", headers=headers, params={"search": "纯文本提示词"}).json()["items"][0]["id"] == asset_id

        image = png("teal")
        added = client.post(f"/api/v1/assets/{asset_id}/image", headers=headers, files={"file": ("later.png", image, "image/png")})
        assert added.status_code == 200, added.text
        assert added.json()["prompt_text"] == asset["prompt_text"]
        assert added.json()["image_url"].endswith(".jpg")
        assert "\\" not in added.json()["image_url"]
        assert not queued
        assert client.post(f"/api/v1/assets/{asset_id}/image", headers=headers, files={"file": ("again.png", image, "image/png")}).status_code == 409
        assert client.delete(f"/api/v1/assets/{asset_id}", headers=headers).status_code == 200

        text_only = client.post("/api/v1/assets/upload", headers=headers, data={"mode": "manual", "category_id": category["id"], "prompt_text": "可安全删除"}).json()["items"][0]
        assert client.delete(f"/api/v1/assets/{text_only['id']}", headers=headers).status_code == 200


def test_manual_single_image_and_batch_restriction(monkeypatch):
    import app.main as main

    queued = []
    monkeypatch.setattr(main, "queue_job", queued.append)
    with TestClient(app) as client:
        queued.clear()
        headers = auth_headers(client)
        category = client.post("/api/v1/categories", headers=headers, json={"name": "手动和批量测试"}).json()
        single = client.post("/api/v1/assets/upload", headers=headers, data={"mode": "manual", "category_id": category["id"], "prompt_text": "图片已有描述"}, files={"files": ("manual.png", png("coral"), "image/png")})
        assert single.status_code == 200, single.text
        assert single.json()["items"][0]["prompt_text"] == "图片已有描述"
        assert single.json()["items"][0]["status"] == "saved"
        assert not queued
        images = [("files", ("one.png", png("gold"), "image/png")), ("files", ("two.png", png("indigo"), "image/png"))]
        invalid = client.post("/api/v1/assets/upload", headers=headers, data={"mode": "manual", "category_id": category["id"], "prompt_text": "不应批量写入"}, files=images)
        assert invalid.status_code == 400
        assert len(client.get("/api/v1/assets", headers=headers, params={"category_id": category["id"]}).json()["items"]) == 1
        batch = client.post("/api/v1/assets/upload", headers=headers, data={"mode": "image_only", "category_id": category["id"]}, files=images)
        assert batch.status_code == 200 and len(batch.json()["items"]) == 2
        assert all(item["status"] == "unprocessed" and not item["prompt_text"] for item in batch.json()["items"])
        assert not queued
        assert client.post("/api/v1/assets/upload", headers=headers, data={"mode": "manual", "category_id": category["id"], "prompt_text": "  "}).status_code == 400
        assert client.post("/api/v1/assets/upload", headers=headers, data={"mode": "image_only", "category_id": category["id"]}).status_code == 400


def test_batch_reports_duplicate_and_invalid_file_indices(monkeypatch):
    import app.main as main

    monkeypatch.setattr(main, "queue_job", lambda job_id: None)
    with TestClient(app) as client:
        headers = auth_headers(client)
        category = client.post("/api/v1/categories", headers=headers, json={"name": "批量去重测试"}).json()
        existing = png("darkorange")
        client.post("/api/v1/assets/upload", headers=headers, data={"mode": "image_only", "category_id": category["id"]}, files={"files": ("first.png", existing, "image/png")})
        files = [("files", ("repeat.png", existing, "image/png")), ("files", ("fresh.png", png("violet"), "image/png")), ("files", ("broken.png", b"not an image", "image/png"))]
        result = client.post("/api/v1/assets/upload", headers=headers, data={"mode": "image_only", "category_id": category["id"]}, files=files).json()
        assert [row["original_filename"] for row in result["items"]] == ["fresh.png"]
        assert result["duplicates"][0]["index"] == 0
        assert result["errors"][0]["index"] == 2
        repeated = client.post("/api/v1/assets/upload", headers=headers, data={"mode": "image_only", "category_id": category["id"], "force": "true"}, files={"files": ("repeat.png", existing, "image/png")}).json()
        assert len(repeated["items"]) == 1
        assert client.get("/api/v1/assets", headers=headers, params={"category_id": category["id"]}).json()["total"] == 3


def test_reanalysis_uses_new_configuration_preserving_text_until_success(monkeypatch):
    import app.main as main
    import app.worker as worker
    from app.database import SessionLocal
    from app.models import Asset

    queued = []
    monkeypatch.setattr(main, "queue_job", queued.append)
    with TestClient(app) as client:
        queued.clear()
        headers = auth_headers(client)
        category = client.post("/api/v1/categories", headers=headers, json={"name": "重新分析测试"}).json()
        old_provider = client.post("/api/v1/providers", headers=headers, json={"name": "旧模型服务", "base_url": "http://old.test/v1", "models": ["old-model"]}).json()
        new_provider = client.post("/api/v1/providers", headers=headers, json={"name": "新模型服务", "base_url": "http://new.test/v1", "models": ["new-model"], "template_role": "system"}).json()
        old_profile = client.get("/api/v1/prompt-profiles", headers=headers).json()[0]
        new_profile = client.post("/api/v1/prompt-profiles", headers=headers, json={"name": "新模板", "system_prompt": "使用新模板"}).json()
        created = client.post("/api/v1/assets/upload", headers=headers, data={"mode": "manual", "category_id": category["id"], "prompt_text": "用户修改"}, files={"files": ("reanalyze.png", png("lime"), "image/png")}).json()["items"][0]
        asset_id = created["id"]
        with SessionLocal() as db:
            asset = db.get(Asset, asset_id)
            asset.ai_original_text = "旧 AI 原文"
            asset.provider_id = old_provider["id"]
            asset.model_name = "old-model"
            asset.prompt_profile_id = old_profile["id"]
            db.commit()
        choice = {"provider_id": new_provider["id"], "model_name": "new-model", "prompt_profile_id": new_profile["id"]}
        response = client.post(f"/api/v1/assets/{asset_id}/reanalyze", headers=headers, json=choice)
        assert response.status_code == 200, response.text
        job_id = response.json()["job_id"]
        assert queued == [job_id]
        pending = client.get(f"/api/v1/assets/{asset_id}", headers=headers).json()
        assert pending["status"] == "pending" and pending["prompt_text"] == "用户修改" and pending["ai_original_text"] == "旧 AI 原文"
        assert pending["provider_id"] == old_provider["id"] and pending["model_name"] == "old-model"
        assert client.post(f"/api/v1/assets/{asset_id}/reanalyze", headers=headers, json=choice).status_code == 409
        assert client.post(f"/api/v1/assets/{asset_id}/reanalyze", headers=headers).json()["already_queued"] is True

        class FailingClient:
            def __init__(self, *args, **kwargs): pass
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def post(self, *args, **kwargs): raise RuntimeError("测试失败")

        monkeypatch.setattr(httpx, "Client", FailingClient)
        worker.process_job(job_id)
        failed = client.get(f"/api/v1/assets/{asset_id}", headers=headers).json()
        assert failed["status"] == "failed" and failed["prompt_text"] == "用户修改" and failed["ai_original_text"] == "旧 AI 原文"
        assert failed["model_name"] == "old-model" and failed["provider_id"] == old_provider["id"]

        retried = client.post(f"/api/v1/assets/{asset_id}/reanalyze", headers=headers)
        assert retried.status_code == 200 and retried.json()["job_id"] == job_id
        requests = []

        class SuccessResponse:
            def raise_for_status(self): pass
            def json(self): return {"choices": [{"message": {"content": "新 AI 提示词"}}]}

        class SuccessClient(FailingClient):
            def post(self, url, **kwargs):
                requests.append((url, kwargs["json"]))
                return SuccessResponse()

        monkeypatch.setattr(httpx, "Client", SuccessClient)
        # 即使新结果已经 flush，但最终提交失败，也必须回滚旧文本。
        original_session_factory = worker.SessionLocal

        def failing_commit_session():
            session = original_session_factory()
            real_commit = session.commit
            commit_count = 0

            def commit():
                nonlocal commit_count
                commit_count += 1
                if commit_count == 3:
                    session.flush()
                    raise RuntimeError("模拟结果提交失败")
                real_commit()

            session.commit = commit
            return session

        with monkeypatch.context() as patcher:
            patcher.setattr(worker, "SessionLocal", failing_commit_session)
            worker.process_job(job_id)
        failed_commit = client.get(f"/api/v1/assets/{asset_id}", headers=headers).json()
        assert failed_commit["status"] == "failed" and failed_commit["prompt_text"] == "用户修改" and failed_commit["ai_original_text"] == "旧 AI 原文"
        assert failed_commit["model_name"] == "old-model"
        assert client.post(f"/api/v1/assets/{asset_id}/reanalyze", headers=headers).status_code == 200
        worker.process_job(job_id)
        completed = client.get(f"/api/v1/assets/{asset_id}", headers=headers).json()
        assert completed["status"] == "completed"
        assert completed["prompt_text"] == completed["ai_original_text"] == "新 AI 提示词"
        assert completed["provider_id"] == new_provider["id"] and completed["model_name"] == "new-model" and completed["prompt_profile_id"] == new_profile["id"]
        assert requests[0][0] == "http://new.test/v1/chat/completions"
        assert requests[0][1]["model"] == "new-model" and requests[0][1]["messages"][0]["content"] == "使用新模板"


def test_scoped_api_key_can_write_only_authorized_categories(monkeypatch):
    import app.main as main

    monkeypatch.setattr(main, "queue_job", lambda job_id: None)
    with TestClient(app) as client:
        headers = auth_headers(client)
        allowed = client.post("/api/v1/categories", headers=headers, json={"name": "写入可见"}).json()
        hidden = client.post("/api/v1/categories", headers=headers, json={"name": "写入不可见"}).json()
        client.post("/api/v1/comfyui-keys", headers=headers, json={"name": "写入测试", "key": "write-test-key", "category_ids": [allowed["id"]]})
        key = {"X-API-Key": "write-test-key"}
        data = {"mode": "manual", "category_id": allowed["id"], "prompt_text": "插件提示词"}
        asset = client.post("/api/v1/assets/upload", headers=key, data=data).json()["items"][0]
        data["category_id"] = hidden["id"]
        assert client.post("/api/v1/assets/upload", headers=key, data=data).status_code == 403
        hidden_asset = client.post("/api/v1/assets/upload", headers=headers, data=data).json()["items"][0]
        assert client.post(f"/api/v1/assets/{hidden_asset['id']}/image", headers=key, files={"file": ("denied.png", png("black"), "image/png")}).status_code == 403
        assert client.post(f"/api/v1/assets/{asset['id']}/image", headers=key, files={"file": ("allowed.png", png("black"), "image/png")}).status_code == 200
        hidden_image = png("magenta")
        client.post("/api/v1/assets/upload", headers=headers, data={"mode": "image_only", "category_id": hidden["id"]}, files={"files": ("hidden.png", hidden_image, "image/png")})
        duplicate = client.post("/api/v1/assets/upload", headers=key, data={"mode": "image_only", "category_id": allowed["id"]}, files={"files": ("hidden.png", hidden_image, "image/png")}).json()
        assert duplicate["duplicates"][0]["asset_id"] is None


def test_legacy_job_table_is_migrated_without_losing_rows(tmp_path):
    import json
    import os
    import sqlite3
    import subprocess
    import sys
    from pathlib import Path

    db_path = tmp_path / "app.db"
    with sqlite3.connect(db_path) as db:
        db.execute("""CREATE TABLE jobs (
            id INTEGER PRIMARY KEY, asset_id INTEGER NOT NULL, status VARCHAR(30) NOT NULL,
            error_message TEXT NOT NULL, created_at DATETIME NOT NULL,
            started_at DATETIME, finished_at DATETIME
        )""")
        db.execute("INSERT INTO jobs (id, asset_id, status, error_message, created_at) VALUES (17, 999, 'completed', '', '2026-01-01')")
    script = """
import json
from fastapi.testclient import TestClient
from sqlalchemy import inspect, text
from app.main import app, engine
with TestClient(app):
    with engine.connect() as connection:
        row = connection.execute(text('SELECT id, asset_id, status, provider_id, model_name, prompt_profile_id FROM jobs WHERE id=17')).first()
        columns = [c['name'] for c in inspect(engine).get_columns('jobs')]
        print(json.dumps({'row': list(row), 'columns': columns}))
"""
    env = {**os.environ, "DATA_DIR": str(tmp_path)}
    for _ in range(2):
        result = subprocess.run([sys.executable, "-c", script], cwd=Path(__file__).resolve().parents[1], env=env, capture_output=True, text=True, encoding="utf-8", check=True)
        migrated = json.loads(result.stdout.strip().splitlines()[-1])
        assert migrated["row"] == [17, 999, "completed", None, None, None]
        assert {"provider_id", "model_name", "prompt_profile_id"} <= set(migrated["columns"])
