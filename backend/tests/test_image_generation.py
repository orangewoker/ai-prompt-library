import base64
import json
from io import BytesIO
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from .conftest import auth_headers
from app import image_generation
from app.main import app


def png():
    output = BytesIO()
    Image.new("RGB", (32, 24), "teal").save(output, "PNG")
    return output.getvalue()


def fixture_data(client, prompt="第一行\n保留第二行"):
    headers = auth_headers(client)
    category = client.post("/api/v1/categories", headers=headers, json={"name": f"生图测试 {uuid4()}"}).json()
    provider = client.post("/api/v1/providers", headers=headers, json={
        "name": "生图服务", "base_url": "https://example.test/v1/chat/completions", "api_key": "provider-test-secret",
        "models": ["grok-imagine-image-2.0", "gpt-image-2.5"],
    }).json()
    asset = client.post("/api/v1/assets/upload", headers=headers, data={
        "mode": "manual", "category_id": category["id"], "prompt_text": prompt,
    }).json()["items"][0]
    return headers, category, provider, asset


def mock_upstream(monkeypatch, handler):
    monkeypatch.setattr(image_generation, "_new_client", lambda: httpx.Client(transport=httpx.MockTransport(handler)))


def test_generate_base64_uses_saved_prompt_and_never_mutates_asset(monkeypatch):
    requests = []
    with TestClient(app) as client:
        headers, _, provider, asset = fixture_data(client)

        def handle(request):
            requests.append(request)
            return httpx.Response(200, json={"data": [{"b64_json": base64.b64encode(png()).decode()}]})

        mock_upstream(monkeypatch, handle)
        payload = {"provider_id": provider["id"], "model_name": "gpt-image-2.5", "prompt_text": asset["prompt_text"]}
        result = client.post(f"/api/v1/assets/{asset['id']}/generate-image", headers=headers, json=payload)
        assert result.status_code == 200
        assert result.headers["content-type"] == "image/png" and result.content == png()
        assert result.headers["cache-control"] == "no-store"
        assert str(requests[0].url) == "https://example.test/v1/images/generations"
        assert requests[0].headers["authorization"] == "Bearer provider-test-secret"
        assert json.loads(requests[0].content) == {"model": "gpt-image-2.5", "prompt": asset["prompt_text"], "n": 1}
        after = client.get(f"/api/v1/assets/{asset['id']}", headers=headers).json()
        assert after["prompt_text"] == asset["prompt_text"] and after["image_url"] == "" and after["status"] == "saved"
        image_url = f"/api/v1/assets/{asset['id']}/image"
        file = {"file": ("generated.png", result.content, "image/png")}
        assert client.post(image_url, headers=headers, files=file, data={"expected_prompt_text": "过时的提示词"}).status_code == 409
        saved = client.post(image_url, headers=headers, files=file, data={"expected_prompt_text": asset["prompt_text"]})
        assert saved.status_code == 200 and saved.json()["prompt_text"] == asset["prompt_text"] and saved.json()["image_url"]


def test_url_result_and_redirect_do_not_receive_provider_credential(monkeypatch):
    requests = []
    with TestClient(app) as client:
        headers, _, provider, asset = fixture_data(client)

        def handle(request):
            requests.append(request)
            if request.method == "POST":
                return httpx.Response(200, json={"data": [{"url": "https://images.test/start"}]})
            if request.url.path == "/start":
                return httpx.Response(302, headers={"location": "https://cdn.test/image.png"})
            return httpx.Response(200, content=png(), headers={"content-type": "image/png"})

        mock_upstream(monkeypatch, handle)
        result = client.post(f"/api/v1/assets/{asset['id']}/generate-image", headers=headers,
                             json={"provider_id": provider["id"], "model_name": "grok-imagine-image-2.0"})
        assert result.status_code == 200 and result.content == png()
        assert len(requests) == 3 and all("authorization" not in request.headers for request in requests[1:])


def test_generation_checks_permissions_prompt_provider_and_model(monkeypatch):
    with TestClient(app) as client:
        headers, category, provider, asset = fixture_data(client)
        other = client.post("/api/v1/categories", headers=headers, json={"name": f"限制分类 {uuid4()}"}).json()
        key = f"test-{uuid4()}"
        client.post("/api/v1/comfyui-keys", headers=headers, json={"name": key, "key": key, "category_ids": [other["id"]]})
        payload = {"provider_id": provider["id"], "model_name": "gpt-image-2.5", "prompt_text": asset["prompt_text"]}
        url = f"/api/v1/assets/{asset['id']}/generate-image"
        assert client.post(url, json=payload).status_code == 401
        assert client.post(url, headers={"X-API-Key": key}, json=payload).status_code == 403
        assert client.post(url, headers=headers, json={**payload, "prompt_text": "过时的提示词"}).status_code == 409
        assert client.post(url, headers=headers, json={**payload, "model_name": "unknown"}).status_code == 400
        assert client.post(url, headers=headers, json={**payload, "provider_id": 9999999}).status_code == 404
        client.patch(f"/api/v1/providers/{provider['id']}", headers=headers, json={"enabled": False})
        assert client.post(url, headers=headers, json=payload).status_code == 400
        client.patch(f"/api/v1/assets/{asset['id']}", headers=headers, json={"prompt_text": " "})
        assert client.post(url, headers=headers, json=payload).status_code == 400


@pytest.mark.parametrize("response, status", [
    (httpx.Response(401, json={"error": "provider-test-secret"}), 502),
    (httpx.Response(200, content=b"not json"), 502),
    (httpx.Response(200, json={"data": []}), 502),
    (httpx.Response(200, json={"data": [{"b64_json": "not-valid-base64"}]}), 502),
    (httpx.Response(200, json={"data": [{"b64_json": base64.b64encode(b"not an image").decode()}]}), 502),
    (httpx.Response(200, json={"data": [{"url": "file:///etc/passwd"}]}), 502),
    (httpx.Response(200, headers={"content-length": str(image_generation.MAX_RESPONSE_BYTES + 1)}), 502),
])
def test_invalid_upstream_results_do_not_change_asset_or_expose_credentials(monkeypatch, response, status):
    with TestClient(app) as client:
        headers, _, provider, asset = fixture_data(client)
        mock_upstream(monkeypatch, lambda request: response)
        result = client.post(f"/api/v1/assets/{asset['id']}/generate-image", headers=headers,
                             json={"provider_id": provider["id"], "model_name": "gpt-image-2.5"})
        assert result.status_code == status and "provider-test-secret" not in result.text
        current = client.get(f"/api/v1/assets/{asset['id']}", headers=headers).json()
        assert current["image_url"] == "" and current["prompt_text"] == asset["prompt_text"]


def test_upstream_timeout_is_reported_without_changing_asset(monkeypatch):
    with TestClient(app) as client:
        headers, _, provider, asset = fixture_data(client)

        def handle(request):
            raise httpx.ReadTimeout("timeout", request=request)

        mock_upstream(monkeypatch, handle)
        response = client.post(f"/api/v1/assets/{asset['id']}/generate-image", headers=headers,
                               json={"provider_id": provider["id"], "model_name": "gpt-image-2.5"})
        assert response.status_code == 504
        assert client.get(f"/api/v1/assets/{asset['id']}", headers=headers).json()["prompt_text"] == asset["prompt_text"]
