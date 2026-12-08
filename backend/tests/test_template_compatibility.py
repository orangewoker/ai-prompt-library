import pytest
from app.worker import build_messages, response_text
from fastapi.testclient import TestClient
from app.main import app
from .conftest import auth_headers


def test_template_modes_preserve_full_template_and_image():
    template = 'Only one English paragraph. ' * 2000
    image = 'data:image/jpeg;base64,abc'
    standard = build_messages(template, image, "system")
    assert standard[0] == {'role': 'system', 'content': template}
    compat = build_messages(template, image)
    assert len(compat) == 1 and compat[0]['role'] == 'user'
    assert compat[0]['content'][0]['text'].startswith(template)
    for messages in (standard, compat):
        assert messages[-1]['content'][1]['image_url']['url'] == image
        assert '请分析' not in messages[-1]['content'][0]['text']


@pytest.mark.parametrize('reason', ['length', 'content_filter', 'tool_calls'])
def test_incomplete_response_is_not_success(reason):
    with pytest.raises(RuntimeError, match='finish_reason'):
        response_text({'choices': [{'finish_reason': reason, 'message': {'content': 'partial'}}]})


@pytest.mark.parametrize('content', [None, '', []])
def test_empty_response(content):
    with pytest.raises(RuntimeError):
        response_text({'choices': [{'message': {'content': content}}]})


def test_paragraph_is_preserved_verbatim():
    paragraph = 'A softly lit portrait with a muted background.'
    assert response_text({'choices': [{'finish_reason': 'stop', 'message': {'content': paragraph}}]}) == paragraph


def test_provider_mode_round_trip_and_validation():
    with TestClient(app) as client:
        headers = auth_headers(client)
        url = '/api/v1/providers'
        provider = client.post(url, headers=headers, json={'name': 'compat test', 'base_url': 'http://example.test/v1', 'template_role': 'user'}).json()
        assert provider['template_role'] == 'user'
        endpoint = f"{url}/{provider['id']}"
        assert client.patch(endpoint, headers=headers, json={'name': 'renamed'}).json()['template_role'] == 'user'
        assert client.patch(endpoint, headers=headers, json={'template_role': 'system'}).json()['template_role'] == 'system'
        assert client.patch(endpoint, headers=headers, json={'template_role': 'invalid'}).status_code == 422
        assert client.patch(endpoint, headers=headers, json={'template_role': None}).status_code == 422


def test_truncated_reanalysis_preserves_saved_prompt(monkeypatch):
    from io import BytesIO
    from PIL import Image
    import app.main as main
    import app.worker as worker
    import httpx
    monkeypatch.setattr(main, 'queue_job', lambda _: None)
    with TestClient(app) as client:
        headers = auth_headers(client)
        category = client.post('/api/v1/categories', headers=headers, json={'name': 'truncated test'}).json()
        provider = client.post('/api/v1/providers', headers=headers, json={'name': 'truncated provider', 'base_url': 'http://example.test/v1', 'models': ['vision'], 'template_role': 'user'}).json()
        profile = client.post('/api/v1/prompt-profiles', headers=headers, json={'name': 'paragraph', 'system_prompt': 'Only one English paragraph.'}).json()
        image = BytesIO()
        Image.new('RGB', (24, 24)).save(image, 'PNG')
        asset = client.post('/api/v1/assets/upload', headers=headers, data={'category_id': category['id'], 'mode': 'manual', 'prompt_text': 'Saved paragraph.', 'force': 'true'}, files={'files': ('test.png', image.getvalue(), 'image/png')}).json()['items'][0]
        job = client.post(f"/api/v1/assets/{asset['id']}/reanalyze", headers=headers, json={'provider_id': provider['id'], 'model_name': 'vision', 'prompt_profile_id': profile['id']}).json()
        requests = []
        class FakeClient:
            def __init__(self, **kwargs): pass
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def post(self, url, **kwargs):
                requests.append(kwargs['json'])
                return httpx.Response(200, request=httpx.Request('POST', url), json={'choices': [{'finish_reason': 'length', 'message': {'content': 'Incomplete'}}]})
        with monkeypatch.context() as patch:
            patch.setattr(worker.httpx, 'Client', FakeClient)
            worker.process_job(job['job_id'])
        result = client.get(f"/api/v1/assets/{asset['id']}", headers=headers).json()
        assert result['status'] == 'failed'
        assert result['prompt_text'] == 'Saved paragraph.'
        assert 'finish_reason=length' in result['error_message']
        assert len(requests[0]['messages']) == 1
        assert requests[0]['messages'][0]['content'][0]['text'].startswith(profile['system_prompt'])


def test_existing_provider_migration_is_idempotent(tmp_path):
    import os
    import sqlite3
    import subprocess
    import sys
    from pathlib import Path
    with sqlite3.connect(tmp_path / 'app.db') as db:
        db.execute('CREATE TABLE providers (id INTEGER PRIMARY KEY, name TEXT, base_url TEXT, api_key TEXT, model TEXT, enabled BOOLEAN, owner_id INTEGER, created_at DATETIME, updated_at DATETIME)')
        db.execute("INSERT INTO providers VALUES (1, 'legacy', 'http://example.test', '', '', 1, NULL, '2026-01-01', '2026-01-01')")
    script = '''
from fastapi.testclient import TestClient
from app.main import app, engine
from sqlalchemy import text
with TestClient(app):
    with engine.connect() as connection:
        assert connection.execute(text('SELECT template_role FROM providers WHERE id=1')).scalar() == 'user'
'''
    for _ in range(2):
        subprocess.run([sys.executable, '-c', script], cwd=Path(__file__).resolve().parents[1], env={**os.environ, 'DATA_DIR': str(tmp_path)}, check=True, capture_output=True)


def test_new_provider_defaults_to_user_and_patch_preserves_system():
    from app.models import Provider
    assert Provider.__table__.c.template_role.default.arg == 'user'
    assert Provider.__table__.c.template_role.server_default.arg == 'user'
    with TestClient(app) as client:
        headers = auth_headers(client)
        provider = client.post('/api/v1/providers', headers=headers, json={'name': 'default mode', 'base_url': 'http://example.test/v1'}).json()
        assert provider['template_role'] == 'user'
        endpoint = f"/api/v1/providers/{provider['id']}"
        assert client.patch(endpoint, headers=headers, json={'template_role': 'system'}).json()['template_role'] == 'system'
        assert client.patch(endpoint, headers=headers, json={'name': 'preserved system'}).json()['template_role'] == 'system'
