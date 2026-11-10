import json
import stat
import zipfile
from io import BytesIO
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.main import app
from .conftest import auth_headers


def make_zip(files):
    output = BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in files:
            archive.writestr(name, data)
    return output.getvalue()


def image_bytes(color="teal"):
    output = BytesIO()
    Image.new("RGB", (40, 60), color).save(output, "PNG")
    return output.getvalue()


@pytest.fixture
def context(monkeypatch, tmp_path):
    import app.main as main
    import app.archives as archives
    queued = []
    monkeypatch.setattr(main, "queue_job", queued.append)
    monkeypatch.setattr(archives, "STAGING_ROOT", tmp_path / "staging")
    with TestClient(app) as client:
        queued.clear()
        headers = auth_headers(client)
        category = client.post("/api/v1/categories", headers=headers, json={"name": "ZIP-" + uuid4().hex}).json()
        yield client, headers, category["id"], queued


def preview(context, files, category=None, headers=None):
    client, default_headers, category_id, _ = context
    return client.post("/api/v1/archives/preview", headers=headers or default_headers,
                       data={"category_id": category or category_id},
                       files={"file": ("prompts.zip", make_zip(files), "application/zip")})


def run(context, token, **payload):
    client, headers, _, _ = context
    return client.post(f"/api/v1/archives/import/{token}", headers=headers, json=payload)


def test_paired_unicode_newlines_and_idempotent_batches(context):
    client, headers, category, queued = context
    prompt = "  中文\n第二行\r\n尾行  \n"
    data = preview(context, [("写真/0001.PNG", image_bytes()), ("写真/0001.txt", prompt)]).json()
    assert data["total"] == data["valid"] == 1 and not data["duplicates"]
    assert client.get("/api/v1/assets", headers=headers, params={"category_id": category}).json()["total"] == 0
    first = run(context, data["token"]).json()
    again = run(context, data["token"]).json()
    assert first == again
    assert first["done"] and first["imported"] == 1
    asset = client.get(f"/api/v1/assets/{first['items'][0]['asset_id']}", headers=headers).json()
    assert asset["prompt_text"] == prompt and asset["original_filename"] == "0001.PNG"
    assert asset["status"] == "saved" and asset["width"] == 40 and asset["height"] == 60
    assert asset["ai_original_text"] == "" and not queued


def test_preview_reports_missing_pairs_invalid_text_and_ambiguous_images(context):
    data = preview(context, [("text.txt", "提示词"), ("image.png", image_bytes()), ("empty.txt", " "),
                             ("bad.txt", b"\xff\xff"), ("same.png", image_bytes()),
                             ("same.jpg", image_bytes()), ("same.txt", "多图冲突"),
                             ("ignored.json", "{}"), ("__MACOSX/._abc", "")]).json()
    assert data["total"] == 5 and data["valid"] == 2 and data["warnings"] == 2
    result = run(context, data["token"]).json()
    assert result["imported"] == 2 and result["failed"] == 3
    assert result["done"]
    assert "UTF-8" in next(e for e in data["entries"] if e["name"] == "bad")["error"]


def test_duplicates_scope_prompt_and_explicit_new_mode(context):
    client, headers, category, _ = context
    files = [("a.png", image_bytes()), ("a.txt", "同一提示词"), ("b.png", image_bytes()), ("b.txt", "不同提示词"),
             ("c.png", image_bytes()), ("c.txt", "同一提示词")]
    first = preview(context, files).json()
    assert first["duplicates"] == 1
    result = run(context, first["token"]).json()
    assert result["imported"] == 2 and result["skipped"] == 1
    second = preview(context, files).json()
    assert second["duplicates"] == 3
    assert run(context, second["token"]).json()["skipped"] == 3
    other = client.post("/api/v1/categories", headers=headers, json={"name": uuid4().hex}).json()["id"]
    assert preview(context, files[:2], category=other).json()["duplicates"] == 0
    third = preview(context, files[:2]).json()
    result = run(context, third["token"], duplicate_mode="new").json()
    assert result["imported"] == 1 and not result["skipped"]
    assert run(context, third["token"], duplicate_mode="skip").status_code == 409


@pytest.mark.parametrize("mode,suffix", [("thumbnail", ".webp"), ("original", ".jpg")])
def test_export_roundtrip_utf8_txt_only_image_only_and_export_hash_dedup(context, mode, suffix):
    client, headers, category, queued = context
    files = [("a.png", image_bytes()), ("a.txt", "准确\n提示词\r\n"), ("text.txt", "纯文本"), ("image.png", image_bytes("red"))]
    run(context, preview(context, files).json()["token"])
    response = client.get("/api/v1/archives/export", headers=headers, params={"category_id": category, "image_mode": mode})
    assert response.status_code == 200 and response.headers["content-type"] == "application/zip"
    with zipfile.ZipFile(BytesIO(response.content)) as archive:
        names = archive.namelist()
        assert len([n for n in names if n.endswith(".txt")]) == 3
        assert len([n for n in names if n.endswith(suffix)]) == 2
        assert sorted(archive.read(n).decode("utf-8") for n in names if n.endswith(".txt")) == ["", "准确\n提示词\r\n", "纯文本"]
        for name in names:
            if name.endswith(suffix):
                assert name[:-len(suffix)] + ".txt" in names
                with Image.open(BytesIO(archive.read(name))) as image:
                    image.verify()
    data = client.post("/api/v1/archives/preview", headers=headers, data={"category_id": category},
                       files={"file": ("roundtrip.zip", response.content)}).json()
    assert data["duplicates"] == 3
    assert run(context, data["token"]).json()["skipped"] == 3
    assert not queued


@pytest.mark.parametrize("name", ["../secret.txt", "/absolute.txt", "C:/data.txt", "folder/../../escape.txt", "..\\escape.txt"])
def test_unsafe_paths_rejected_without_writes(context, name):
    response = preview(context, [(name, "escape")])
    assert response.status_code == 400


def test_duplicate_zip_paths_symlinks_and_limits(context, monkeypatch):
    import app.archives as archives
    assert preview(context, [("a.txt", "a"), ("A.TXT", "b")]).status_code == 400
    link = zipfile.ZipInfo("symlink.txt")
    link.create_system = 3
    link.external_attr = (stat.S_IFLNK | 0o777) << 16
    assert preview(context, [(link, "target")]).status_code == 400
    monkeypatch.setattr(archives, "MAX_TEXT", 4)
    assert preview(context, [("big.txt", "12345")]).status_code == 400
    monkeypatch.setattr(archives, "MAX_UPLOAD", 5)
    assert preview(context, [("a.txt", "a")]).status_code == 413


def test_sessions_permissions_scope_and_expiration(context, monkeypatch):
    import app.archives as archives
    client, headers, category, _ = context
    other = client.post("/api/v1/categories", headers=headers, json={"name": uuid4().hex}).json()["id"]
    username = uuid4().hex
    client.post("/api/v1/users", headers=headers, json={"username": username, "password": "test-password", "category_ids": [category]})
    login = client.post("/api/v1/auth/login", json={"username": username, "password": "test-password"}).json()
    user_headers = {"Authorization": "Bearer " + login["access_token"]}
    token = preview(context, [("a.txt", "owner only")]).json()["token"]
    assert client.post(f"/api/v1/archives/import/{token}", headers=user_headers, json={}).status_code == 403
    assert preview(context, [("a.txt", "no access")], category=other, headers=user_headers).status_code == 403
    assert client.get("/api/v1/archives/export", headers=user_headers, params={"category_id": other}).status_code == 403
    assert preview(context, [("a.txt", "allowed")], headers=user_headers).status_code == 200
    assert client.get("/api/v1/archives/export", headers=user_headers, params={"category_id": category}).status_code == 200
    assert client.get("/api/v1/archives/export", params={"category_id": category}).status_code == 401
    assert run(context, "not-a-token").status_code == 404
    monkeypatch.setattr(archives, "TTL", -1)
    assert run(context, token).status_code == 410


def test_partial_batches_resume_and_1020_entries(context):
    files = [(f"{i:04d}.txt", f"entry {i}\n中文") for i in range(1020)]
    data = preview(context, files).json()
    assert data["total"] == data["valid"] == 1020
    assert run(context, data["token"], limit=50).json()["processed"] == 50
    assert run(context, data["token"], limit=50).json()["processed"] == 50
    for start in range(50, 1020, 50):
        response = run(context, data["token"], start=start, limit=50)
        assert response.status_code == 200
    result = response.json()
    assert result["done"] and result["imported"] == 1020 and result["failed"] == 0
    assert not context[3]


def test_bad_zip_and_bad_images(context):
    client, headers, category, _ = context
    response = client.post("/api/v1/archives/preview", headers=headers, data={"category_id": category}, files={"file": ("bad.zip", b"not zip")})
    assert response.status_code == 400
    data = preview(context, [("broken.png", b"not png"), ("broken.txt", "prompt")]).json()
    assert data["valid"] == 0 and data["entries"][0]["error"]
    assert run(context, data["token"]).json()["failed"] == 1
